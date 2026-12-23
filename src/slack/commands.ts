import { decryptText } from '../crypto';
import { deleteInstall, getInstall, updateSettings, type InstallRow, type Settings } from '../db';
import { log, type Env } from '../env';
import { PrayerTimesError, type Location } from '../prayer/aladhan';
import { parsePrayerList, parseStoredPrayers, type PrayerName } from '../prayer/prayers';
import { findGovernorate, governorateLabel } from '../prayer/governorates';
import { ensureLocationTimes } from '../prayer/sync';
import { governoratePicker } from './interactive';
import { revokeToken } from './api';

export type Command =
  | { type: 'help' }
  | { type: 'settings' }
  | { type: 'today' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'disconnect' }
  | { type: 'prayers'; prayers: PrayerName[] }
  | { type: 'duration'; minutes: number }
  | { type: 'jumuah'; minutes: number }
  | { type: 'offset'; minutes: number }
  | { type: 'city'; city: string; country: string }
  | { type: 'choose_location' }
  | { type: 'method'; method: number }
  | { type: 'emoji'; emoji: string }
  | { type: 'text'; text: string }
  | { type: 'dnd'; enabled: boolean }
  | { type: 'error'; message: string };

const LIMITS = {
  duration: { min: 5, max: 120 },
  jumuah: { min: 10, max: 180 },
  offset: { min: 0, max: 30 },
  // Aladhan calculation methods: https://aladhan.com/calculation-methods
  method: { min: 0, max: 23 },
} as const;

const MAX_STATUS_TEXT = 100;
const MAX_PLACE_NAME = 60;

function parseIntInRange(value: string, limits: { min: number; max: number }): number | null {
  if (!/^\d{1,4}$/.test(value)) {
    return null;
  }
  const number = Number(value);
  return number >= limits.min && number <= limits.max ? number : null;
}

function error(message: string): Command {
  return { type: 'error', message };
}

/** Escapes &, < and > so user text cannot form Slack links or mentions. */
export function slackEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function parseCommand(text: string): Command {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { type: 'help' };
  }
  const spaceIndex = trimmed.search(/\s/);
  const name = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
  const argument = spaceIndex === -1 ? '' : trimmed.slice(spaceIndex).trim();

  switch (name) {
    case 'help':
      return { type: 'help' };
    case 'settings':
    case 'status':
      return { type: 'settings' };
    case 'today':
    case 'times':
      return { type: 'today' };
    case 'pause':
    case 'off':
      return { type: 'pause' };
    case 'resume':
    case 'on':
      return { type: 'resume' };
    case 'disconnect':
    case 'uninstall':
      return { type: 'disconnect' };
    case 'prayers': {
      const prayers = parsePrayerList(argument);
      return prayers ? { type: 'prayers', prayers } : error('Use prayer names, for example: `/prayer prayers dhuhr, asr, maghrib` or `/prayer prayers all`.');
    }
    case 'duration': {
      const minutes = parseIntInRange(argument, LIMITS.duration);
      return minutes !== null ? { type: 'duration', minutes } : error('Give minutes from 5 to 120, for example: `/prayer duration 25`.');
    }
    case 'jumuah':
    case 'jumua':
    case 'friday': {
      const minutes = parseIntInRange(argument, LIMITS.jumuah);
      return minutes !== null ? { type: 'jumuah', minutes } : error("Give minutes from 10 to 180 for Jumu'ah, for example: `/prayer jumuah 60`.");
    }
    case 'offset': {
      const minutes = parseIntInRange(argument, LIMITS.offset);
      return minutes !== null ? { type: 'offset', minutes } : error('Give minutes from 0 to 30 after the adhan, for example: `/prayer offset 5`.');
    }
    case 'method': {
      const method = parseIntInRange(argument, LIMITS.method);
      return method !== null ? { type: 'method', method } : error('Give an Aladhan method number from 0 to 23. Egypt uses 5. List: https://aladhan.com/calculation-methods');
    }
    case 'location':
    case 'governorate':
      return { type: 'choose_location' };
    case 'city': {
      if (argument === '') {
        return { type: 'choose_location' };
      }
      const [city = '', country = '', ...extra] = argument.split(',').map((part) => part.trim());
      if (city === '' || country === '' || extra.length > 0) {
        return error('Give a city and a country, for example: `/prayer city Alexandria, Egypt`.');
      }
      if (city.length > MAX_PLACE_NAME || country.length > MAX_PLACE_NAME) {
        return error('That city or country name is too long.');
      }
      return { type: 'city', city: city.toLowerCase(), country: country.toLowerCase() };
    }
    case 'emoji': {
      const emoji = argument.toLowerCase();
      return /^:[a-z0-9_+'-]{1,98}:$/.test(emoji) ? { type: 'emoji', emoji } : error('Give a Slack emoji code, for example: `/prayer emoji :mosque:`.');
    }
    case 'text':
      return argument !== '' && argument.length <= MAX_STATUS_TEXT
        ? { type: 'text', text: argument }
        : error(`Give status text up to ${MAX_STATUS_TEXT} characters, for example: \`/prayer text At prayer, back soon\`.`);
    case 'dnd':
      if (argument === 'on' || argument === 'off') {
        return { type: 'dnd', enabled: argument === 'on' };
      }
      return error('Use `/prayer dnd on` or `/prayer dnd off`.');
    default:
      return error(`I don't know "${slackEscape(name)}". Type \`/prayer help\` to see the commands.`);
  }
}

