import { hmacHex, timingSafeEqual } from '../crypto';
import { log, nowSeconds, type Env } from '../env';
import { isPrayerName } from '../prayer/prayers';
import { chunk } from '../util';
import { isJob, processJobs, type Job } from './processor';

/** A block that should have started up to 10 minutes ago still starts. */
const CATCH_UP_SECONDS = 600;
/** The largest allowed start offset, used to keep the query on the starts_at index. */
const MAX_OFFSET_SECONDS = 30 * 60;
/** A claim left in "starting" this long means a run died; free it for a retry. */
const STALE_CLAIM_SECONDS = 300;
/**
 * why: the free plan allows 50 outside requests per run. A start uses up to
 * 3 Slack calls, so 15 jobs (45 calls) fit with room to spare.
 */
export const JOBS_PER_RUN = 15;
/** A request may invoke at most 32 Workers through service bindings. */
const MAX_EXTRA_RUNS = 30;
const QUERY_LIMIT = 500;

interface StartRow {
  team_id: string;
  user_id: string;
  date: string;
  prayer: string;
  is_friday: number;
  starts_at: number;
}

interface EndRow {
  team_id: string;
  user_id: string;
  date: string;
  prayer: string;
}

export async function collectJobs(db: D1Database, now: number): Promise<Job[]> {
  const starts = await db
    .prepare(
      `SELECT i.team_id, i.user_id, t.date, t.prayer, t.is_friday, t.starts_at + i.offset_minutes * 60 AS starts_at
       FROM prayer_times t
       JOIN installs i ON i.city = t.city AND i.country = t.country AND i.method = t.method
       WHERE t.starts_at BETWEEN ?2 - ?3 AND ?1
         AND t.starts_at + i.offset_minutes * 60 <= ?1
         AND t.starts_at + i.offset_minutes * 60 > ?2
         AND i.paused = 0
         AND instr(',' || i.prayers || ',', ',' || t.prayer || ',') > 0
         AND NOT EXISTS (
           SELECT 1 FROM prayer_events e
           WHERE e.team_id = i.team_id AND e.user_id = i.user_id AND e.date = t.date AND e.prayer = t.prayer
         )
       ORDER BY starts_at
       LIMIT ?4`,
    )
    .bind(now, now - CATCH_UP_SECONDS, MAX_OFFSET_SECONDS, QUERY_LIMIT)
    .all<StartRow>();

  const ends = await db
    .prepare("SELECT team_id, user_id, date, prayer FROM prayer_events WHERE state = 'active' AND ends_at <= ?1 ORDER BY ends_at LIMIT ?2")
    .bind(now, QUERY_LIMIT)
    .all<EndRow>();

  const jobs: Job[] = [];
  // Starts go first: someone is being called while they pray.
  for (const row of starts.results) {
    if (isPrayerName(row.prayer)) {
      jobs.push({
        kind: 'start',
        teamId: row.team_id,
        userId: row.user_id,
        date: row.date,
        prayer: row.prayer,
        isFriday: row.is_friday === 1,
        startsAt: row.starts_at,
      });
    }
  }
  for (const row of ends.results) {
    if (isPrayerName(row.prayer)) {
      jobs.push({ kind: 'end', teamId: row.team_id, userId: row.user_id, date: row.date, prayer: row.prayer });
    }
  }
  return jobs;
}

async function signInternal(env: Env, body: string): Promise<string> {
  return hmacHex(env.APP_SECRET, `internal:${body}`);
}

async function dispatchRun(env: Env, self: Fetcher, jobs: Job[]): Promise<void> {
  const body = JSON.stringify(jobs);
  const response = await self.fetch('https://prayer-status.internal/internal/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Signature': await signInternal(env, body) },
    body,
  });
  if (!response.ok) {
    throw new Error(`Internal run failed with HTTP ${response.status}`);
  }
}

/** Every-minute cron. Jobs that do not fit in this run are picked up next minute. */
export async function runTick(env: Env, now: number): Promise<void> {
  await env.DB.prepare("DELETE FROM prayer_events WHERE state = 'starting' AND claimed_at < ?1").bind(now - STALE_CLAIM_SECONDS).run();

  const jobs = await collectJobs(env.DB, now);
  if (jobs.length === 0) {
    return;
  }

  const [inline = [], ...rest] = chunk(jobs, JOBS_PER_RUN);
  const self = env.SELF;
  const extraRuns = self ? rest.slice(0, MAX_EXTRA_RUNS).map((jobsChunk) => dispatchRun(env, self, jobsChunk)) : [];
  const results = await Promise.allSettled([processJobs(env, inline, now), ...extraRuns]);

  log('tick', {
    jobs: jobs.length,
    runs: results.length,
    failed_runs: results.filter((result) => result.status === 'rejected').length,
    deferred_jobs: Math.max(0, jobs.length - JOBS_PER_RUN * results.length),
  });
}

/** POST /internal/run: one extra run started by runTick through the SELF binding. */
export async function handleInternalRun(request: Request, env: Env): Promise<Response> {
  const body = await request.text();
  const signature = request.headers.get('X-Internal-Signature') ?? '';
  if (!timingSafeEqual(await signInternal(env, body), signature)) {
    return new Response('Forbidden', { status: 403 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  if (!Array.isArray(parsed) || parsed.length > JOBS_PER_RUN || !parsed.every(isJob)) {
    return new Response('Bad request', { status: 400 });
  }

  await processJobs(env, parsed, nowSeconds());
  return new Response(null, { status: 204 });
}
