import { gdViolationCodes, type RawViolationCodeRecord } from './violation-codes-gd.ts';
import { gxViolationCodes } from './violation-codes-gx.ts';

/** Upstream violation taxonomy imported from xingchequzheng.cn (#/profile/violation-query). */
export const violationSource =
  'https://xingchequzheng.cn/web/#/profile/violation-query';
export const officialViolationSource = violationSource;

export type ViolationCodeRegion = 'gd' | 'gx';

export interface ViolationOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly region: ViolationCodeRegion;
}

export interface ViolationReferenceDetail {
  readonly code: string;
  readonly behavior: string;
  readonly basis: string;
  readonly points: number | null;
  readonly fineYuan: number | null;
  readonly standardText: string | null;
  readonly measures: string | null;
  readonly region: ViolationCodeRegion;
}

/** Common colloquial search terms from xingchequzheng.cn to make long legal descriptions easy to find. */
export const violationSearchAliases: Readonly<Record<string, readonly string[]>> = {
  '81001': ['变道不打灯', '未打转向灯', '不开转向灯', '变道未打灯'],
  '80314': ['占用公交车道', '公交专用道', '公交道'],
  '86371': ['占用应急车道', '占应急车道行驶'],
  '89370': ['应急车道停车', '非紧急占用应急车道'],
  '4608': ['高速公路占应急车道'],
  '81030': ['占用导流线', '压导流线'],
  '1117': ['压实线', '压实线变道', '违反禁止标线'],
  '81031': ['压黄实线', '跨越黄色实线'],
  '8001C': ['不按规定车道行驶', '导向车道'],
  '8001D': ['不按规定车道行驶', '导向车道'],
  '8003C': ['未交替通行', '不按交替通行'],
  '8003D': ['未交替通行', '不按交替通行'],
  '1039': ['市政道路违法停车', '违停'],
  '1357': ['不礼让行人', '未礼让行人'],
  '1102': ['不按规定使用灯光', '远光灯'],
  '6095': ['不按规定车道行驶', '不按导向行驶'],
  '1043': ['加塞插队', '变道影响正常行驶'],
  '1363': ['加塞', '强行加塞', '穿插等候车辆'],
  '8312C': ['强行超车', '加塞插队', '深圳加塞'],
  '8312D': ['强行超车', '加塞插队'],
  '1087A': ['违规改装车', '非法改装'],
  '6014': ['抛洒物品', '遗洒载运物'],
  '80760': ['驾驶人抛洒垃圾', '车外抛物'],
  '80770': ['乘车人抛洒垃圾', '乘客抛物'],
  '8314C': ['玩手机', '打电话', '手持电话妨碍安全驾驶'],
  '8314D': ['抽烟', '其他妨碍安全驾驶'],
  '80315': ['占用黄方格', '人行横道停车'],
  '86360': ['闯红灯'],
  '80106': ['一次变更到不相邻车道'],
  '1373': ['逆行', '逆向行驶'],
  '4312': ['高速公路不按规定车道行驶', '不按规定车道行驶'],
  '1355': ['城市快速路不按规定车道行驶', '不按规定车道行驶'],
  '6023': ['普通道路不按规定车道行驶', '不按规定车道行驶'],
  '81101': ['驾驶人未系安全带', '高速安全带'],
  '81102': ['驾驶人未系安全带', '普通路安全带'],
  '80120': ['乘车人未系安全带', '高速乘车安全带'],
  '80134': ['乘车人未系安全带', '普通路乘车安全带'],
  '3028': ['身体伸出窗外'],
};

export const violationCodeDatasets: Readonly<
  Record<ViolationCodeRegion, readonly RawViolationCodeRecord[]>
> = {
  gd: gdViolationCodes,
  gx: gxViolationCodes,
};

export const allViolationCodeRecords: readonly RawViolationCodeRecord[] = [
  ...gdViolationCodes,
  ...gxViolationCodes,
];