function reply(text: string): Response {
  return Response.json({ response_type: 'ephemeral', text });
}

function titleCase(value: string): string {
  return value.replace(/(^|[\s-])(\p{L})/gu, (_match, separator: string, letter: string) => separator + letter.toUpperCase());
}

/** "القاهرة - Cairo" for a governorate, else "City, Country". Escaped for Slack. */
export function locationLabel(city: string, country: string): string {
  const governorate = findGovernorate(city, country);
  return slackEscape(governorate ? governorateLabel(governorate) : `${titleCase(city)}, ${titleCase(country)}`);
}

function helpText(env: Env): string {
  return [
    '*Prayer Status* sets your Slack status and pauses notifications at prayer times.',
    `New here? <${env.APP_URL}/install|Connect your account> first.`,
    '',
    '`/prayer settings` show your settings',
    '`/prayer today` show today’s prayer times',
    '`/prayer pause` / `/prayer resume` stop or restart it',
    '`/prayer prayers dhuhr, asr, maghrib` choose prayers (or `all`)',
    '`/prayer duration 20` minutes per prayer',
    "`/prayer jumuah 60` minutes for Jumu'ah (Friday Dhuhr)",
    '`/prayer offset 5` start minutes after the adhan',
    '`/prayer city` choose your governorate from a list',
    '`/prayer city Dubai, UAE` set a place outside Egypt',
    '`/prayer method 5` calculation method (Egypt = 5)',
    '`/prayer emoji :mosque:` and `/prayer text At prayer` set the status',
    '`/prayer dnd on|off` pause notifications too',
    '`/prayer disconnect` remove your account and data',
  ].join('\n');
}

function settingsText(install: InstallRow): string {
  const prayers = parseStoredPrayers(install.prayers);
  return [
    '*Your Prayer Status settings*',
    `• Location: ${locationLabel(install.city, install.country)} (method ${install.method})`,
    `• Prayers: ${prayers.length > 0 ? prayers.join(', ') : 'none'}`,
    `• Length: ${install.duration_minutes} min, Jumu'ah ${install.jumuah_minutes} min, starting ${install.offset_minutes} min after the adhan`,
    `• Status: ${install.status_emoji} ${slackEscape(install.status_text)}`,
    `• Do Not Disturb: ${install.dnd === 1 ? 'on' : 'off'}`,
    `• Paused: ${install.paused === 1 ? 'yes' : 'no'}`,
  ].join('\n');
}

interface TimeRow {
  date: string;
  prayer: string;
  starts_at: number;
  is_friday: number;
  timezone: string;
}

async function loadTimes(db: D1Database, location: Location, now: number): Promise<TimeRow[]> {
  const { results } = await db
    .prepare(
      `SELECT date, prayer, starts_at, is_friday, timezone FROM prayer_times
       WHERE city = ?1 AND country = ?2 AND method = ?3 AND starts_at BETWEEN ?4 AND ?5
       ORDER BY starts_at`,
    )
    .bind(location.city, location.country, location.method, now - 2 * 86400, now + 2 * 86400)
    .all<TimeRow>();
  return results;
}

