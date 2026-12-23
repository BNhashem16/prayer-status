export const EGYPT = 'egypt';

export interface Governorate {
  /** Stored in installs.city. Stable: never rename a key that is in use. */
  key: string;
  nameEn: string;
  nameAr: string;
  /** Capital city coordinates, used for the prayer time calculation. */
  latitude: number;
  longitude: number;
}

/** The 27 governorates of Egypt. Prayer times use each governorate's capital. */
export const GOVERNORATES: readonly Governorate[] = [
  { key: 'cairo', nameEn: 'Cairo', nameAr: 'القاهرة', latitude: 30.0444, longitude: 31.2357 },
  { key: 'giza', nameEn: 'Giza', nameAr: 'الجيزة', latitude: 30.0131, longitude: 31.2089 },
  { key: 'alexandria', nameEn: 'Alexandria', nameAr: 'الإسكندرية', latitude: 31.2001, longitude: 29.9187 },
  { key: 'qalyubia', nameEn: 'Qalyubia', nameAr: 'القليوبية', latitude: 30.4659, longitude: 31.1848 },
  { key: 'sharqia', nameEn: 'Sharqia', nameAr: 'الشرقية', latitude: 30.5877, longitude: 31.502 },
  { key: 'dakahlia', nameEn: 'Dakahlia', nameAr: 'الدقهلية', latitude: 31.0409, longitude: 31.3785 },
  { key: 'gharbia', nameEn: 'Gharbia', nameAr: 'الغربية', latitude: 30.7865, longitude: 31.0004 },
  { key: 'monufia', nameEn: 'Monufia', nameAr: 'المنوفية', latitude: 30.552, longitude: 31.0094 },
  { key: 'beheira', nameEn: 'Beheira', nameAr: 'البحيرة', latitude: 31.0341, longitude: 30.4682 },
  { key: 'kafr-el-sheikh', nameEn: 'Kafr El Sheikh', nameAr: 'كفر الشيخ', latitude: 31.1107, longitude: 30.9388 },
  { key: 'damietta', nameEn: 'Damietta', nameAr: 'دمياط', latitude: 31.4165, longitude: 31.8133 },
  { key: 'port-said', nameEn: 'Port Said', nameAr: 'بورسعيد', latitude: 31.2653, longitude: 32.3019 },
  { key: 'ismailia', nameEn: 'Ismailia', nameAr: 'الإسماعيلية', latitude: 30.5965, longitude: 32.2715 },
  { key: 'suez', nameEn: 'Suez', nameAr: 'السويس', latitude: 29.9668, longitude: 32.5498 },
  { key: 'north-sinai', nameEn: 'North Sinai', nameAr: 'شمال سيناء', latitude: 31.1316, longitude: 33.7984 },
  { key: 'south-sinai', nameEn: 'South Sinai', nameAr: 'جنوب سيناء', latitude: 28.2364, longitude: 33.6254 },
  { key: 'faiyum', nameEn: 'Faiyum', nameAr: 'الفيوم', latitude: 29.3084, longitude: 30.8428 },
  { key: 'beni-suef', nameEn: 'Beni Suef', nameAr: 'بني سويف', latitude: 29.0661, longitude: 31.0994 },
  { key: 'minya', nameEn: 'Minya', nameAr: 'المنيا', latitude: 28.1099, longitude: 30.7503 },
  { key: 'asyut', nameEn: 'Asyut', nameAr: 'أسيوط', latitude: 27.1809, longitude: 31.1837 },
  { key: 'sohag', nameEn: 'Sohag', nameAr: 'سوهاج', latitude: 26.5591, longitude: 31.6957 },
  { key: 'qena', nameEn: 'Qena', nameAr: 'قنا', latitude: 26.1551, longitude: 32.716 },
  { key: 'luxor', nameEn: 'Luxor', nameAr: 'الأقصر', latitude: 25.6872, longitude: 32.6396 },
  { key: 'aswan', nameEn: 'Aswan', nameAr: 'أسوان', latitude: 24.0889, longitude: 32.8998 },
  { key: 'red-sea', nameEn: 'Red Sea', nameAr: 'البحر الأحمر', latitude: 27.2579, longitude: 33.8116 },
  { key: 'new-valley', nameEn: 'New Valley', nameAr: 'الوادي الجديد', latitude: 25.439, longitude: 30.5586 },
  { key: 'matrouh', nameEn: 'Matrouh', nameAr: 'مطروح', latitude: 31.3543, longitude: 27.2373 },
];

const BY_KEY = new Map(GOVERNORATES.map((governorate) => [governorate.key, governorate]));

/** Returns the governorate for an Egypt location, or null for any other place. */
export function findGovernorate(city: string, country: string): Governorate | null {
  return country === EGYPT ? (BY_KEY.get(city) ?? null) : null;
}

export function governorateByKey(key: string): Governorate | null {
  return BY_KEY.get(key) ?? null;
}

export function governorateLabel(governorate: Governorate): string {
  return `${governorate.nameAr} - ${governorate.nameEn}`;
}
