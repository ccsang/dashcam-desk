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
  aliases?: readonly string[];
  region?: 'gd' | 'gx' | 'custom';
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
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const entry of entries) {
    if (entry.code && !byCode.has(entry.code)) byCode.set(entry.code, entry.id);
    if (!byName.has(entry.name)) byName.set(entry.name, entry.id);
  }
  const counts = new Map<string, number>();
  for (const { name, code, count } of submitted) {
    const id = byCode.get(code) ?? byName.get(name);
    if (id) counts.set(id, (counts.get(id) ?? 0) + count);
  }
  return entries
    .map((entry) => ({ entry, count: counts.get(entry.id) ?? 0 }))
    .sort((a, b) => b.count - a.count);
}

export const violationCatalogKey = 'violationCatalog';

const MAX_VIOLATION_CATALOG_ENTRIES = 5000;
const BUILTIN_ID_PATTERN = /^(gd|gx|builtin)-/u;

export function isBuiltinViolationId(id: string): boolean {
  return BUILTIN_ID_PATTERN.test(id);
}

let cachedDefaults: readonly ViolationEntry[] | null = null;
function builtinViolationCatalog(): readonly ViolationEntry[] {
  if (!cachedDefaults) {
    cachedDefaults = violationOptions.map(({ id, code, name, aliases, region }) => ({
      id,
      code,
      name,
      reportType: resolvePlatformViolation(code, name) ?? null,
      aliases,
      region,
    }));
  }
  return cachedDefaults;
}

export function defaultViolationCatalog(): ViolationEntry[] {
  return builtinViolationCatalog().map((entry) => ({ ...entry }));
}

function normalizeViolationEntry(item: unknown): ViolationEntry {
  if (
    !item ||
    typeof item !== 'object' ||
    Array.isArray(item)
  ) {
    throw Error('请填写违章名称，并选择有效的举报类别或“提交时选择”。');
  }
  const raw = item as Record<string, unknown>;
  if (
    typeof raw.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,80}$/u.test(raw.id) ||
    typeof raw.code !== 'string' ||
    raw.code.length > 80 ||
    typeof raw.name !== 'string' ||
    raw.name.length > 250 ||
    !raw.name.trim() ||
    !(raw.reportType === null || isPlatformViolationType(raw.reportType))
  ) {
    throw Error('请填写违章名称，并选择有效的举报类别或“提交时选择”。');
  }
  return {
    id: raw.id,
    code: raw.code.trim().toUpperCase(),
    name: raw.name.trim(),
    reportType: raw.reportType,
    ...(Array.isArray(raw.aliases)
      ? { aliases: raw.aliases.filter((v): v is string => typeof v === 'string') }
      : {}),
    ...(raw.region === 'gd' || raw.region === 'gx' || raw.region === 'custom'
      ? { region: raw.region }
      : {}),
  };
}

/** Validate a full violation catalog list (supporting built-in multi-clause codes and strict uniqueness on custom entries). */
export function parseViolationCatalog(value: unknown): ViolationEntry[] {
  if (!Array.isArray(value) || value.length > MAX_VIOLATION_CATALOG_ENTRIES) {
    throw Error(`最多保存${MAX_VIOLATION_CATALOG_ENTRIES}种违章。`);
  }
  const ids = new Set<string>();
  const allCodes = new Set<string>();
  const allNames = new Set<string>();
  return value.map((item) => {
    const entry = normalizeViolationEntry(item);
    if (ids.has(entry.id)) {
      throw Error('该违章名称或代码已经存在，请编辑已有条目。');
    }
    if (!isBuiltinViolationId(entry.id)) {
      if ((entry.code && allCodes.has(entry.code)) || allNames.has(entry.name)) {
        throw Error('该违章名称或代码已经存在，请编辑已有条目。');
      }
    }
    ids.add(entry.id);
    allNames.add(entry.name);
    if (entry.code) allCodes.add(entry.code);
    return entry;
  });
}

function minimalEntry(entry: ViolationEntry): ViolationEntry {
  return {
    id: entry.id,
    code: entry.code,
    name: entry.name,
    reportType: entry.reportType,
  };
}

export function serializeViolationCatalog(entries: ViolationEntry[]): string {
  const validated = parseViolationCatalog(entries);
  const defaults = builtinViolationCatalog();
  const defaultsById = new Map(defaults.map((entry) => [entry.id, entry]));
  const presentIds = new Set(validated.map((entry) => entry.id));

  const overrides: ViolationEntry[] = [];
  const custom: ViolationEntry[] = [];
  for (const entry of validated) {
    const builtin = defaultsById.get(entry.id);
    if (!builtin) {
      if (isBuiltinViolationId(entry.id) && entry.id.startsWith('builtin-')) {
        custom.push(minimalEntry(entry));
      } else if (!isBuiltinViolationId(entry.id)) {
        custom.push(minimalEntry(entry));
      } else {
        custom.push(minimalEntry(entry));
      }
      continue;
    }
    if (
      builtin.code !== entry.code ||
      builtin.name !== entry.name ||
      builtin.reportType !== entry.reportType
    ) {
      overrides.push(minimalEntry(entry));
    }
  }
  const deletedIds = defaults
    .filter((entry) => !presentIds.has(entry.id))
    .map((entry) => entry.id);

  return JSON.stringify({
    schemaVersion: 2,
    overrides,
    custom,
    deletedIds,
  });
}

