import { decryptText } from '../crypto';
import { deleteInstall, getInstall, type PrayerEventRow } from '../db';
import { log, type Env } from '../env';
import { isPrayerName, type PrayerName } from '../prayer/prayers';
import { blockMinutes, endAction, statusToSave } from '../prayer/schedule';
import { getStatus, setStatus, SlackApiError, snoozeNotifications, type SlackStatus } from '../slack/api';
import { isRecord } from '../util';

export interface StartJob {
  kind: 'start';
  teamId: string;
  userId: string;
  date: string;
  prayer: PrayerName;
  isFriday: boolean;
  /** Unix seconds, prayer time plus the user's offset. */
  startsAt: number;
}

export interface EndJob {
  kind: 'end';
  teamId: string;
  userId: string;
  date: string;
  prayer: PrayerName;
}

export type Job = StartJob | EndJob;

/** Give up putting the old status back this long after a block should have ended. */
const END_RETRY_WINDOW_SECONDS = 3600;

export function isJob(value: unknown): value is Job {
  if (!isRecord(value)) {
    return false;
  }
  const hasKeys =
    typeof value.teamId === 'string' &&
    typeof value.userId === 'string' &&
    typeof value.date === 'string' &&
    typeof value.prayer === 'string' &&
    isPrayerName(value.prayer);
  if (!hasKeys) {
    return false;
  }
  if (value.kind === 'end') {
    return true;
  }
  return value.kind === 'start' && typeof value.isFriday === 'boolean' && typeof value.startsAt === 'number';
}

/** Runs jobs one by one. One failing user never stops the others. */
export async function processJobs(env: Env, jobs: readonly Job[], now: number): Promise<void> {
  for (const job of jobs) {
    try {
      if (job.kind === 'start') {
        await startBlock(env, job, now);
      } else {
        await endBlock(env, job, now);
      }
    } catch (error) {
      log('job.failed', { kind: job.kind, team_id: job.teamId, user_id: job.userId, prayer: job.prayer, error: String(error) });
    }
  }
}

function eventKey(job: Job): [string, string, string, string] {
  return [job.teamId, job.userId, job.date, job.prayer];
}

async function markDone(env: Env, job: Job): Promise<void> {
  await env.DB.prepare("UPDATE prayer_events SET state = 'done' WHERE team_id = ?1 AND user_id = ?2 AND date = ?3 AND prayer = ?4")
    .bind(...eventKey(job))
    .run();
}

async function removeDeadInstall(env: Env, job: Job, error: SlackApiError): Promise<void> {
  await deleteInstall(env.DB, job.teamId, job.userId);
  log('install.removed', { team_id: job.teamId, user_id: job.userId, reason: error.code });
}

async function startBlock(env: Env, job: StartJob, now: number): Promise<void> {
  const install = await getInstall(env.DB, job.teamId, job.userId);
  if (!install || install.paused === 1) {
    return;
  }

  const minutes = blockMinutes(install, job.prayer, job.isFriday);
  const endsAt = job.startsAt + minutes * 60;

  // The claim row makes each block run once, even if two cron runs overlap.
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO prayer_events (team_id, user_id, date, prayer, state, claimed_at, ends_at)
     VALUES (?1, ?2, ?3, ?4, 'starting', ?5, ?6)`,
  )
    .bind(...eventKey(job), now, endsAt)
    .run();
  if (claim.meta.changes === 0) {
    return;
  }
  if (endsAt <= now + 60) {
    await markDone(env, job);
    return;
  }

  let token: string;
  let saved: SlackStatus | null;
  try {
    token = await decryptText(install.user_token, env.TOKEN_ENCRYPTION_KEY);
    saved = statusToSave(await getStatus(token), install, endsAt);
    await setStatus(token, { text: install.status_text, emoji: install.status_emoji, expiration: endsAt });
  } catch (error) {
    if (error instanceof SlackApiError && error.isDeadToken) {
      await removeDeadInstall(env, job, error);
      return;
    }
    // Free the claim so the next minute tries again.
    await env.DB.prepare("DELETE FROM prayer_events WHERE team_id = ?1 AND user_id = ?2 AND date = ?3 AND prayer = ?4 AND state = 'starting'")
      .bind(...eventKey(job))
      .run();
    throw error;
  }

  // Save the old status right after the new one is set, so a later failure cannot lose it.
  await env.DB.prepare(
    `UPDATE prayer_events SET state = 'active', prev_text = ?5, prev_emoji = ?6, prev_expiration = ?7
     WHERE team_id = ?1 AND user_id = ?2 AND date = ?3 AND prayer = ?4`,
  )
    .bind(...eventKey(job), saved?.text ?? null, saved?.emoji ?? null, saved?.expiration ?? null)
    .run();

  if (install.dnd === 1) {
    try {
      await snoozeNotifications(token, Math.ceil((endsAt - now) / 60));
    } catch (error) {
      log('dnd.failed', { team_id: job.teamId, user_id: job.userId, error: String(error) });
    }
  }

  log('block.started', { team_id: job.teamId, user_id: job.userId, prayer: job.prayer, minutes, saved_status: saved !== null });
}

async function endBlock(env: Env, job: EndJob, now: number): Promise<void> {
  const event = await env.DB.prepare(
    "SELECT * FROM prayer_events WHERE team_id = ?1 AND user_id = ?2 AND date = ?3 AND prayer = ?4 AND state = 'active'",
  )
    .bind(...eventKey(job))
    .first<PrayerEventRow>();
  if (!event) {
    return;
  }

  const install = await getInstall(env.DB, job.teamId, job.userId);
  if (!install) {
    await markDone(env, job);
    return;
  }

  const saved: SlackStatus | null =
    event.prev_text !== null || event.prev_emoji !== null
      ? { text: event.prev_text ?? '', emoji: event.prev_emoji ?? '', expiration: event.prev_expiration ?? 0 }
      : null;

  try {
    const token = await decryptText(install.user_token, env.TOKEN_ENCRYPTION_KEY);
    const plan = endAction(await getStatus(token), install, saved, now);
    if (plan.action === 'restore') {
      await setStatus(token, plan.status);
    } else if (plan.action === 'clear') {
      await setStatus(token, { text: '', emoji: '', expiration: 0 });
    }
    await markDone(env, job);
    log('block.ended', { team_id: job.teamId, user_id: job.userId, prayer: job.prayer, action: plan.action });
  } catch (error) {
    if (error instanceof SlackApiError && error.isDeadToken) {
      await removeDeadInstall(env, job, error);
      return;
    }
    if (now > event.ends_at + END_RETRY_WINDOW_SECONDS) {
      await markDone(env, job);
    }
    throw error;
  }
}
