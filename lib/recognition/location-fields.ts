/** Some map providers return [] for absent city fields; never expose objects as address text. */
export function administrativeText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : '';
}

export type LocationReferenceType = 'road' | 'intersection' | 'poi' | 'address';

/** Coordinates returned by AMap are GCJ-02; recorder coordinates remain WGS-84. */
export interface LocationCoordinate {
  latitude: number;
  longitude: number;
  coordinateSystem: 'GCJ-02' | 'WGS-84' | 'BD-09' | 'unknown';
}

/** Search results are choices for a human, never automatic vehicle GPS. */
export interface LocationSearchChoice {
  id: string;
  name: string;
  address: string;
  location: LocationCoordinate;
}

/** A provider-backed place that can be shown as a location reference. */
export interface LocationReference {
  type: LocationReferenceType;
  name: string;
  distanceMeters?: number;
  /** Provider-reported relation to the requested coordinate, not vehicle heading. */
  direction?: string;
  location?: LocationCoordinate;
  id?: string;
  category?: string;
  firstRoad?: string;
  secondRoad?: string;
  address?: string;
}

/** Parse a provider distance without turning missing/invalid values into zero. */
export function locationDistance(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  const distance = Number(value);
  return Number.isFinite(distance) && distance >= 0 && distance <= 1_000_000 ? distance : undefined;
}

/** AMap's location field is `longitude,latitude`; reject malformed points. */
export function locationCoordinate(value: unknown, coordinateSystem: LocationCoordinate['coordinateSystem'] = 'GCJ-02'): LocationCoordinate | undefined {
  const values = typeof value === 'string'
    ? value.split(',').map(item => Number(item.trim()))
    : Array.isArray(value)
      ? value.slice(0, 2).map(item => Number(item))
      : [];
  if (values.length < 2 || !values.every(Number.isFinite)) return undefined;
  const [longitude, latitude] = values;
  if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return undefined;
  return { longitude, latitude, coordinateSystem };
}

/** Keep provider direction text as evidence; it must not be treated as travel direction. */
export function locationDirection(value: unknown): string | undefined {
  const direction = administrativeText(value);
  return direction || undefined;
}

export function locationIdentifier(value: unknown): string | undefined {
  const identifier = administrativeText(value);
  return identifier || undefined;
}

export function formatLocationDistance(distanceMeters: number | undefined): string {
  if (distanceMeters === undefined) return '';
  if (distanceMeters >= 1000) return `${(distanceMeters / 1000).toFixed(1)}公里`;
  return `${Math.round(distanceMeters)}米`;
}

/**
 * Format only facts supplied by the map provider. In particular, this never creates
 * kilometre markers, construction sections, or a road segment that the API did not return.
 */
export function formatLocationReference(reference: LocationReference): string {
  const label = reference.type === 'road' ? '道路' : reference.type === 'intersection' ? '路口' : reference.type === 'poi' ? '地标' : '地址';
  const details: string[] = [];
  if (reference.distanceMeters !== undefined) details.push(`约${formatLocationDistance(reference.distanceMeters)}`);
  if (reference.direction) details.push(`方位：${reference.direction}`);
  return `${label}：${reference.name}${details.length ? `（${details.join('，')}）` : ''}`;
}

/** Return a persistable, human-readable list of nearby references in provider order. */
export function formatLocationReferences(references: readonly LocationReference[]): string {
  return references.filter(reference => reference.name.trim()).map(formatLocationReference).join('；').slice(0, 200);
}

/**
 * Location fields used by reverse geocoding. Optional fields preserve compatibility with
 * saved analyses created before detailed references were added.
 */
export interface GeocodedLocationFields {
  formattedAddress?: string;
  township?: string;
  street?: string;
  streetNumber?: string;
  landmark?: string;
  landmarkDistanceMeters?: number;
  landmarkDirection?: string;
  landmarkLocation?: LocationCoordinate;
  landmarkCandidates?: LocationReference[];
  intersectionCandidates?: LocationReference[];
  /** Nearest route, retained even when road is withheld for distance/ambiguity review. */
  route?: string;
  roadReference?: LocationReference;
  /** All provider-backed road/intersection/POI choices, sorted by distance. */
  locationReferences?: LocationReference[];
  /** Alias kept for callers that present these records as selectable choices. */
  locationChoices?: LocationReference[];
  locationReference?: string;
  nearbyIntersectionDistanceMeters?: number;
  nearbyIntersectionDirection?: string;
  nearbyIntersectionLocation?: LocationCoordinate;
  /** Reasons a reviewer must not treat the reference as an exact road segment. */
  uncertainty?: string[];
}
