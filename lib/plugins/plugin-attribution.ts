import type { CasePlugins, PluginRef } from './contracts.ts';

export function pluginAttribution(value: unknown): CasePlugins | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const input = value as Record<string, unknown>;
  const ref = (item: unknown): PluginRef | undefined => {
    if (!item || typeof item !== 'object') return;
    const {id, name, version, contentHash} = item as Partial<PluginRef>;
    if (typeof id === 'string' && id.length <= 100 && /^[a-z0-9.-]+$/u.test(id) &&
      typeof name === 'string' && name.length <= 80 && typeof version === 'string' && /^\d+\.\d+\.\d+$/u.test(version) &&
      typeof contentHash === 'string' && /^[0-9a-f]{64}$/u.test(contentHash)) return {id, name, version, contentHash};
  };
  const result: CasePlugins = {};
  for (const key of ['source', 'material', 'transport'] as const) {
    const item = ref(input[key]);
    if (item) result[key] = item;
  }
  for (const key of ['geo', 'plate', 'judgment'] as const) {
    const items = input[key];
    if (Array.isArray(items)) result[key] = items.slice(0, 32).map(ref).filter((item): item is PluginRef => Boolean(item));
  }
  return Object.values(result).some(item => !Array.isArray(item) || item.length) ? result : undefined;
}
