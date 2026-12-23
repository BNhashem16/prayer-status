import { isRecord, asString } from '../util';
import { findGovernorate } from './governorates';
import { PRAYERS, type PrayerName } from './prayers';

export interface Location {
  city: string;
  country: string;
  method: number;
}

export interface DayTimes {
  /** Local date, YYYY-MM-DD. */
  date: string;
  isFriday: boolean;
  timezone: string;
  /** Unix seconds (UTC) per prayer. */
  times: Record<PrayerName, number>;
}

export class PrayerTimesError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'PrayerTimesError';
  }
}

/** Aladhan wants DD-MM-YYYY. */
export function aladhanDateParam(day: Date): string {
  const dd = String(day.getUTCDate()).padStart(2, '0');
  const mm = String(day.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${day.getUTCFullYear()}`;
}

export function isoDate(day: Date): string {
  return day.toISOString().slice(0, 10);
}

/** Fetches one day of prayer times. Free public API: https://aladhan.com/prayer-times-api */
export async function fetchDayTimes(location: Location, day: Date, fetcher: typeof fetch = fetch): Promise<DayTimes> {
  const governorate = findGovernorate(location.city, location.country);
  let url: URL;
  if (governorate) {
    // why: coordinates avoid Aladhan's city-name lookup, which can miss or pick the wrong place.
    url = new URL(`https://api.aladhan.com/v1/timings/${aladhanDateParam(day)}`);
    url.searchParams.set('latitude', String(governorate.latitude));
    url.searchParams.set('longitude', String(governorate.longitude));
    url.searchParams.set('timezonestring', 'Africa/Cairo');
  } else {
    url = new URL(`https://api.aladhan.com/v1/timingsByCity/${aladhanDateParam(day)}`);
    url.searchParams.set('city', location.city);
    url.searchParams.set('country', location.country);
  }
  url.searchParams.set('method', String(location.method));
  url.searchParams.set('iso8601', 'true');

  const response = await fetcher(url.toString(), { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw new PrayerTimesError(`Aladhan returned HTTP ${response.status}`, response.status);
  }

  const body: unknown = await response.json();
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;
  const timings = data && isRecord(data.timings) ? data.timings : null;
  const date = data && isRecord(data.date) && isRecord(data.date.gregorian) ? data.date.gregorian : null;
  const meta = data && isRecord(data.meta) ? data.meta : null;
  if (!timings || !date || !meta) {
    throw new PrayerTimesError('Aladhan response has an unexpected shape', 502);
  }

  const times = {} as Record<PrayerName, number>;
  for (const prayer of PRAYERS) {
    const milliseconds = Date.parse(asString(timings[prayer]));
    if (Number.isNaN(milliseconds)) {
      throw new PrayerTimesError(`Aladhan response has no valid time for ${prayer}`, 502);
    }
    times[prayer] = Math.floor(milliseconds / 1000);
  }

  const [dd, mm, yyyy] = asString(date.date).split('-');
  if (!dd || !mm || !yyyy) {
    throw new PrayerTimesError('Aladhan response has no valid date', 502);
  }
  const weekday = isRecord(date.weekday) ? asString(date.weekday.en) : '';

  return {
    date: `${yyyy}-${mm}-${dd}`,
    isFriday: weekday === 'Friday',
    timezone: asString(meta.timezone) || 'UTC',
    times,
  };
}
