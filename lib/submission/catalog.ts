/** Shared vehicle and violation taxonomy definitions for compatible platform transport plugins. */
export const platformVehicleTypes = [
  { value: '01', label: '蓝牌' },
  { value: '05', label: '小型新能源车' },
  { value: '04', label: '香港号牌' },
] as const;
/** These labels exist in the mini-program, but their car_type values are not in our captures. */
export const unverifiedPlatformVehicleTypes = [
  '大型新能源车号牌',
  '澳门号牌',
  '黄牌',
  '黑牌',
  '警车',
  '挂车',
] as const;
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
export function plateFormatHint(plate: string): string | undefined {
  const normalized = platformPlateNumber(plate);
  if (/^粤Z[A-Z0-9]{4}澳$/u.test(normalized)) return '澳门号牌';
  if (normalized.endsWith('警')) return '警车号牌';
  if (normalized.endsWith('挂')) return '挂车号牌';
  if (
    /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][0-9]{5}[DF]$/u.test(
      normalized,
    )
  )
    return '大型新能源车号牌';
  return undefined;
}
/** Preselect only ordinary-format plates and likely small-NEV plates. Color needs evidence. */
export function suggestPlatformVehicleType(
  plate: string,
): PlatformVehicleType | undefined {
  if (isHongKongPlate(plate)) return '04';
  if (plateFormatHint(plate)) return undefined;
  const normalized = platformPlateNumber(plate);
  const match =
    /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z]([A-Z0-9]{5,6})$/u.exec(
      normalized,
    );
  if (!match) return undefined;
  const suffix = match[1];
  if (suffix.length === 5) return '01';
  // Large NEV plates end in D/F, while small NEV plates start with a letter.
  if (/^[A-Z][A-Z0-9]{5}$/u.test(suffix) && !/^[0-9]{5}[DF]$/u.test(suffix))
    return '05';
  return undefined;
}
/** Codes and platform categories are separate taxonomies. Unknown codes never fall back to "other". */
export function resolvePlatformViolation(
  code: string,
  name: string,
): PlatformViolationType | undefined {
  const known: Record<string, PlatformViolationType> = {
    1117: 4,
    81001: 8,
    86371: 3,
    81030: 5,
    '8001C或8001D': 9,
    '8001C': 9,
    '8001D': 9,
    // User confirmed 未交替通行 belongs to the platform's 其他 category, 2026-09-23.
    '8003C或8003D': 99,
    '8003C': 99,
    '8003D': 99,
  };
  if (code.trim())
    return Object.hasOwn(known, code.trim()) ? known[code.trim()] : undefined;
  if (['占公交车道', '占用公交车道行驶'].includes(name.trim())) return 2;
  return platformViolationTypes.find((item) => item.label === name.trim())
    ?.value;
}
