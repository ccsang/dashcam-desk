import type { GeoPoint } from '../media/types.ts';
import type { EventAnalysisResult } from '../recognition/event-analyzer.ts';
import type { LocationSearchChoice } from '../recognition/location-fields.ts';
import { bd09ToGcj02, gcj02ToBd09, wgs84ToGcj02 } from '../recognition/coordinates.ts';
import type { CoordinateSystem, GeoProvider, PluginListItem, PluginRef, ProviderTrace } from './contracts.ts';
import { hasLocation, unavailableLocation } from './geo-result.ts';
import { parseLocationQuery } from './legacy-geo.ts';
import type { PluginSnapshot } from './reconciler.ts';

const emptyReason = '未返回可用位置。';
function pointIn(point: GeoPoint, system: CoordinateSystem): GeoPoint {
  if (system === 'WGS-84') return {latitude: point.latitude, longitude: point.longitude};
  const gcj = wgs84ToGcj02(point.latitude, point.longitude);
  return system === 'GCJ-02' ? gcj : gcj02ToBd09(gcj.latitude, gcj.longitude);
}

export class GeoRouter {
  private readonly snapshot: PluginSnapshot;
  private readonly listings: readonly PluginListItem[];
  constructor(snapshot: PluginSnapshot, listings: readonly PluginListItem[]) {
    this.snapshot = snapshot;
    this.listings = listings;
  }
  private async route<T>(capability: 'reverse-geocode' | 'place-search', call: (provider: GeoProvider, system: CoordinateSystem) => Promise<T | undefined>, usable: (value: T) => boolean) {
    const entries = this.snapshot.providers('geo.provider@1').filter(plugin => plugin.manifest.capabilities?.includes(capability));
    const trace: ProviderTrace[] = [];
    const uncertainty: string[] = [];
    const attempts: PluginRef[] = [];
    for (const listing of this.listings) {
      if (!listing.manifest.capabilities?.includes(capability)) continue;
      const active = entries.find(entry => entry.ref.id === listing.id);
      if (!active) {
        const status = this.snapshot.rows.get(listing.id);
        const reason = status?.reason ?? '当前未启用。';
        trace.push({pluginId: listing.id, outcome: 'skipped', reason});
        uncertainty.push(`${listing.name}：${reason}`);
        continue;
      }
      const system = active.manifest.coordinateSystem!;
      attempts.push(active.ref);
      try {
        const result = await call(active.capability, system);
        if (result !== undefined && usable(result)) {
          trace.push({pluginId: active.ref.id, outcome: 'hit'});
          return {result, trace, uncertainty, attempts, provider: active.ref};
        }
        const location = result as EventAnalysisResult['location'] | undefined;
        const reason = capability === 'reverse-geocode' && location?.provider === 'unavailable' ? location.uncertainty?.[0] ?? emptyReason : emptyReason;
        trace.push({pluginId: active.ref.id, outcome: 'empty', reason});
        uncertainty.push(`${active.ref.name}：${reason}`);
      } catch {
        const reason = '服务连接失败或响应不可用。';
        trace.push({pluginId: active.ref.id, outcome: 'error', reason});
        uncertainty.push(`${active.ref.name}：${reason}`);
      }
    }
    return {trace, uncertainty, attempts, result: undefined, provider: undefined};
  }
  async reverseGeocode(point?: GeoPoint) {
    if (!point) return {location: unavailableLocation(['没有 GPS 坐标，无法反查位置。']), attempts: []};
    const {trace, uncertainty, attempts, result, provider} = await this.route('reverse-geocode',
      (geo, system) => geo.reverseGeocode?.({point: pointIn(point, system)}) ?? Promise.resolve(undefined), hasLocation);
    return {location: result ? {...result, providerTrace: trace, providerName: provider?.name, uncertainty: [...uncertainty, ...(result.uncertainty ?? [])]} :
      unavailableLocation(uncertainty.length ? uncertainty : ['当前没有可用的地址服务。'], trace), attempts};
  }
  async placeSearch(query: unknown) {
    const keyword = parseLocationQuery(query);
    const {trace, uncertainty, attempts, result, provider} = await this.route('place-search', (geo, system) =>
      geo.placeSearch?.({query: keyword}).then(choices => choices.map(choice => {
        if (system !== 'BD-09') return choice;
        const location = bd09ToGcj02(choice.location.latitude, choice.location.longitude);
        return {...choice, location: {...location, coordinateSystem: 'GCJ-02' as const}};
      })) ?? Promise.resolve(undefined), (choices: LocationSearchChoice[]) => choices.length > 0);
    return {choices: result ?? [], provider, providerTrace: trace, uncertainty,
      ...(!provider && !trace.length ? {uncertainty: ['当前没有启用地点搜索插件。']} : {}), attempts};
  }
}
