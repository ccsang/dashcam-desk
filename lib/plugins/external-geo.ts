import type { EventAnalysisResult } from '../recognition/event-analyzer.ts';
import { administrativeText, formatLocationReferences, locationCoordinate, locationDirection, locationDistance,
  locationIdentifier, type LocationReference, type LocationSearchChoice } from '../recognition/location-fields.ts';
import type { DesktopPluginManifest } from './contracts.ts';
import { unavailableLocation } from './geo-result.ts';

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function externalPlaceSearch(input: unknown, manifest: DesktopPluginManifest): LocationSearchChoice[] {
  if (!Array.isArray(input)) throw new Error('地点搜索结果格式无效。');
  const system = manifest.coordinateSystem === 'BD-09' ? 'BD-09' : manifest.coordinateSystem === 'WGS-84' ? 'WGS-84' : 'GCJ-02';
  return input.slice(0, 10).flatMap(value => {
    const row = asRecord(value);
    const name = administrativeText(row.name);
    const {latitude, longitude} = asRecord(row.location);
    if (!name || typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return [];
    return [{id: administrativeText(row.id) || `${latitude},${longitude}:${name}`, name, address: administrativeText(row.address),
      location: {latitude, longitude, coordinateSystem: system}}];
  });
}
function parseReferences(input: unknown, type: 'road' | 'intersection' | 'poi'): LocationReference[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 10).flatMap(raw => {
    const row = asRecord(raw);
    const name = administrativeText(row.name);
    if (!name) return [];
    const distanceMeters = locationDistance(row.distanceMeters);
    const direction = locationDirection(row.direction);
    const location = locationCoordinate(row.location);
    const id = locationIdentifier(row.id);
    return [{
      type,
      name,
      ...(distanceMeters === undefined ? {} : {distanceMeters}),
      ...(direction ? {direction} : {}),
      ...(location ? {location} : {}),
      ...(id ? {id} : {}),
    }];
  });
}
export function externalReverseGeocode(input: unknown, manifest: DesktopPluginManifest): EventAnalysisResult['location'] {
  const value = asRecord(input);
  if (value.provider === 'unavailable') return unavailableLocation(['插件未返回可用地址。']);
  const {confidence} = value;
  const road = administrativeText(value.road);
  const roads = parseReferences(value.roads, 'road');
  const intersections = parseReferences(value.intersections, 'intersection');
  const pois = parseReferences(value.pois, 'poi');
  const nearestRoad = roads[0];
  const nearestIntersection = intersections.find(ref => ref.distanceMeters !== undefined);
  const nearestPoi = pois.find(ref => ref.distanceMeters !== undefined);
  const nearbyReferences = [nearestIntersection, nearestPoi].filter((ref): ref is LocationReference => Boolean(ref))
    .sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity));
  const locationChoices = [...roads, ...intersections, ...pois]
    .sort((a, b) => (a.distanceMeters ?? Infinity) - (b.distanceMeters ?? Infinity)).slice(0, 20);
  const locationReference = formatLocationReferences([nearestRoad, ...nearbyReferences].filter((ref): ref is LocationReference => Boolean(ref)));
  const nearbyIntersection = administrativeText(value.nearbyIntersection) || formatLocationReferences(nearbyReferences);
  return {provider: manifest.id, confidence: typeof confidence === 'number' && Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    province: administrativeText(value.province), city: administrativeText(value.city), district: administrativeText(value.district),
    road, route: administrativeText(value.route) || nearestRoad?.name || '', nearbyIntersection,
    formattedAddress: administrativeText(value.formattedAddress), roadAmbiguous: value.roadAmbiguous === true,
    roadDistanceUncertain: value.roadDistanceUncertain === true,
    ...(nearestRoad ? {roadReference: nearestRoad} : {}),
    ...(roads.length ? {roadAlternatives: roads.map(ref => ({road: ref.name, distanceMeters: ref.distanceMeters ?? 0, ...(ref.direction ? {direction: ref.direction} : {}), ...(ref.location ? {location: ref.location} : {}), ...(ref.id ? {id: ref.id} : {})}))} : {}),
    ...(intersections.length ? {intersectionCandidates: intersections} : {}),
    ...(pois.length ? {landmarkCandidates: pois} : {}),
    ...(nearestPoi ? {landmark: nearestPoi.name, ...(nearestPoi.distanceMeters !== undefined ? {landmarkDistanceMeters: nearestPoi.distanceMeters} : {})} : {}),
    ...(locationChoices.length ? {locationReferences: locationChoices, locationChoices} : {}),
    ...(locationReference ? {locationReference} : {}),
    uncertainty: Array.isArray(value.uncertainty) ? value.uncertainty.slice(0, 8).map(administrativeText).filter(Boolean) : []};
}
