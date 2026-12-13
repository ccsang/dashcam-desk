const PI = Math.PI;
const AXIS = 6_378_245;
const ECCENTRICITY_SQUARED = 0.006693421622965943;

function outsideChina(latitude: number, longitude: number): boolean {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271;
}

function transformLatitude(x: number, y: number): number {
  let value = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  value += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  value += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  value += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return value;
}

function transformLongitude(x: number, y: number): number {
  let value = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  value += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  value += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  value += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return value;
}

/** Convert recorder WGS-84 GPS to the GCJ-02 coordinate expected by mainland Amap APIs. */
export function wgs84ToGcj02(latitude: number, longitude: number): { latitude: number; longitude: number } {
  if (outsideChina(latitude, longitude)) return { latitude, longitude };
  let deltaLatitude = transformLatitude(longitude - 105, latitude - 35);
  let deltaLongitude = transformLongitude(longitude - 105, latitude - 35);
  const radianLatitude = latitude / 180 * PI;
  let magic = Math.sin(radianLatitude);
  magic = 1 - ECCENTRICITY_SQUARED * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  deltaLatitude = deltaLatitude * 180 / ((AXIS * (1 - ECCENTRICITY_SQUARED)) / (magic * sqrtMagic) * PI);
  deltaLongitude = deltaLongitude * 180 / (AXIS / sqrtMagic * Math.cos(radianLatitude) * PI);
  return { latitude: latitude + deltaLatitude, longitude: longitude + deltaLongitude };
}

const BD_FACTOR = Math.PI * 3000 / 180;
export function gcj02ToBd09(latitude: number, longitude: number) {
  const radius = Math.hypot(longitude, latitude) + 0.00002 * Math.sin(latitude * BD_FACTOR);
  const angle = Math.atan2(latitude, longitude) + 0.000003 * Math.cos(longitude * BD_FACTOR);
  return {latitude: radius * Math.sin(angle) + 0.006, longitude: radius * Math.cos(angle) + 0.0065};
}
export function bd09ToGcj02(latitude: number, longitude: number) {
  const x = longitude - 0.0065, y = latitude - 0.006;
  const radius = Math.hypot(x, y) - 0.00002 * Math.sin(y * BD_FACTOR);
  const angle = Math.atan2(y, x) - 0.000003 * Math.cos(x * BD_FACTOR);
  return {latitude: radius * Math.sin(angle), longitude: radius * Math.cos(angle)};
}
