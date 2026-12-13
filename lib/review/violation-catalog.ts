import { violationOptions } from '../ui/violation-options.ts';
import {
  isPlatformViolationType,
  resolvePlatformViolation,
  type PlatformViolationType,
} from '../submission/catalog.ts';

export interface ViolationEntry {
  id: string;
  code: string;
  name: string;
  reportType: PlatformViolationType | null;
}

export interface SubmittedBehaviorCount {
  name: string;
  code: string;
  count: number;
}

export function rankViolationEntries(
  entries: ViolationEntry[],
  submitted: SubmittedBehaviorCount[],
) {
  const byCode = new Map(entries.filter(entry => entry.code).map(entry => [entry.code, entry.id]));
  const byName = new Map(entries.map(entry => [entry.name, entry.id]));
  const counts = new Map<string, number>();
  for (const {name, code, count} of submitted) {
    const id = byCode.get(code) ?? byName.get(name);
    if (id) counts.set(id, (counts.get(id) ?? 0) + count);
  }
  return entries
    .map(entry => ({entry, count:counts.get(entry.id) ?? 0}))
    .sort((a, b) => b.count - a.count);
}

export const violationCatalogKey = 'violationCatalog';
// The first released catalog used a bare array and knew builtins 0–22.
// Missing entries from that generation may have been deliberately removed.
const legacyBuiltinIds = Array.from({ length: 23 }, (_, i) => `builtin-${i}`);
export function defaultViolationCatalog(): ViolationEntry[] {
  return violationOptions.map(({ code, name }, i) => ({
    id: `builtin-${i}`,
    code,
    name,
    reportType: resolvePlatformViolation(code, name) ?? null,
  }));
}
/** Only platform values already verified in this app can be configured. */
export function parseViolationCatalog(value: unknown): ViolationEntry[] {
  if (!Array.isArray(value) || value.length > 200)
    throw Error('最多保存200种违章。');
  const ids = new Set<string>(),
    codes = new Set<string>(),
    names = new Set<string>();
  return value.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,80}$/u.test(item.id) ||
      typeof item.code !== 'string' ||
      item.code.length > 80 ||
      typeof item.name !== 'string' ||
      item.name.length > 200 ||
      !item.name.trim() ||
      !(item.reportType === null || isPlatformViolationType(item.reportType))
    )
      throw Error('请填写违章名称，并选择有效的举报类别或“提交时选择”。');
    const entry: ViolationEntry = {
      id: item.id,
      code: item.code.trim().toUpperCase(),
      name: item.name.trim(),
      reportType: item.reportType,
    };
    if (
      ids.has(entry.id) ||
      (entry.code && codes.has(entry.code)) ||
      names.has(entry.name)
    )
      throw Error('该违章名称或代码已经存在，请编辑已有条目。');
    ids.add(entry.id);
    names.add(entry.name);
    if (entry.code) codes.add(entry.code);
    return entry;
  });
}
export function serializeViolationCatalog(entries: ViolationEntry[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    knownBuiltinIds: defaultViolationCatalog().map((entry) => entry.id),
    entries: parseViolationCatalog(entries),
  });
}
export function readViolationCatalog(store: {
  getPreference(key: string): string | null;
  setPreference?(key: string, value: string): void;
}): ViolationEntry[] {
  const saved = store.getPreference(violationCatalogKey);
  // A damaged configuration must be surfaced, never silently replace user mappings.
  if (saved === null) return defaultViolationCatalog();
  const value = JSON.parse(saved) as unknown;
  const legacy = Array.isArray(value);
  if (!legacy && (!value || typeof value !== 'object'))
    throw Error('违章设置格式无效。');
  const document = value as {
    schemaVersion?: unknown;
    knownBuiltinIds?: unknown;
    entries?: unknown;
  };
  if (
    !legacy &&
    (document.schemaVersion !== 1 ||
      !Array.isArray(document.knownBuiltinIds) ||
      document.knownBuiltinIds.length > 200 ||
      document.knownBuiltinIds.some(
        (id) => typeof id !== 'string' || !/^builtin-\d+$/u.test(id),
      ))
  )
    throw Error('违章设置版本无效。');
  const entries = parseViolationCatalog(legacy ? value : document.entries);
  const known = new Set(
    legacy ? legacyBuiltinIds : (document.knownBuiltinIds as string[]),
  );
  const additions = defaultViolationCatalog().filter(
    (entry) =>
      !known.has(entry.id) &&
      !entries.some(
        (existing) =>
          existing.id === entry.id ||
          (entry.code && existing.code === entry.code) ||
          existing.name === entry.name,
      ),
  );
  const merged = parseViolationCatalog([...entries, ...additions]);
  if (legacy || defaultViolationCatalog().some((entry) => !known.has(entry.id)))
    store.setPreference?.(
      violationCatalogKey,
      serializeViolationCatalog(merged),
    );
  return merged;
}
export function configuredViolationType(
  code: string,
  name: string,
  entries: ViolationEntry[],
): {
  type?: PlatformViolationType;
  source: 'verified' | 'manual';
} {
  const normalized = code.trim().toUpperCase();
  const entry = entries.find((item) =>
    normalized
      ? item.code.toUpperCase() === normalized
      : item.name === name.trim(),
  );
  if (!entry)
    return { type: resolvePlatformViolation(code, name), source: 'verified' };
  const builtin = resolvePlatformViolation(code, name);
  return {
    type: entry.reportType ?? undefined,
    source:
      entry.reportType !== null && entry.reportType === builtin
        ? 'verified'
        : 'manual',
  };
}
export function violationLabel(
  entry: Pick<ViolationEntry, 'code' | 'name'>,
): string {
  return entry.code ? `${entry.code} · ${entry.name}` : entry.name;
}
