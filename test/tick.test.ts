import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64Encode, encryptText } from '../src/crypto';
import type { Env } from '../src/env';
import { runTick } from '../src/jobs/tick';
import type { SlackStatus } from '../src/slack/api';
import { FakeD1 } from './support/fakeD1';

const PRAYER_AT = 1_800_000_000;
const DATE = '2027-01-15';
const EMPTY: SlackStatus = { text: '', emoji: '', expiration: 0 };

interface FakeSlack {
  profiles: Map<string, SlackStatus>;
  calls: string[];
  snoozes: number[];
  deadTokens: Set<string>;
  failNext: Map<string, string>;
}

let d1: FakeD1;
let env: Env;
let slack: FakeSlack;

function stubSlack(): void {
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const method = String(input).replace('https://slack.com/api/', '');
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    const params = new URLSearchParams(String(init?.body ?? ''));
    slack.calls.push(method);

    if (slack.deadTokens.has(token)) {
      return Response.json({ ok: false, error: 'token_revoked' });
    }
    const failure = slack.failNext.get(method);
    if (failure !== undefined) {
      slack.failNext.delete(method);
      return Response.json({ ok: false, error: failure });
    }

    if (method === 'users.profile.get') {
      const status = slack.profiles.get(token) ?? EMPTY;
      return Response.json({ ok: true, profile: { status_text: status.text, status_emoji: status.emoji, status_expiration: status.expiration } });
    }
    if (method === 'users.profile.set') {
      const profile = JSON.parse(params.get('profile') ?? '{}') as { status_text: string; status_emoji: string; status_expiration: number };
      slack.profiles.set(token, { text: profile.status_text, emoji: profile.status_emoji, expiration: profile.status_expiration });
      return Response.json({ ok: true });
    }
    if (method === 'dnd.setSnooze') {
      slack.snoozes.push(Number(params.get('num_minutes')));
      return Response.json({ ok: true });
    }
    return Response.json({ ok: false, error: 'unknown_method' });
  });
}

async function addInstall(userId: string, token: string, overrides: Record<string, string | number> = {}): Promise<void> {
  const encrypted = await encryptText(token, env.TOKEN_ENCRYPTION_KEY);
  d1.db.prepare('INSERT INTO installs (team_id, user_id, user_token, created_at, updated_at) VALUES (?1, ?2, ?3, 0, 0)').run('T1', userId, encrypted);
  for (const [column, value] of Object.entries(overrides)) {
    d1.db.prepare(`UPDATE installs SET ${column} = ?1 WHERE user_id = ?2`).run(value, userId);
  }
}

function addPrayer(prayer: string, startsAt: number, isFriday = false): void {
  d1.db
    .prepare("INSERT INTO prayer_times (city, country, method, date, prayer, starts_at, is_friday, timezone) VALUES ('cairo', 'egypt', 5, ?1, ?2, ?3, ?4, 'Africa/Cairo')")
    .run(DATE, prayer, startsAt, isFriday ? 1 : 0);
}

function eventState(userId: string): string | undefined {
  const row = d1.db.prepare('SELECT state FROM prayer_events WHERE user_id = ?1').get(userId) as { state: string } | undefined;
  return row?.state;
}

