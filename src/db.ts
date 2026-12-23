export interface InstallRow {
  team_id: string;
  user_id: string;
  user_token: string;
  city: string;
  country: string;
  method: number;
  prayers: string;
  duration_minutes: number;
  jumuah_minutes: number;
  offset_minutes: number;
  status_emoji: string;
  status_text: string;
  dnd: number;
  paused: number;
  created_at: number;
  updated_at: number;
}

export interface PrayerEventRow {
  team_id: string;
  user_id: string;
  date: string;
  prayer: string;
  state: 'starting' | 'active' | 'done';
  claimed_at: number;
  ends_at: number;
  prev_text: string | null;
  prev_emoji: string | null;
  prev_expiration: number | null;
}

export interface Settings {
  city: string;
  country: string;
  method: number;
  prayers: string;
  duration_minutes: number;
  jumuah_minutes: number;
  offset_minutes: number;
  status_emoji: string;
  status_text: string;
  dnd: number;
  paused: number;
}

/** Column names that settings updates may touch. Guards the dynamic SET clause. */
const SETTING_COLUMNS: readonly (keyof Settings)[] = [
  'city',
  'country',
  'method',
  'prayers',
  'duration_minutes',
  'jumuah_minutes',
  'offset_minutes',
  'status_emoji',
  'status_text',
  'dnd',
  'paused',
];

export async function getInstall(db: D1Database, teamId: string, userId: string): Promise<InstallRow | null> {
  return db.prepare('SELECT * FROM installs WHERE team_id = ?1 AND user_id = ?2').bind(teamId, userId).first<InstallRow>();
}

export async function saveInstallToken(db: D1Database, teamId: string, userId: string, encryptedToken: string, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO installs (team_id, user_id, user_token, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?4)
       ON CONFLICT (team_id, user_id) DO UPDATE SET user_token = excluded.user_token, updated_at = excluded.updated_at`,
    )
    .bind(teamId, userId, encryptedToken, now)
    .run();
}

export async function updateSettings(db: D1Database, teamId: string, userId: string, patch: Partial<Settings>, now: number): Promise<void> {
  const entries = SETTING_COLUMNS.filter((column) => patch[column] !== undefined).map((column) => [column, patch[column]] as const);
  if (entries.length === 0) {
    return;
  }
  const assignments = entries.map(([column], index) => `${column} = ?${index + 1}`).join(', ');
  const values = entries.map(([, value]) => value as string | number);
  const base = entries.length;
  await db
    .prepare(`UPDATE installs SET ${assignments}, updated_at = ?${base + 1} WHERE team_id = ?${base + 2} AND user_id = ?${base + 3}`)
    .bind(...values, now, teamId, userId)
    .run();
}

export async function deleteInstall(db: D1Database, teamId: string, userId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM prayer_events WHERE team_id = ?1 AND user_id = ?2').bind(teamId, userId),
    db.prepare('DELETE FROM installs WHERE team_id = ?1 AND user_id = ?2').bind(teamId, userId),
  ]);
}

export async function deleteTeam(db: D1Database, teamId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM prayer_events WHERE team_id = ?1').bind(teamId),
    db.prepare('DELETE FROM installs WHERE team_id = ?1').bind(teamId),
  ]);
}