function parseOptionalInt(raw: string | null): number | null {
  if (!raw || !/^\d+$/u.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function toOption(record: RawViolationCodeRecord): ViolationOption {
  const aliases = violationSearchAliases[record.code] ?? [];
  return {
    id: record.id,
    code: record.code,
    name: record.behavior,
    label: record.code ? `${record.code} · ${record.behavior}` : record.behavior,
    aliases,
    region: record.region,
  };
}

/** Full Guangdong/Shenzhen + national violation catalog imported from xingchequzheng.cn. */
export const violationOptions: readonly ViolationOption[] =
  gdViolationCodes.map(toOption);

function toReferenceDetail(
  record: RawViolationCodeRecord,
): ViolationReferenceDetail {
  return {
    code: record.code,
    behavior: record.behavior,
    basis: record.basis,
    points: parseOptionalInt(record.score),
    fineYuan: parseOptionalInt(record.standard),
    standardText: record.standard,
    measures: record.measures,
    region: record.region,
  };
}

const referenceMap: Record<string, ViolationReferenceDetail> = {};
const behaviorNameMap: Record<string, string> = {};
for (const record of gxViolationCodes) {
  const detail = toReferenceDetail(record);
  referenceMap[record.id] = detail;
  if (!(record.code in referenceMap)) referenceMap[record.code] = detail;
  const alias = violationSearchAliases[record.code]?.[0]?.trim();
  const behavior = record.behavior.trim();
  if (alias && behavior && !(behavior in behaviorNameMap)) {
    behaviorNameMap[behavior] = alias;
  }
}
for (const record of gdViolationCodes) {
  const detail = toReferenceDetail(record);
  referenceMap[record.id] = detail;
  referenceMap[record.code] = detail;
  const alias = violationSearchAliases[record.code]?.[0]?.trim();
  const behavior = record.behavior.trim();
  if (alias && behavior) {
    behaviorNameMap[behavior] = alias;
  }
}

export const violationReferenceDetails: Readonly<
  Record<string, ViolationReferenceDetail>
> = referenceMap;

export const behaviorNameToShortName: Readonly<Record<string, string>> =
  behaviorNameMap;

const MAX_AUTO_SHORT_LEN = 14;

/** Resolve a concise display label for a violation without mutating the underlying legal behavior name. */
export function violationShortName(input: {
  code?: string;
  name: string;
  aliases?: readonly string[];
}): string {
  const customAlias = input.aliases?.[0]?.trim();
  if (customAlias) return customAlias;
  const normalizedCode = input.code?.trim().toUpperCase();
  if (normalizedCode) {
    const byCode = violationSearchAliases[normalizedCode]?.[0]?.trim();
    if (byCode) return byCode;
  }
  const trimmedName = input.name.trim();
  if (!trimmedName) return '';
  const byBehavior = behaviorNameToShortName[trimmedName];
  if (byBehavior) return byBehavior;

  if (
    [...trimmedName].length <= MAX_AUTO_SHORT_LEN &&
    !/[（()）]/u.test(trimmedName)
  ) {
    return trimmedName;
  }

  let concise = trimmedName
    .replace(/（[^）]*）/gu, '')
    .replace(/\([^)]*\)/gu, '')
    .trim();
  concise = concise
    .replace(
      /^(?:驾驶机动车|机动车)(?:在高速公路、城市快速干道|在高速公路|在城市快速干道|在高速公路上|在城市快速路上|在道路上|在人行横道|在交叉路口)?/u,
      '',
    )
    .trim();
  concise = concise.replace(/的$/u, '').trim();
  if (!concise) concise = trimmedName;

  const chars = [...concise];
  if (chars.length <= MAX_AUTO_SHORT_LEN) return concise;
  return `${chars.slice(0, MAX_AUTO_SHORT_LEN - 1).join('')}…`;
}

/** Format combobox candidate label with short alias first and full legal wording preserved for exact lookup. */
export function violationChoiceLabel(entry: {
  code: string;
  name: string;
  aliases?: readonly string[];
}): string {
  const code = entry.code.trim();
  const name = entry.name.trim();
  const short = violationShortName(entry);
  if (short && short !== name) {
    return `${code ? `${code} · ` : ''}${short} — ${name}`;
  }
  return code ? `${code} · ${name}` : name;
}
