/** Shared vehicle and violation taxonomy definitions for compatible platform transport plugins. */
export const platformVehicleTypes = [
  { value: '01', label: '蓝牌' },
  { value: '02', label: '黄牌' },
  { value: '03', label: '黑牌' },
  { value: '04', label: '港澳号牌' },
  { value: '05', label: '小型新能源车' },
  { value: '06', label: '大型新能源车' },
] as const;

export const unverifiedPlatformVehicleTypes = [] as const;

/** Vehicle type codes returned by Shenzhen history sync (`08`/`09` are read-only history codes). */
export const platformRemoteVehicleTypeLabels: Readonly<Record<string, string>> = {
  '01': '蓝牌',
  '02': '黄牌',
  '03': '黑牌',
  '04': '港澳号牌',
  '05': '小型新能源车',
  '06': '大型新能源车',
  '08': '警车',
  '09': '挂车',
};

export type PlatformVehicleType =
  (typeof platformVehicleTypes)[number]['value'];

export const platformViolationTypes = [
  { value: 2, label: '占用公交车道' },
  { value: 3, label: '占应急车道' },
  { value: 4, label: '压实线' },
  { value: 5, label: '占用导流线' },
  { value: 8, label: '变道不打灯' },
  { value: 9, label: '不按规定车道行驶' },
  { value: 99, label: '其他' },
] as const;

/** Complete violation category labels returned by Shenzhen history sync (`1`/`6`/`7` are read-only history codes). */
export const platformRemoteViolationTypeLabels: Readonly<Record<number, string>> = {
  1: '违停',
  2: '占用公交车道',
  3: '占应急车道',
  4: '压实线',
  5: '占用导流线',
  6: '客运大巴超员',
  7: '客运大巴超速',
  8: '变道不打灯',
  9: '不按规定车道行驶',
  99: '其他',
};

export type PlatformViolationType =
  (typeof platformViolationTypes)[number]['value'];
export function isPlatformViolationType(
  value: unknown,
): value is PlatformViolationType {
  return platformViolationTypes.some((item) => item.value === value);
}
export const platformStatusLabels: Readonly<Record<number, string>> = {
  0: '受理中',
  3: '审核通过',
  4: '审核未通过',
};
export function isPlatformVehicleType(
  value: unknown,
): value is PlatformVehicleType {
  return platformVehicleTypes.some((item) => item.value === value);
}
/** The platform stores car_num without visual plate separators. */
export function platformPlateNumber(plate: string): string {
  return plate
    .trim()
    .toUpperCase()
    .replace(/[·•‧.\s-]/gu, '');
}
export function isBareHongKongPlate(plate: string): boolean {
  return /^[A-Z]{2}[1-9][0-9]{3}$/u.test(platformPlateNumber(plate));
}
export function isHongKongPlate(plate: string): boolean {
  const normalized = platformPlateNumber(plate);
  return (
    /^粤Z[A-Z0-9]{4}港$/u.test(normalized) || isBareHongKongPlate(normalized)
  );
}
export function isHongKongOrMacauPlate(plate: string): boolean {
  const normalized = platformPlateNumber(plate);
  return (
    /^粤Z[A-Z0-9]{4}[港澳]$/u.test(normalized) ||
    isBareHongKongPlate(normalized)
  );
}

export function requiredPlatformVehicleType(
  plate: string,
): { value: PlatformVehicleType; label: string } | undefined {
  const normalized = platformPlateNumber(plate);
  if (isHongKongOrMacauPlate(normalized)) {
    return { value: '04', label: '港澳号牌' };
  }
  if (
    /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][0-9]{5}[DF]$/u.test(
      normalized,
    )
  ) {
    return { value: '06', label: '大型新能源车' };
  }
  if (normalized.endsWith('警')) {
    return { value: '01', label: '蓝牌（警车）' };
  }
  if (normalized.endsWith('挂')) {
    return { value: '02', label: '黄牌（挂车）' };
  }
  return undefined;
}

export function plateFormatHint(_plate: string): string | undefined {
  return undefined;
}

/** Preselect the deterministic platform vehicle type when the plate structure identifies one. */
export function suggestPlatformVehicleType(
  plate: string,
): PlatformVehicleType | undefined {
  const required = requiredPlatformVehicleType(plate);
  if (required) return required.value;
  const normalized = platformPlateNumber(plate);
  const match =
    /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z]([A-Z0-9]{5,6})$/u.exec(
      normalized,
    );
  if (!match) return undefined;
  const suffix = match[1];
  if (suffix.length === 5) return '01';
  // Small NEV plates start with a letter and do not end in D/F.
  if (/^[A-Z][A-Z0-9]{5}$/u.test(suffix) && !/^[0-9]{5}[DF]$/u.test(suffix))
    return '05';
  return undefined;
}
/** Codes and platform categories are separate taxonomies. Unknown codes never fall back to "other". */
export function resolvePlatformViolation(
  code: string,
  name: string,
): PlatformViolationType | undefined {
  const trimmedCode = code.trim();
  const trimmedName = name.trim();
  const known: Record<string, PlatformViolationType> = {
    1117: 4,
    81031: 4,
    81001: 8,
    86371: 3,
    89370: 3,
    4608: 3,
    81030: 5,
    1355: 9,
    4312: 9,
    6023: 9,
    6095: 9,
    '8001C或8001D': 9,
    '8001C': 9,
    '8001D': 9,
    // User confirmed 未交替通行 belongs to the platform's 其他 category, 2026-09-23.
    '8003C或8003D': 99,
    '8003C': 99,
    '8003D': 99,
  };
  if (trimmedCode) {
    if (trimmedCode === '80314') {
      // Keep the ambiguous combined bicycle/bus lane label unmapped so users confirm manually.
      return trimmedName.includes('非机动车') ? undefined : 2;
    }
    return Object.hasOwn(known, trimmedCode) ? known[trimmedCode] : undefined;
  }
  if (['占公交车道', '占用公交车道行驶'].includes(trimmedName)) return 2;
  return platformViolationTypes.find((item) => item.label === trimmedName)
    ?.value;
}
