export type AppLocale = 'zh-CN' | 'en';
export type LocalePreference = 'system' | AppLocale;

export const LOCALE_PREFERENCE_KEY = 'dashcam-desk-locale';

export function resolveAppLocale(
  preference: LocalePreference = 'system',
  navigatorLanguage?: string,
): AppLocale {
  if (preference === 'zh-CN' || preference === 'en') return preference;
  const raw = (
    navigatorLanguage ??
    (typeof navigator !== 'undefined' ? navigator.language : '')
  )
    .trim()
    .toLowerCase();
  return raw.startsWith('en') ? 'en' : 'zh-CN';
}

export function appBrandName(
  locale: AppLocale,
  channel?: string | null,
): string {
  const preview = channel === 'test';
  if (locale === 'en') {
    return preview ? 'Dashcam Desk Preview' : 'Dashcam Desk';
  }
  return preview ? '证据台测试版' : '证据台';
}

export function readLocalePreference(): LocalePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const saved = window.localStorage.getItem(LOCALE_PREFERENCE_KEY);
    if (saved === 'zh-CN' || saved === 'en' || saved === 'system') return saved;
  } catch {
    /* Storage may be unavailable. */
  }
  return 'system';
}

export function saveLocalePreference(preference: LocalePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_PREFERENCE_KEY, preference);
  } catch {
    /* Storage may be unavailable. */
  }
}