async function todayText(env: Env, install: InstallRow, now: number): Promise<string> {
  let rows = await loadTimes(env.DB, install, now);
  if (rows.length === 0) {
    await ensureLocationTimes(env.DB, install, new Date(now * 1000), { remaining: 3 });
    rows = await loadTimes(env.DB, install, now);
  }
  const timezone = rows[0]?.timezone;
  if (!timezone) {
    return 'I could not load prayer times yet. Try again in a minute.';
  }

  const localToday = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now * 1000));
  const formatTime = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  const enabled = new Set<string>(parseStoredPrayers(install.prayers));

  const lines = rows
    .filter((row) => row.date === localToday)
    .map((row) => {
      const name = row.prayer === 'Dhuhr' && row.is_friday === 1 ? "Dhuhr (Jumu'ah)" : row.prayer;
      return `• ${name}: ${formatTime.format(new Date(row.starts_at * 1000))}${enabled.has(row.prayer) ? '  :white_check_mark:' : ''}`;
    });

  return [`*Prayer times today in ${locationLabel(install.city, install.country)}* (${timezone})`, ...lines, '', ':white_check_mark: = your status changes'].join('\n');
}

/** Loads times for a new location first, so a typo never saves. Returns an error message or null. */
async function checkLocation(env: Env, location: Location, now: number): Promise<string | null> {
  try {
    await ensureLocationTimes(env.DB, location, new Date(now * 1000), { remaining: 3 });
    return null;
  } catch (failure) {
    log('command.location_failed', { city: location.city, country: location.country, error: String(failure) });
    if (failure instanceof PrayerTimesError && failure.status >= 500) {
      return 'The prayer times service is busy. Try again in a minute.';
    }
    return `I could not find prayer times for "${slackEscape(location.city)}, ${slackEscape(location.country)}". Check the spelling and try again.`;
  }
}

/** POST /slack/commands. The request signature is already checked. Slack waits up to 3 seconds. */
export async function handleCommand(env: Env, form: URLSearchParams, now: number): Promise<Response> {
  const teamId = form.get('team_id') ?? '';
  const userId = form.get('user_id') ?? '';
  const command = parseCommand(form.get('text') ?? '');

  if (command.type === 'help') {
    return reply(helpText(env));
  }
  if (command.type === 'error') {
    return reply(command.message);
  }

  const install = await getInstall(env.DB, teamId, userId);
  if (!install) {
    return reply(`You are not connected yet. <${env.APP_URL}/install|Connect Prayer Status> to start.`);
  }

  const save = async (patch: Partial<Settings>, message: string): Promise<Response> => {
    await updateSettings(env.DB, teamId, userId, patch, now);
    return reply(message);
  };

  switch (command.type) {
    case 'settings':
      return reply(settingsText(install));
    case 'today':
      return reply(await todayText(env, install, now));
    case 'pause':
      return save({ paused: 1 }, 'Paused. Your status will not change until you type `/prayer resume`.');
    case 'resume':
      return save({ paused: 0 }, 'Resumed. Your status will change at the next prayer.');
    case 'prayers':
      return save({ prayers: command.prayers.join(',') }, `Prayers set to ${command.prayers.join(', ')}.`);
    case 'duration':
      return save({ duration_minutes: command.minutes }, `Each prayer now lasts ${command.minutes} minutes.`);
    case 'jumuah':
      return save({ jumuah_minutes: command.minutes }, `Jumu'ah now lasts ${command.minutes} minutes.`);
    case 'offset':
      return save({ offset_minutes: command.minutes }, `Your status now starts ${command.minutes} minutes after the adhan.`);
    case 'emoji':
      return save({ status_emoji: command.emoji }, `Status emoji set to ${command.emoji}.`);
    case 'text':
      return save({ status_text: command.text }, `Status text set to "${slackEscape(command.text)}".`);
    case 'dnd':
      return save({ dnd: command.enabled ? 1 : 0 }, `Do Not Disturb during prayer is ${command.enabled ? 'on' : 'off'}.`);
    case 'city': {
      const problem = await checkLocation(env, { city: command.city, country: command.country, method: install.method }, now);
      if (problem !== null) {
        return reply(problem);
      }
      return save({ city: command.city, country: command.country }, `Location set to ${locationLabel(command.city, command.country)}.`);
    }
    case 'choose_location':
      return Response.json(governoratePicker(install.city, install.country));
    case 'method': {
      const problem = await checkLocation(env, { city: install.city, country: install.country, method: command.method }, now);
      if (problem !== null) {
        return reply(problem);
      }
      return save({ method: command.method }, `Calculation method set to ${command.method}.`);
    }
    case 'disconnect': {
      try {
        await revokeToken(await decryptText(install.user_token, env.TOKEN_ENCRYPTION_KEY));
      } catch (failure) {
        log('command.revoke_failed', { team_id: teamId, user_id: userId, error: String(failure) });
      }
      await deleteInstall(env.DB, teamId, userId);
      return reply('Disconnected. Your token and settings are deleted.');
    }
  }
}
