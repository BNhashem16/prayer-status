export const PRAYERS = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'] as const;

export type PrayerName = (typeof PRAYERS)[number];

export function isPrayerName(value: string): value is PrayerName {
  return (PRAYERS as readonly string[]).includes(value);
}

const ALIASES: Record<string, PrayerName> = {
  fajr: 'Fajr',
  fajer: 'Fajr',
  subh: 'Fajr',
  dhuhr: 'Dhuhr',
  duhr: 'Dhuhr',
  zuhr: 'Dhuhr',
  dhuhur: 'Dhuhr',
  asr: 'Asr',
  maghrib: 'Maghrib',
  magrib: 'Maghrib',
  isha: 'Isha',
  ishaa: 'Isha',
  'الفجر': 'Fajr',
  'فجر': 'Fajr',
  'الظهر': 'Dhuhr',
  'ظهر': 'Dhuhr',
  'العصر': 'Asr',
  'عصر': 'Asr',
  'المغرب': 'Maghrib',
  'مغرب': 'Maghrib',
  'العشاء': 'Isha',
  'عشاء': 'Isha',
};

/**
 * Parses user input such as "dhuhr, asr", "الظهر العصر" or "all".
 * Returns null when any word is not a prayer name.
 */
export function parsePrayerList(input: string): PrayerName[] | null {
  const words = input
    .toLowerCase()
    .split(/[\s,،]+/u)
    .filter((word) => word.length > 0);

  if (words.length === 0) {
    return null;
  }
  if (words.length === 1 && (words[0] === 'all' || words[0] === 'الكل')) {
    return [...PRAYERS];
  }

  const chosen = new Set<PrayerName>();
  for (const word of words) {
    const prayer = ALIASES[word];
    if (prayer === undefined) {
      return null;
    }
    chosen.add(prayer);
  }

  return PRAYERS.filter((prayer) => chosen.has(prayer));
}

export function parseStoredPrayers(csv: string): PrayerName[] {
  const stored = new Set(csv.split(','));
  return PRAYERS.filter((prayer) => stored.has(prayer));
}