function migrateLegacyEntries(
  legacyEntries: ViolationEntry[],
  knownLegacyBuiltinIds?: Set<string>,
): {
  entries: ViolationEntry[];
  changed: boolean;
} {
  const defaults = defaultViolationCatalog();
  const defaultsById = new Map(defaults.map((entry) => [entry.id, entry]));
  const defaultsByCode = new Map<string, ViolationEntry>();
  for (const entry of defaults) {
    if (entry.code && !defaultsByCode.has(entry.code)) {
      defaultsByCode.set(entry.code, entry);
    }
  }

  // Direct list saved with current built-in IDs (e.g. gd-*).
  if (legacyEntries.some((entry) => entry.id.startsWith('gd-') || entry.id.startsWith('gx-'))) {
    const mergedById = new Map(defaults.map((entry) => [entry.id, entry]));
    const custom: ViolationEntry[] = [];
    for (const entry of legacyEntries) {
      if (defaultsById.has(entry.id)) {
        mergedById.set(entry.id, { ...defaultsById.get(entry.id)!, ...entry });
      } else if (!entry.id.startsWith('builtin-')) {
        custom.push(entry);
      }
    }
    if (knownLegacyBuiltinIds) {
      for (const id of knownLegacyBuiltinIds) {
        if (defaultsById.has(id) && !legacyEntries.some((entry) => entry.id === id)) {
          mergedById.delete(id);
        }
      }
    }
    return {
      entries: parseViolationCatalog([...mergedById.values(), ...custom]),
      changed: true,
    };
  }

  // Migrate old v1 (builtin-0..30 shortlist) onto the new full catalog while keeping user customizations & custom rows.
  const custom: ViolationEntry[] = [];
  const legacyOverridesByCode = new Map<string, ViolationEntry>();
  const legacyPresentCodes = new Set<string>();

  for (const entry of legacyEntries) {
    if (entry.code) legacyPresentCodes.add(entry.code);
    if (!entry.id.startsWith('builtin-')) {
      custom.push(entry);
      continue;
    }
    if (entry.code && defaultsByCode.has(entry.code)) {
      legacyOverridesByCode.set(entry.code, entry);
    }
  }

  const migrated = defaults.map((entry) => {
    const legacy = legacyOverridesByCode.get(entry.code);
    if (!legacy) return entry;
    const defaultResolved = resolvePlatformViolation(entry.code, entry.name) ?? null;
    // Preserve deliberate reportType overrides (e.g., setting a default mapped code to null or another category).
    const reportType =
      legacy.reportType !== defaultResolved ? legacy.reportType : entry.reportType;
    return {
      ...entry,
      reportType,
    };
  });

  // Preserve custom items whose code isn't in the new catalog, or keep distinct custom entries.
  const filteredCustom = custom.filter((entry) => {
    if (entry.code && defaultsByCode.has(entry.code)) {
      // Apply custom item's reportType override onto the matching built-in code.
      const idx = migrated.findIndex((item) => item.code === entry.code);
      if (idx >= 0) {
        migrated[idx] = { ...migrated[idx], name: entry.name, reportType: entry.reportType };
        return false;
      }
    }
    return true;
  });

  void legacyPresentCodes;
  return {
    entries: parseViolationCatalog([...migrated, ...filteredCustom]),
    changed: true,
  };
}

export function readViolationCatalog(store: {
  getPreference(key: string): string | null;
  setPreference?(key: string, value: string): void;
}): ViolationEntry[] {
  const saved = store.getPreference(violationCatalogKey);
  if (saved === null) return defaultViolationCatalog();
  const value = JSON.parse(saved) as unknown;
  if (!value || (typeof value !== 'object' && !Array.isArray(value))) {
    throw Error('违章设置格式无效。');
  }

  if (Array.isArray(value)) {
    const parsedLegacy = parseViolationCatalog(value);
    const { entries } = migrateLegacyEntries(parsedLegacy);
    store.setPreference?.(violationCatalogKey, serializeViolationCatalog(entries));
    return entries;
  }

  const document = value as {
    schemaVersion?: unknown;
    knownBuiltinIds?: unknown;
    entries?: unknown;
    overrides?: unknown;
    custom?: unknown;
    deletedIds?: unknown;
  };

  if (document.schemaVersion === 1) {
    if (
      !Array.isArray(document.knownBuiltinIds) ||
      document.knownBuiltinIds.length > MAX_VIOLATION_CATALOG_ENTRIES ||
      document.knownBuiltinIds.some((id) => typeof id !== 'string')
    ) {
      throw Error('违章设置版本无效。');
    }
    const parsedLegacy = parseViolationCatalog(document.entries);
    const { entries } = migrateLegacyEntries(
      parsedLegacy,
      new Set(document.knownBuiltinIds as string[]),
    );
    store.setPreference?.(violationCatalogKey, serializeViolationCatalog(entries));
    return entries;
  }

  if (document.schemaVersion !== 2) {
    throw Error('违章设置版本无效。');
  }

  const rawOverrides = Array.isArray(document.overrides) ? document.overrides : [];
  const rawCustom = Array.isArray(document.custom) ? document.custom : [];
  const rawDeletedIds = Array.isArray(document.deletedIds)
    ? document.deletedIds.filter((id): id is string => typeof id === 'string')
    : [];

  const deletedSet = new Set(rawDeletedIds);
  const overrideMap = new Map<string, ViolationEntry>();
  for (const item of rawOverrides) {
    const normalized = normalizeViolationEntry(item);
    overrideMap.set(normalized.id, normalized);
  }
  const customEntries = rawCustom.map(normalizeViolationEntry);

  const mergedBuiltins = defaultViolationCatalog()
    .filter((entry) => !deletedSet.has(entry.id))
    .map((entry) => {
      const override = overrideMap.get(entry.id);
      return override
        ? {
            ...entry,
            code: override.code,
            name: override.name,
            reportType: override.reportType,
          }
        : entry;
    });

  return parseViolationCatalog([...mergedBuiltins, ...customEntries]);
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