beforeEach(() => {
  d1 = new FakeD1();
  env = {
    DB: d1.asD1(),
    APP_URL: 'https://prayer.test',
    SLACK_CLIENT_ID: 'id',
    SLACK_CLIENT_SECRET: 'secret',
    SLACK_SIGNING_SECRET: 'signing',
    TOKEN_ENCRYPTION_KEY: base64Encode(new Uint8Array(32).fill(7)),
    APP_SECRET: 'app-secret',
  };
  slack = { profiles: new Map(), calls: [], snoozes: [], deadTokens: new Set(), failNext: new Map() };
  stubSlack();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('prayer block', () => {
  it('sets the prayer status, turns on DND, then puts the old status back', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);
    slack.profiles.set('tok-1', { text: 'Working from home', emoji: ':house:', expiration: 0 });

    await runTick(env, PRAYER_AT + 30);

    expect(slack.profiles.get('tok-1')).toEqual({ text: 'At prayer', emoji: ':mosque:', expiration: PRAYER_AT + 20 * 60 });
    expect(slack.snoozes).toEqual([20]);
    expect(eventState('U1')).toBe('active');

    await runTick(env, PRAYER_AT + 20 * 60);

    expect(slack.profiles.get('tok-1')).toEqual({ text: 'Working from home', emoji: ':house:', expiration: 0 });
    expect(eventState('U1')).toBe('done');
  });

  it('runs a block only once when the cron fires again', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);

    await runTick(env, PRAYER_AT + 10);
    await runTick(env, PRAYER_AT + 70);

    expect(slack.calls.filter((call) => call === 'users.profile.set')).toHaveLength(1);
    expect(slack.snoozes).toHaveLength(1);
  });

  it('leaves a status the user set during the block', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Asr', PRAYER_AT);

    await runTick(env, PRAYER_AT);
    slack.profiles.set('tok-1', { text: 'In a meeting', emoji: ':calendar:', expiration: 0 });
    await runTick(env, PRAYER_AT + 20 * 60);

    expect(slack.profiles.get('tok-1')).toEqual({ text: 'In a meeting', emoji: ':calendar:', expiration: 0 });
    expect(eventState('U1')).toBe('done');
  });

  it('clears the prayer status when there was nothing to put back', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Maghrib', PRAYER_AT);

    await runTick(env, PRAYER_AT);
    await runTick(env, PRAYER_AT + 20 * 60);

    expect(slack.profiles.get('tok-1')).toEqual(EMPTY);
  });

  it("uses the Jumu'ah length on Friday Dhuhr", async () => {
    await addInstall('U1', 'tok-1', { jumuah_minutes: 60 });
    addPrayer('Dhuhr', PRAYER_AT, true);

    await runTick(env, PRAYER_AT);

    expect(slack.profiles.get('tok-1')?.expiration).toBe(PRAYER_AT + 60 * 60);
    expect(slack.snoozes).toEqual([60]);
  });

  it('skips paused users and prayers the user did not choose', async () => {
    await addInstall('U1', 'tok-1', { paused: 1 });
    await addInstall('U2', 'tok-2', { prayers: 'Asr' });
    addPrayer('Dhuhr', PRAYER_AT);

    await runTick(env, PRAYER_AT);

    expect(slack.calls).toEqual([]);
  });

  it('starts after the offset, not at the adhan', async () => {
    await addInstall('U1', 'tok-1', { offset_minutes: 5 });
    addPrayer('Dhuhr', PRAYER_AT);

    await runTick(env, PRAYER_AT + 60);
    expect(slack.calls).toEqual([]);

    await runTick(env, PRAYER_AT + 5 * 60);
    expect(slack.profiles.get('tok-1')?.expiration).toBe(PRAYER_AT + 5 * 60 + 20 * 60);
  });

  it('does not set DND when the user turned it off', async () => {
    await addInstall('U1', 'tok-1', { dnd: 0 });
    addPrayer('Dhuhr', PRAYER_AT);

    await runTick(env, PRAYER_AT);

    expect(slack.snoozes).toEqual([]);
    expect(slack.profiles.get('tok-1')?.text).toBe('At prayer');
  });

  it('catches up a missed minute but not a block that is long over', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);
    addPrayer('Fajr', PRAYER_AT - 3600);
    await addInstall('U3', 'tok-3', { prayers: 'Fajr' });

    await runTick(env, PRAYER_AT + 4 * 60);

    expect(slack.profiles.get('tok-1')?.text).toBe('At prayer');
    expect(slack.profiles.has('tok-3')).toBe(false);
  });

  it('deletes the install when Slack says the token is revoked', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);
    slack.deadTokens.add('tok-1');

    await runTick(env, PRAYER_AT);

    expect(d1.db.prepare('SELECT COUNT(*) AS count FROM installs').get()).toEqual({ count: 0 });
    expect(eventState('U1')).toBeUndefined();
  });

  it('retries next minute after a passing Slack error', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);
    slack.failNext.set('users.profile.set', 'ratelimited');

    await runTick(env, PRAYER_AT);
    expect(eventState('U1')).toBeUndefined();

    await runTick(env, PRAYER_AT + 60);
    expect(slack.profiles.get('tok-1')?.text).toBe('At prayer');
    expect(eventState('U1')).toBe('active');
  });

  it('keeps the saved status when DND fails', async () => {
    await addInstall('U1', 'tok-1');
    addPrayer('Dhuhr', PRAYER_AT);
    slack.profiles.set('tok-1', { text: 'Vacation', emoji: ':palm_tree:', expiration: 0 });
    slack.failNext.set('dnd.setSnooze', 'internal_error');

    await runTick(env, PRAYER_AT);
    await runTick(env, PRAYER_AT + 20 * 60);

    expect(slack.profiles.get('tok-1')).toEqual({ text: 'Vacation', emoji: ':palm_tree:', expiration: 0 });
  });

  it('handles 15 users in one run and the rest next minute without the SELF binding', async () => {
    addPrayer('Dhuhr', PRAYER_AT);
    for (let index = 0; index < 20; index++) {
      await addInstall(`U${index}`, `tok-${index}`);
    }

    await runTick(env, PRAYER_AT);
    expect(slack.calls.filter((call) => call === 'users.profile.set')).toHaveLength(15);

    await runTick(env, PRAYER_AT + 60);
    expect(slack.calls.filter((call) => call === 'users.profile.set')).toHaveLength(20);
  });
});
