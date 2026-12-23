import { describe, expect, it } from 'vitest';
import { base64Encode, decryptText, encryptText, hmacHex } from '../src/crypto';
import { fetchDayTimes, PrayerTimesError } from '../src/prayer/aladhan';
import { parsePrayerList } from '../src/prayer/prayers';
import { blockMinutes, endAction, statusToSave } from '../src/prayer/schedule';
import { parseCommand, slackEscape } from '../src/slack/commands';
import { verifySlackSignature } from '../src/slack/verify';

const KEY = base64Encode(new Uint8Array(32).fill(3));
const OURS = { status_text: 'At prayer', status_emoji: ':mosque:' };

describe('token encryption', () => {
  it('round-trips and uses a fresh IV each time', async () => {
    const first = await encryptText('fake-user-token', KEY);
    const second = await encryptText('fake-user-token', KEY);
    expect(first).not.toBe(second);
    expect(first).not.toContain('fake-user');
    expect(await decryptText(first, KEY)).toBe('fake-user-token');
  });

  it('rejects a tampered payload', async () => {
    const payload = await encryptText('fake-user-token', KEY);
    const tampered = `${payload.slice(0, -4)}AAAA`;
    await expect(decryptText(tampered, KEY)).rejects.toThrow();
  });

  it('rejects a key that is not 32 bytes', async () => {
    await expect(encryptText('x', base64Encode(new Uint8Array(16)))).rejects.toThrow('32 bytes');
  });
});

describe('Slack signature', () => {
  const now = 1_800_000_000;
  const body = 'command=%2Fprayer&text=today';

  it('accepts a valid signature', async () => {
    const signature = `v0=${await hmacHex('signing', `v0:${now}:${body}`)}`;
    expect(await verifySlackSignature('signing', String(now), signature, body, now)).toBe(true);
  });

  it('rejects a wrong secret, a changed body and an old timestamp', async () => {
    const signature = `v0=${await hmacHex('signing', `v0:${now}:${body}`)}`;
    expect(await verifySlackSignature('other', String(now), signature, body, now)).toBe(false);
    expect(await verifySlackSignature('signing', String(now), signature, `${body}x`, now)).toBe(false);
    expect(await verifySlackSignature('signing', String(now), signature, body, now + 301)).toBe(false);
    expect(await verifySlackSignature('signing', null, signature, body, now)).toBe(false);
  });
});

describe('prayer names', () => {
  it('reads English, Arabic and "all" in prayer order', () => {
    expect(parsePrayerList('asr, Dhuhr')).toEqual(['Dhuhr', 'Asr']);
    expect(parsePrayerList('الظهر العصر، المغرب')).toEqual(['Dhuhr', 'Asr', 'Maghrib']);
    expect(parsePrayerList('all')).toEqual(['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha']);
  });

  it('rejects unknown words and empty input', () => {
    expect(parsePrayerList('dhuhr lunch')).toBeNull();
    expect(parsePrayerList('  ')).toBeNull();
  });
});

describe('schedule rules', () => {
  it("gives Friday Dhuhr the Jumu'ah length only", () => {
    const settings = { duration_minutes: 20, jumuah_minutes: 60 };
    expect(blockMinutes(settings, 'Dhuhr', true)).toBe(60);
    expect(blockMinutes(settings, 'Asr', true)).toBe(20);
    expect(blockMinutes(settings, 'Dhuhr', false)).toBe(20);
  });

  it('saves only a real status that outlives the block', () => {
    expect(statusToSave({ text: 'Vacation', emoji: ':palm_tree:', expiration: 0 }, OURS, 1000)).not.toBeNull();
    expect(statusToSave({ text: 'Lunch', emoji: ':pizza:', expiration: 900 }, OURS, 1000)).toBeNull();
    expect(statusToSave({ text: 'At prayer', emoji: ':mosque:', expiration: 1000 }, OURS, 1000)).toBeNull();
    expect(statusToSave({ text: '', emoji: '', expiration: 0 }, OURS, 1000)).toBeNull();
  });

  it('restores, clears or leaves at the end of a block', () => {
    const saved = { text: 'Vacation', emoji: ':palm_tree:', expiration: 0 };
    const ours = { text: 'At prayer', emoji: ':mosque:', expiration: 1000 };
    const empty = { text: '', emoji: '', expiration: 0 };
    expect(endAction(ours, OURS, saved, 1000)).toEqual({ action: 'restore', status: saved });
    expect(endAction(empty, OURS, saved, 1000)).toEqual({ action: 'restore', status: saved });
    expect(endAction(ours, OURS, null, 1000)).toEqual({ action: 'clear' });
    expect(endAction({ text: 'Meeting', emoji: ':calendar:', expiration: 0 }, OURS, saved, 1000)).toEqual({ action: 'leave' });
    expect(endAction(ours, OURS, { ...saved, expiration: 999 }, 1000)).toEqual({ action: 'clear' });
  });
});

