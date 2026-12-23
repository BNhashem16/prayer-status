import type { InstallRow } from '../db';
import type { SlackStatus } from '../slack/api';
import type { PrayerName } from './prayers';

type DurationSettings = Pick<InstallRow, 'duration_minutes' | 'jumuah_minutes'>;
type StatusSettings = Pick<InstallRow, 'status_text' | 'status_emoji'>;

/** Friday Dhuhr is Jumu'ah and gets its own, usually longer, block. */
export function blockMinutes(settings: DurationSettings, prayer: PrayerName, isFriday: boolean): number {
  return isFriday && prayer === 'Dhuhr' ? settings.jumuah_minutes : settings.duration_minutes;
}

export function isPrayerStatus(status: SlackStatus, settings: StatusSettings): boolean {
  return status.text === settings.status_text && status.emoji === settings.status_emoji;
}

function isEmpty(status: SlackStatus): boolean {
  return status.text === '' && status.emoji === '';
}

/**
 * Returns the status to put back after the prayer block, or null when there is
 * nothing worth saving (empty, already ours, or it expires before the block ends).
 */
export function statusToSave(current: SlackStatus, settings: StatusSettings, endsAt: number): SlackStatus | null {
  if (isEmpty(current) || isPrayerStatus(current, settings)) {
    return null;
  }
  if (current.expiration !== 0 && current.expiration <= endsAt) {
    return null;
  }
  return current;
}

export type EndAction = { action: 'restore'; status: SlackStatus } | { action: 'clear' } | { action: 'leave' };

/**
 * Decides what to do when a block ends. If the user changed their status during
 * the block, their choice wins and nothing is touched.
 */
export function endAction(current: SlackStatus, settings: StatusSettings, saved: SlackStatus | null, now: number): EndAction {
  const ours = isPrayerStatus(current, settings);
  if (!ours && !isEmpty(current)) {
    return { action: 'leave' };
  }
  if (saved && (saved.expiration === 0 || saved.expiration > now)) {
    return { action: 'restore', status: saved };
  }
  return ours ? { action: 'clear' } : { action: 'leave' };
}
