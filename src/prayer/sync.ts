import { log } from '../env';
import { fetchDayTimes, isoDate, type Location } from './aladhan';
import { PRAYERS } from './prayers';

export interface FetchBudget {
  remaining: number;
}

/**
 * Makes sure prayer times exist for yesterday, today and tomorrow (UTC dates)
 * for one location. Three dates cover every time zone's local "today".
 * Each missing date costs one Aladhan request from the budget.
 */
export async function ensureLocationTimes(db: D1Database, location: Location, now: Date, budget: FetchBudget, fetcher: typeof fetch = fetch): Promise<void> {
  for (const dayOffset of [0, 1, -1]) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset));
    const existing = await db
      .prepare('SELECT 1 FROM prayer_times WHERE city = ?1 AND country = ?2 AND method = ?3 AND date = ?4 LIMIT 1')
      .bind(location.city, location.country, location.method, isoDate(day))
      .first();
    if (existing !== null) {
      continue;
    }
    if (budget.remaining <= 0) {
      return;
    }
    budget.remaining--;

    const dayTimes = await fetchDayTimes(location, day, fetcher);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO prayer_times (city, country, method, date, prayer, starts_at, is_friday, timezone)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    );
    await db.batch(
      PRAYERS.map((prayer) =>
        insert.bind(location.city, location.country, location.method, dayTimes.date, prayer, dayTimes.times[prayer], dayTimes.isFriday ? 1 : 0, dayTimes.timezone),
      ),
    );
  }
}

/** Hourly job: fill missing prayer times for every location in use, then drop old rows. */
export async function syncAllLocations(db: D1Database, nowSeconds: number): Promise<void> {
  const { results } = await db.prepare('SELECT DISTINCT city, country, method FROM installs').all<Location>();
  // why: the free plan allows 50 outside requests per run; keep room for safety.
  const budget: FetchBudget = { remaining: 40 };
  const now = new Date(nowSeconds * 1000);

  for (const location of results) {
    try {
      await ensureLocationTimes(db, location, now, budget);
    } catch (error) {
      log('prayer_times.sync_failed', { city: location.city, country: location.country, error: String(error) });
    }
  }

  await db.batch([
    db.prepare('DELETE FROM prayer_times WHERE starts_at < ?1').bind(nowSeconds - 3 * 86400),
    db.prepare("DELETE FROM prayer_events WHERE state = 'done' AND ends_at < ?1").bind(nowSeconds - 7 * 86400),
  ]);
}
