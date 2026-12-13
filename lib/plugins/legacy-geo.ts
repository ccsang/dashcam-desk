import { amapGeoProvider } from '../../plugins/builtin/geo-amap/index.ts';
import { appleGeoProvider } from '../../plugins/builtin/geo-apple/index.ts';
import type { GeoPoint } from '../media/types.ts';
import { wgs84ToGcj02 } from '../recognition/coordinates.ts';
import { hasLocation, unavailableLocation } from './geo-result.ts';

export { amapLocationFromRegeocode, parseLocationSearch, amapPluginId, amapSecretSlot } from '../../plugins/builtin/geo-amap/index.ts';
export function parseLocationQuery(query: unknown): string {
  if (typeof query !== 'string' || query.trim().length < 2 || query.length > 160) throw Error('请输入 2–160 个字的路口或详细地址。');
  return query.trim();
}
export async function searchEventLocation(query: unknown, request: typeof fetch = fetch, key = process.env.AMAP_WEB_SERVICE_KEY) {
  const keyword = parseLocationQuery(query);
  if (!key) throw Error('未配置地图搜索，请在下方填写坐标。');
  try {return await amapGeoProvider(key, {}, request).placeSearch!({query: keyword});}
  catch {throw Error('地图搜索暂不可用，请稍后重试或填写坐标。');}
}
export async function reverseGeocode(gps: GeoPoint | undefined, amapKey = process.env.AMAP_WEB_SERVICE_KEY) {
  if (!gps) return unavailableLocation(['没有GPS坐标，无法反查道路或附近参考点。']);
  if (amapKey) {
    try {
      const result = await amapGeoProvider(amapKey).reverseGeocode!({point: wgs84ToGcj02(gps.latitude, gps.longitude)});
      if (hasLocation(result)) return result;
    } catch { /* Try the system geocoder. */ }
  }
  const result = await appleGeoProvider.reverseGeocode!({point: gps});
  return {...result, uncertainty: [amapKey ? '高德未返回可用的地址结果。' : '未配置高德地图。', ...(result.uncertainty ?? [])]};
}
