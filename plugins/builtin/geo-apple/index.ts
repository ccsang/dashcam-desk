import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { emptyConfig, type GeoProvider, type PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { administrativeText, formatLocationReferences, type LocationReference } from '../../../lib/recognition/location-fields.ts';
import { isDesktopTest } from '../../../lib/runtime/desktop-test.ts';
import { unavailableLocation } from '../../../lib/plugins/geo-result.ts';

const run = promisify(execFile);
const script = () => resolve('scripts/reverse-geocode-json.swift');
export const appleGeoProvider: GeoProvider = {
  async reverseGeocode({point}) {
    if (isDesktopTest()) return unavailableLocation(['隔离测试中系统地址服务不可用。']);
    try {
      const {stdout} = await run('/usr/bin/swift', [script(), String(point.latitude), String(point.longitude)], {windowsHide: true, timeout: 25_000, maxBuffer: 16_384});
      const value = JSON.parse(stdout) as Record<string, unknown>;
      if (value.error) return unavailableLocation(['Apple 系统地址服务未返回地址。']);
      const road = administrativeText(value.road);
      const district = administrativeText(value.district);
      const name = administrativeText(value.name);
      const references: LocationReference[] = [
        ...(road ? [{type: 'road' as const, name: road}] : []),
        ...(name && name !== road ? [{type: 'address' as const, name}] : []),
      ];
      const province = administrativeText(value.administrativeArea);
      const city = administrativeText(value.city);
      if (!province && !city && !district && !road && !name) return unavailableLocation(['Apple 系统地址服务未返回地址。']);
      return {province, city, road, district, route: road, streetNumber: administrativeText(value.streetNumber),
        ...(road ? {roadReference: {type: 'road', name: road}} : {}), locationReferences: references, locationChoices: references,
        nearbyIntersection: formatLocationReferences(references.filter(reference => reference.type === 'address')),
        locationReference: formatLocationReferences(references), confidence: road ? 0.58 : district ? 0.4 : 0,
        uncertainty: ['Apple 系统地址服务提供参考地址，具体路段需人工核对。'], provider: 'apple-geocoder'};
    } catch {return unavailableLocation(['无法连接 Apple 系统地址服务。']);}
  },
};
export const appleGeoPlugin: PluginDefinition = {
  manifest: {id: 'builtin.geo.apple', name: 'Apple 系统地址服务', version: '1.0.0', hostApi: '^1.0', runtime: 'trusted-local', platforms: ['darwin'],
    provides: ['geo.provider@1'], defaultPriority: 2, capabilities: ['reverse-geocode'], coordinateSystem: 'WGS-84',
    needsNetwork: true, configSchema: emptyConfig},
  fixed: true,
  apply: () => ({extensions: {'geo.provider@1': appleGeoProvider}}),
  async healthCheck() {
    const available = process.platform === 'darwin' && await Promise.all([access(script()), access('/usr/bin/swift')]).then(() => true, () => false);
    return {ok: available, status: available ? 'ready' : 'unavailable', message: available ? '系统地址服务已就绪，地址查询需要联网。' : '系统地址服务运行环境不可用。'};
  },
};
