import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64Encode } from '../src/crypto';
import type { Env } from '../src/env';
import { fetchDayTimes } from '../src/prayer/aladhan';
import { GOVERNORATES } from '../src/prayer/governorates';
import { parseCommand } from '../src/slack/commands';
import { GOVERNORATE_ACTION_ID, governoratePicker, handleInteraction, parseGovernorateChoice } from '../src/slack/interactive';
import { FakeD1 } from './support/fakeD1';

const NOW = 1_800_000_000;
const RESPONSE_URL = 'https://hooks.slack.com/actions/T1/1/abc';

function payload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'block_actions',
    team: { id: 'T1' },
    user: { id: 'U1', team_id: 'T1' },
    response_url: RESPONSE_URL,
    actions: [{ action_id: GOVERNORATE_ACTION_ID, type: 'static_select', selected_option: { value: 'kafr-el-sheikh' } }],
    ...overrides,
  });
}

function aladhanDay(url: URL): Response {
  const [dd, mm, yyyy] = url.pathname.split('/').pop()!.split('-');
  const stamp = (time: string): string => `${yyyy}-${mm}-${dd}T${time}:00+02:00`;
  return Response.json({
    code: 200,
    data: {
      timings: { Fajr: stamp('05:18'), Dhuhr: stamp('11:56'), Asr: stamp('14:42'), Maghrib: stamp('17:00'), Isha: stamp('18:24') },
      date: { gregorian: { date: `${dd}-${mm}-${yyyy}`, weekday: { en: 'Thursday' } } },
      meta: { timezone: 'Africa/Cairo' },
    },
  });
}

describe('governorate picker', () => {
  it('opens from /prayer city, /prayer location and /prayer governorate', () => {
    for (const input of ['city', 'location', 'governorate']) {
      expect(parseCommand(input)).toEqual({ type: 'choose_location' });
    }
    expect(parseCommand('city Dubai, UAE')).toEqual({ type: 'city', city: 'dubai', country: 'uae' });
  });

  it('lists all 27 governorates with unique keys and labels Slack accepts', () => {
    const message = governoratePicker('cairo', 'egypt');
    const select = (message.blocks[0] as { accessory: { options: { text: { text: string }; value: string }[]; initial_option?: { value: string } } }).accessory;
    expect(select.options).toHaveLength(27);
    expect(new Set(select.options.map((item) => item.value)).size).toBe(27);
    expect(select.options.every((item) => item.text.text.length <= 75)).toBe(true);
    expect(select.initial_option?.value).toBe('cairo');
    expect(message.response_type).toBe('ephemeral');
  });

  it('pre-selects nothing for a place outside Egypt', () => {
    const select = (governoratePicker('dubai', 'uae').blocks[0] as { accessory: Record<string, unknown> }).accessory;
    expect(select.initial_option).toBeUndefined();
  });
});

describe('governorate choice payload', () => {
  it('reads a valid choice', () => {
    const choice = parseGovernorateChoice(payload());
    expect(choice?.governorate.key).toBe('kafr-el-sheikh');
    expect(choice?.teamId).toBe('T1');
    expect(choice?.userId).toBe('U1');
  });

  it('rejects unknown values, other actions, foreign response URLs and broken JSON', () => {
    expect(parseGovernorateChoice(payload({ actions: [{ action_id: GOVERNORATE_ACTION_ID, selected_option: { value: 'atlantis' } }] }))).toBeNull();
    expect(parseGovernorateChoice(payload({ actions: [{ action_id: 'other', selected_option: { value: 'cairo' } }] }))).toBeNull();
    expect(parseGovernorateChoice(payload({ response_url: 'https://evil.example/hook' }))).toBeNull();
    expect(parseGovernorateChoice(payload({ response_url: 'http://hooks.slack.com/x' }))).toBeNull();
    expect(parseGovernorateChoice(payload({ type: 'view_submission' }))).toBeNull();
    expect(parseGovernorateChoice('{not json')).toBeNull();
  });
});

describe('Aladhan by coordinates', () => {
  it('uses the governorate capital coordinates instead of a city name', async () => {
    let requested = '';
    const fetcher = (async (url: string) => {
      requested = url;
      return aladhanDay(new URL(url));
    }) as unknown as typeof fetch;

    await fetchDayTimes({ city: 'kafr-el-sheikh', country: 'egypt', method: 5 }, new Date(Date.UTC(2026, 11, 24)), fetcher);

    const url = new URL(requested);
    expect(url.pathname).toBe('/v1/timings/24-12-2026');
    expect(url.searchParams.get('latitude')).toBe('31.1107');
    expect(url.searchParams.get('longitude')).toBe('30.9388');
    expect(url.searchParams.get('timezonestring')).toBe('Africa/Cairo');
    expect(url.searchParams.has('city')).toBe(false);
  });

  it('every governorate sits inside Egypt', () => {
    for (const governorate of GOVERNORATES) {
      expect(governorate.latitude, governorate.key).toBeGreaterThan(22);
      expect(governorate.latitude, governorate.key).toBeLessThan(31.7);
      expect(governorate.longitude, governorate.key).toBeGreaterThan(24.7);
      expect(governorate.longitude, governorate.key).toBeLessThan(36.9);
    }
  });
});

describe('POST /slack/interactive', () => {
  let d1: FakeD1;
  let env: Env;
  let posted: { url: string; body: Record<string, unknown> }[];
  let pending: Promise<unknown>[];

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
    posted = [];
    pending = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.hostname === 'api.aladhan.com') {
        return aladhanDay(url);
      }
      posted.push({ url: url.toString(), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response('ok');
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const submit = async (rawPayload: string): Promise<Response> => {
    const response = await handleInteraction(env, new URLSearchParams({ payload: rawPayload }), NOW, (work) => pending.push(work));
    await Promise.all(pending);
    return response;
  };

  it('saves the governorate, loads its times and replaces the picker message', async () => {
    d1.db.prepare("INSERT INTO installs (team_id, user_id, user_token, created_at, updated_at) VALUES ('T1', 'U1', 'x', 0, 0)").run();

    const response = await submit(payload());

    expect(response.status).toBe(200);
    const row = d1.db.prepare("SELECT city, country, updated_at FROM installs WHERE user_id = 'U1'").get() as { city: string; country: string; updated_at: number };
    expect(row).toEqual({ city: 'kafr-el-sheikh', country: 'egypt', updated_at: NOW });
    const timeRows = d1.db.prepare("SELECT COUNT(*) AS count FROM prayer_times WHERE city = 'kafr-el-sheikh'").get() as { count: number };
    expect(timeRows.count).toBe(15);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(RESPONSE_URL);
    expect(posted[0]?.body.replace_original).toBe(true);
    expect(String(posted[0]?.body.text)).toContain('كفر الشيخ');
  });

  it('tells a user who is not connected, and saves nothing', async () => {
    await submit(payload());
    expect(d1.db.prepare('SELECT COUNT(*) AS count FROM installs').get()).toEqual({ count: 0 });
    expect(String(posted[0]?.body.text)).toContain('/install');
  });

  it('ignores a tampered payload without calling anything', async () => {
    d1.db.prepare("INSERT INTO installs (team_id, user_id, user_token, created_at, updated_at) VALUES ('T1', 'U1', 'x', 0, 0)").run();
    const response = await submit(payload({ response_url: 'https://evil.example/hook' }));
    expect(response.status).toBe(200);
    expect(posted).toHaveLength(0);
    const row = d1.db.prepare("SELECT city FROM installs WHERE user_id = 'U1'").get() as { city: string };
    expect(row.city).toBe('cairo');
  });
});
