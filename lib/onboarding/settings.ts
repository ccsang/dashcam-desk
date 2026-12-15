import type { DesktopPluginManifest } from '../plugins/contracts.ts';

export type OnboardingDevicePreset = 'vantrue' | 'generic';
export type OnboardingRegion = 'shenzhen' | 'other';

export interface OnboardingSettings {
  completed: boolean;
  devicePreset: OnboardingDevicePreset;
  anchorPluginId: string;
  region: OnboardingRegion;
  cityCode: string;
  platePrefix: string;
}

export const ONBOARDING_PREFERENCE_KEY = 'onboardingSettings.v1';

export const PLATE_PREFIX_RE =
  /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z]$/u;

export const COMMON_PLATE_PREFIX_PRESETS = [
  '粤B',
  '粤A',
  '京A',
  '沪A',
  '浙A',
  '苏A',
  '川A',
  '鄂A',
] as const;

export const defaultOnboardingSettings: OnboardingSettings = {
  completed: false,
  devicePreset: 'vantrue',
  anchorPluginId: 'builtin.anchor.photo',
  region: 'other',
  cityCode: '',
  platePrefix: '',
};

export function normalizePlatePrefix(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase().replace(/[·•.\-\s]/gu, '');
  return PLATE_PREFIX_RE.test(cleaned) ? cleaned : '';
}

export function parseOnboardingSettings(value: unknown): OnboardingSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('引导配置格式无效。');
  }
  const raw = value as Record<string, unknown>;
  const completed = typeof raw.completed === 'boolean' ? raw.completed : false;
  const devicePreset: OnboardingDevicePreset =
    raw.devicePreset === 'generic' ? 'generic' : 'vantrue';
  const anchorPluginId =
    typeof raw.anchorPluginId === 'string' && raw.anchorPluginId.trim()
      ? raw.anchorPluginId.trim().slice(0, 100)
      : devicePreset === 'vantrue'
        ? 'builtin.anchor.photo'
        : 'builtin.anchor.locked-video';
  const region: OnboardingRegion = raw.region === 'shenzhen' ? 'shenzhen' : 'other';
  const cityCodeRaw = typeof raw.cityCode === 'string' ? raw.cityCode.trim() : '';
  const cityCode = /^[0-9]{2,6}$/u.test(cityCodeRaw)
    ? cityCodeRaw
    : region === 'shenzhen'
      ? '440300'
      : '';
  let platePrefix = '';
  if (typeof raw.platePrefix === 'string' && raw.platePrefix.trim()) {
    platePrefix = normalizePlatePrefix(raw.platePrefix);
    if (!platePrefix) {
      throw new Error('默认车牌前缀须为省简称加城市字母，例如 粤B、沪A、京A。');
    }
  }
  return {
    completed,
    devicePreset,
    anchorPluginId,
    region,
    cityCode,
    platePrefix,
  };
}

export function readOnboardingSettings(raw: string | null): OnboardingSettings {
  if (!raw) return { ...defaultOnboardingSettings };
  try {
    return parseOnboardingSettings(JSON.parse(raw));
  } catch {
    return { ...defaultOnboardingSettings };
  }
}

export function isAnchorManifest(manifest: DesktopPluginManifest): boolean {
  return manifest.provides.includes('event.anchor@1');
}