describe('/prayer command parsing', () => {
  it('reads settings commands', () => {
    expect(parseCommand('')).toEqual({ type: 'help' });
    expect(parseCommand('duration 25')).toEqual({ type: 'duration', minutes: 25 });
    expect(parseCommand('jumuah 60')).toEqual({ type: 'jumuah', minutes: 60 });
    expect(parseCommand('city Alexandria, Egypt')).toEqual({ type: 'city', city: 'alexandria', country: 'egypt' });
    expect(parseCommand('emoji :kaaba:')).toEqual({ type: 'emoji', emoji: ':kaaba:' });
    expect(parseCommand('text At prayer, back soon')).toEqual({ type: 'text', text: 'At prayer, back soon' });
    expect(parseCommand('dnd off')).toEqual({ type: 'dnd', enabled: false });
    expect(parseCommand('PRAYERS dhuhr asr')).toEqual({ type: 'prayers', prayers: ['Dhuhr', 'Asr'] });
  });

  it('rejects values out of range or badly formed', () => {
    for (const input of ['duration 2', 'duration 500', 'duration -5', 'offset 45', 'method 99', 'city Cairo', 'emoji mosque', 'dnd maybe', `text ${'x'.repeat(101)}`, 'dance']) {
      expect(parseCommand(input).type, input).toBe('error');
    }
  });

  it('escapes user text so it cannot form Slack links', () => {
    expect(slackEscape('<!channel> & <@U1>')).toBe('&lt;!channel&gt; &amp; &lt;@U1&gt;');
    const unknown = parseCommand('<!channel>');
    expect(unknown.type === 'error' && unknown.message).not.toContain('<!channel>');
  });
});

describe('Aladhan client', () => {
  const sample = {
    code: 200,
    data: {
      timings: {
        Fajr: '2026-12-25T05:16:00+02:00',
        Dhuhr: '2026-12-25T11:55:00+02:00',
        Asr: '2026-12-25T14:43:00+02:00',
        Maghrib: '2026-12-25T17:02:00+02:00',
        Isha: '2026-12-25T18:25:00+02:00',
      },
      date: { gregorian: { date: '25-12-2026', weekday: { en: 'Friday' } } },
      meta: { timezone: 'Africa/Cairo' },
    },
  };

  it('turns the response into UTC times and flags Friday', async () => {
    let requested = '';
    const fetcher = (async (url: string) => {
      requested = url;
      return Response.json(sample);
    }) as unknown as typeof fetch;

    const day = await fetchDayTimes({ city: 'dubai', country: 'uae', method: 5 }, new Date(Date.UTC(2026, 11, 25)), fetcher);

    expect(requested).toContain('/timingsByCity/25-12-2026');
    expect(requested).toContain('method=5');
    expect(requested).toContain('city=dubai');
    expect(day.date).toBe('2026-12-25');
    expect(day.isFriday).toBe(true);
    expect(day.timezone).toBe('Africa/Cairo');
    expect(day.times.Dhuhr).toBe(Date.UTC(2026, 11, 25, 9, 55) / 1000);
  });

  it('throws on HTTP errors and broken bodies', async () => {
    const failing = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchDayTimes({ city: 'x', country: 'y', method: 5 }, new Date(), failing)).rejects.toBeInstanceOf(PrayerTimesError);

    const broken = (async () => Response.json({ data: {} })) as unknown as typeof fetch;
    await expect(fetchDayTimes({ city: 'x', country: 'y', method: 5 }, new Date(), broken)).rejects.toThrow('unexpected shape');
  });
});
