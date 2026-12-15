import type { EventAnalysisResult } from '../../../lib/recognition/event-analyzer.ts';
import type { GeoProvider, PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { mapRoadCandidates, type MapRoadCandidate } from '../../../lib/recognition/map-roads.ts';
import { normalizeAmapKey } from '../../../lib/recognition/amap-settings-store.ts';
import { isDesktopTest } from '../../../lib/runtime/desktop-test.ts';
import { administrativeText, formatLocationReferences, locationCoordinate, locationDirection, locationDistance,
  locationIdentifier, type LocationReference, type LocationSearchChoice } from '../../../lib/recognition/location-fields.ts';

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function responseList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown>[];
  const single = objectValue(value);
  return Object.keys(single).length ? [single] : [];
}

function roadReference(candidate: MapRoadCandidate): LocationReference {
  return {
    type: 'road',
    name: candidate.road,
    distanceMeters: candidate.distanceMeters,
    ...(candidate.direction ? {direction: candidate.direction} : {}),
    ...(candidate.location ? {location: candidate.location} : {}),
    ...(candidate.id ? {id: candidate.id} : {}),
  };
}

function intersectionReferences(value: unknown): LocationReference[] {
  return responseList(value).flatMap(item => {
    const firstRoad = administrativeText(item.first_name);
    const secondRoad = administrativeText(item.second_name);
    const name = [firstRoad, secondRoad].filter(Boolean).join('与');
    if (!name) return [];
    const distance = locationDistance(item.distance);
    const direction = locationDirection(item.direction);
    const location = locationCoordinate(item.location);
    return [{
      type: 'intersection' as const,
      name,
      ...(distance === undefined ? {} : {distanceMeters: distance}),
      ...(direction ? {direction} : {}),
      ...(location ? {location} : {}),
      ...(firstRoad ? {firstRoad} : {}),
      ...(secondRoad ? {secondRoad} : {}),
      ...(locationIdentifier(item.first_id) || locationIdentifier(item.second_id)
        ? {id: [locationIdentifier(item.first_id), locationIdentifier(item.second_id)].filter(Boolean).join('|')}
        : {}),
    }];
  }).sort((left, right) => (left.distanceMeters ?? Infinity) - (right.distanceMeters ?? Infinity));
}

function poiReferences(value: unknown): LocationReference[] {
  return responseList(value).flatMap(item => {
    const name = administrativeText(item.name);
    if (!name) return [];
    const distance = locationDistance(item.distance);
    const direction = locationDirection(item.direction);
    const location = locationCoordinate(item.location);
    const id = locationIdentifier(item.id);
    const category = administrativeText(item.type);
    const address = administrativeText(item.address);
    return [{
      type: 'poi' as const,
      name,
      ...(distance === undefined ? {} : {distanceMeters: distance}),
      ...(direction ? {direction} : {}),
      ...(location ? {location} : {}),
      ...(id ? {id} : {}),
      ...(category ? {category} : {}),
      ...(address ? {address} : {}),
    }];
  }).sort((left, right) => (left.distanceMeters ?? Infinity) - (right.distanceMeters ?? Infinity));
}

/**
 * Convert the documented AMap `regeocode` payload into reviewable location data.
 * This is deliberately pure so fixtures can verify that references retain the
 * provider's distance, direction, and coordinates without making a network call.
 */
