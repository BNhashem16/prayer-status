-- One row per Slack user who connected the app.
CREATE TABLE installs (
  team_id          TEXT    NOT NULL,
  user_id          TEXT    NOT NULL,
  user_token       TEXT    NOT NULL, -- AES-GCM encrypted Slack user token
  city             TEXT    NOT NULL DEFAULT 'cairo',
  country          TEXT    NOT NULL DEFAULT 'egypt',
  method           INTEGER NOT NULL DEFAULT 5, -- Aladhan method, 5 = Egyptian General Authority of Survey
  prayers          TEXT    NOT NULL DEFAULT 'Dhuhr,Asr,Maghrib',
  duration_minutes INTEGER NOT NULL DEFAULT 20,
  jumuah_minutes   INTEGER NOT NULL DEFAULT 60,
  offset_minutes   INTEGER NOT NULL DEFAULT 0,
  status_emoji     TEXT    NOT NULL DEFAULT ':mosque:',
  status_text      TEXT    NOT NULL DEFAULT 'At prayer',
  dnd              INTEGER NOT NULL DEFAULT 1,
  paused           INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX installs_location ON installs (city, country, method);

-- Prayer times per location and local date, shared by every user in that location.
CREATE TABLE prayer_times (
  city      TEXT    NOT NULL,
  country   TEXT    NOT NULL,
  method    INTEGER NOT NULL,
  date      TEXT    NOT NULL, -- local date, YYYY-MM-DD
  prayer    TEXT    NOT NULL, -- Fajr | Dhuhr | Asr | Maghrib | Isha
  starts_at INTEGER NOT NULL, -- unix seconds, UTC
  is_friday INTEGER NOT NULL DEFAULT 0,
  timezone  TEXT    NOT NULL,
  PRIMARY KEY (city, country, method, date, prayer)
);
CREATE INDEX prayer_times_starts_at ON prayer_times (starts_at);

-- One row per user per prayer block. Holds the status to put back afterwards.
CREATE TABLE prayer_events (
  team_id         TEXT    NOT NULL,
  user_id         TEXT    NOT NULL,
  date            TEXT    NOT NULL,
  prayer          TEXT    NOT NULL,
  state           TEXT    NOT NULL, -- starting | active | done
  claimed_at      INTEGER NOT NULL,
  ends_at         INTEGER NOT NULL,
  prev_text       TEXT,
  prev_emoji      TEXT,
  prev_expiration INTEGER,
  PRIMARY KEY (team_id, user_id, date, prayer)
);
CREATE INDEX prayer_events_state_ends_at ON prayer_events (state, ends_at);