export function amapLocationFromRegeocode(regeocode: unknown): EventAnalysisResult['location'] {
  const value = objectValue(regeocode);
  const addressComponent = objectValue(value.addressComponent);
  const roadSelection = mapRoadCandidates(value.roads);
  const roads = roadSelection.candidates.map(roadReference);
  const intersections = intersectionReferences(value.roadinters);
  const pois = poiReferences(value.pois);
  const nearestRoad = roads[0];
  // Only call a reference "nearest" when AMap supplied its measured distance.
  // A provider may still return a selectable named record without that field.
  const nearestIntersection = intersections.find(reference => reference.distanceMeters !== undefined);
  const nearestPoi = pois.find(reference => reference.distanceMeters !== undefined);
  const roadName = nearestRoad?.name ?? '';
  const selectedRoad = roadSelection.ambiguous || roadSelection.distant ? '' : roadName;
  const nearbyReferences = [nearestIntersection, nearestPoi]
    .filter((reference): reference is LocationReference => Boolean(reference))
    .sort((left, right) => (left.distanceMeters ?? Infinity) - (right.distanceMeters ?? Infinity));
  const locationChoices = [...roads, ...intersections, ...pois]
    .sort((left, right) => (left.distanceMeters ?? Infinity) - (right.distanceMeters ?? Infinity))
    .slice(0, 20);
  const uncertainty: string[] = [];
  if (!roads.length) uncertainty.push('高德未返回道路候选，无法确认道路或具体路段。');
  if (roadSelection.ambiguous) uncertainty.push('高德返回了距离接近的多条道路，未确认实际行驶道路。');
  if (roadSelection.distant && nearestRoad) uncertainty.push(`最近道路距GPS点约${Math.round(nearestRoad.distanceMeters ?? 0)}米，可能存在定位偏移或道路数据缺失，未确认实际行驶道路。`);
  if (nearestRoad && !nearestRoad.location) uncertainty.push('地图未提供最近道路参考点坐标，路段位置只能保留到道路名称。');
  if (intersections.length > 0 && !nearestIntersection && pois.length > 0 && !nearestPoi) uncertainty.push('附近路口和地标未返回可核实的距离，不能据此判断最近参考点。');
  else if (intersections.length > 0 && !nearestIntersection) uncertainty.push('附近路口未返回可核实的距离，不能据此判断最近路口。');
  else if (pois.length > 0 && !nearestPoi) uncertainty.push('附近地标未返回可核实的距离，不能据此判断最近地标。');
  if (roadName && !intersections.length && !pois.length) uncertainty.push('未返回可核实的附近路口或地标，无法确定长道路上的具体路段；没有公里标或施工分段数据。');
  if (roadName && /(?:高速|快速|环线)|^[SG]\d+/u.test(roadName)) uncertainty.push('地图仅返回路线和附近参考点，未提供公里标或施工分段；具体位置仍需结合原片或人工核对。');
  const nearbyIntersection = formatLocationReferences(nearbyReferences);
  const locationReference = formatLocationReferences([nearestRoad, ...nearbyReferences].filter((reference): reference is LocationReference => Boolean(reference)));
  return {
    formattedAddress: administrativeText(value.formatted_address),
    township: administrativeText(addressComponent.township),
    street: administrativeText(objectValue(addressComponent.streetNumber).street),
    streetNumber: administrativeText(objectValue(addressComponent.streetNumber).number),
    landmark: nearestPoi?.name,
    ...(nearestPoi?.distanceMeters === undefined ? {} : {landmarkDistanceMeters: nearestPoi.distanceMeters}),
    ...(nearestPoi?.direction ? {landmarkDirection: nearestPoi.direction} : {}),
    ...(nearestPoi?.location ? {landmarkLocation: nearestPoi.location} : {}),
    landmarkCandidates: pois.slice(0, 10),
    intersectionCandidates: intersections.slice(0, 10),
    route: roadName,
    ...(nearestRoad ? {roadReference: nearestRoad} : {}),
    locationReferences:locationChoices,
    locationChoices,
    ...(locationReference ? {locationReference} : {}),
    ...(nearestIntersection?.distanceMeters === undefined ? {} : {nearbyIntersectionDistanceMeters: nearestIntersection.distanceMeters}),
    ...(nearestIntersection?.direction ? {nearbyIntersectionDirection: nearestIntersection.direction} : {}),
    ...(nearestIntersection?.location ? {nearbyIntersectionLocation: nearestIntersection.location} : {}),
    uncertainty,
    province: administrativeText(addressComponent.province),
    city: administrativeText(addressComponent.city),
    road: selectedRoad,
    nearbyIntersection,
    district: administrativeText(addressComponent.district),
    roadAlternatives: roadSelection.candidates,
    roadAmbiguous: roadSelection.ambiguous,
    roadDistanceUncertain: roadSelection.distant,
    confidence: roadSelection.ambiguous || roadSelection.distant ? 0.4 : roadName ? 0.88 : 0.55,
    provider: 'amap-reverse-geocode',
  };
}

export function parseLocationSearch(value: unknown): LocationSearchChoice[] {
  if (!value || typeof value !== 'object' || !('pois' in value) || !Array.isArray(value.pois)) return [];
  return value.pois.slice(0, 10).flatMap(poi => {
    if (!poi || typeof poi !== 'object') return [];
    const { id, name, location, pname, cityname, adname, address } = poi;
    if (typeof location !== 'string' || !/^\s*[+-]?\d+(?:\.\d+)?\s*,\s*[+-]?\d+(?:\.\d+)?\s*$/.test(location)) return [];
    const [longitude, latitude] = location.split(',').map(Number);
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) return [];
    const title = administrativeText(name);
    if (!title) return [];
    return [{ id: administrativeText(id) || `${longitude},${latitude}:${title}`, name: title,
      address: [pname, cityname, adname, address].map(administrativeText).filter(Boolean).join('').slice(0, 300),
      location: { latitude, longitude, coordinateSystem: 'GCJ-02' as const } }];
  });
}

export const amapPluginId = 'builtin.geo.amap';
export const amapSecretSlot = 'amap_web_key';
const origin = 'https://restapi.amap.com';
const settings = {city: '', citylimit: false, radius: 500, roadlevel: 0};

class AmapError extends Error {}
export function amapGeoProvider(key: string | undefined, config: Partial<typeof settings> = {}, request: typeof fetch = fetch): GeoProvider {
  const {city, citylimit, radius, roadlevel} = {...settings, ...config};
  async function call(path: string, query: Record<string, string>) {
    if (!normalizeAmapKey(key)) throw new AmapError('未配置高德 Web 服务 Key。');
    if (isDesktopTest() && request === fetch) throw new AmapError('隔离测试中地图网络不可用。');
    const url = new URL(path, origin);
    url.search = new URLSearchParams({...query, key: key!}).toString();
    try {
      const response = await request(url, {redirect: 'error', signal: AbortSignal.timeout(10_000)});
      if (!response.ok) throw new AmapError(`高德地址服务 HTTP ${response.status}。`);
      const raw = objectValue(await response.json());
      if (raw.status !== '1') {
        const messages: Record<string, string> = {
          '10001': '高德拒绝了此 Key，请核对 Web 服务密钥。',
          '10003': '高德的每日调用额度已用完。',
          '10004': '高德请求已限流。',
          '10005': '高德 Key 的访问权限或白名单限制了此请求。',
          '10009': '高德拒绝了此 Key 对当前服务的访问。',
        };
        throw new AmapError(messages[typeof raw.infocode === 'string' ? raw.infocode : ''] ?? '高德未返回可用结果。');
      }
      return raw;
    } catch (error) {
      if (error instanceof AmapError) throw error;
      throw new AmapError('无法连接高德地址服务。');
    }
  }
  return {
    async reverseGeocode({point, radiusMeters}) {
      const payload = await call('/v3/geocode/regeo', {location: `${point.longitude.toFixed(6)},${point.latitude.toFixed(6)}`,
        extensions: 'all', radius: String(radiusMeters ?? radius), roadlevel: String(roadlevel)});
      return amapLocationFromRegeocode(payload.regeocode);
    },
    async placeSearch({query}) {
      const trimmedCity = typeof city === 'string' ? city.trim() : '';
      return parseLocationSearch(await call('/v3/place/text', {
        keywords: query,
        ...(trimmedCity ? {city: trimmedCity, citylimit: String(citylimit)} : {}),
        offset: '10', page: '1', extensions: 'base', output: 'JSON',
      }));
    },
  };
}
export function createAmapPlugin(request?: typeof fetch): PluginDefinition {
  return {
    manifest: {id: amapPluginId, name: '高德地图', version: '1.0.0', hostApi: '^1.0', runtime: 'builtin',
      provides: ['geo.provider@1'], defaultPriority: 1, capabilities: ['reverse-geocode', 'place-search'], coordinateSystem: 'GCJ-02',
      allowedOrigins: [origin], needsNetwork: true, secretSlots: [{key: amapSecretSlot, label: '高德 Web 服务 Key', required: true}],
      configSchema: {type: 'object', additionalProperties: false, properties: {
        city: {type: 'string', title: '搜索城市编码', default: settings.city, pattern: '^(?:|[0-9]{2,6})$'},
        citylimit: {type: 'boolean', title: '仅搜索该城市', default: settings.citylimit},
        radius: {type: 'integer', title: '反查半径（米）', default: settings.radius, minimum: 0, maximum: 3000},
        roadlevel: {type: 'integer', title: '道路级别', default: settings.roadlevel, enum: [0, 1]},
      }},
    },
    apply(context) {return {extensions: {'geo.provider@1': amapGeoProvider(context.secret(amapSecretSlot), context.config, request)}};},
    async healthCheck(context) {
      const key = context.secret(amapSecretSlot);
      if (!normalizeAmapKey(key)) return {ok: false, status: 'pending_secret', message: '请输入有效的高德 Web 服务 Key。'};
      try {
        await amapGeoProvider(key, context.config, request).placeSearch!({query: '图书馆'});
        return {ok: true, status: 'ready', message: '高德地图搜索可用。'};
      } catch (error) {
        return {ok: false, status: 'unavailable', message: error instanceof AmapError ? error.message : '高德地址服务不可用。'};
      }
    },
  };
}
