import {
  DEFAULT_MEDIA_TIME_ZONE,
  parseFilenameTimestamp,
  type TimestampParseOptions,
} from './date.ts';
import type { GeoPoint } from './types.ts';

const GPS_LINE =
  /^(\d{14}),([+-]?\d+(?:\.\d+)?),([NS]),([+-]?\d+(?:\.\d+)?),([EW]),([^,]*),([^,\r\n]*)$/u;

export interface GpsTrackPoint {
  readonly capturedAt: Date;
  readonly gps: GeoPoint;
  /** Device-specific value preserved for later calibration (likely speed). */
  readonly rawMotionValue: number | null;
}

export interface GpsLookupOptions {
  /** Maximum gap between bracketing samples used for interpolation. */
  readonly maxInterpolationSpanMs?: number;
  /** Maximum distance to a single nearest sample when interpolation is impossible. */
  readonly maxNearestDistanceMs?: number;
}

function finiteNumber(value: string): number | null {
  if (value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function signedCoordinate(value: number, ref: string): number {
  const magnitude = Math.abs(value);
  return ref === 'S' || ref === 'W' ? -magnitude : magnitude;
}

/** Parse the recorders' daily GPS ASCII format without mutating the source. */
export function parseGpsDat(
  text: string,
  options: TimestampParseOptions = {},
): GpsTrackPoint[] {
  const points: GpsTrackPoint[] = [];

  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = GPS_LINE.exec(line);
    if (!match) continue;

    const capturedAt = parseFilenameTimestamp(match[1], {
      timeZone: options.timeZone ?? DEFAULT_MEDIA_TIME_ZONE,
    });
    const latitudeValue = finiteNumber(match[2]);
    const longitudeValue = finiteNumber(match[4]);
    const altitudeMeters = finiteNumber(match[7]);
    if (!capturedAt || latitudeValue === null || longitudeValue === null) continue;

    const latitude = signedCoordinate(latitudeValue, match[3]);
    const longitude = signedCoordinate(longitudeValue, match[5]);
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;

    points.push({
      capturedAt,
      gps: {
        latitude,
        longitude,
        ...(altitudeMeters === null ? {} : { altitudeMeters }),
      },
      rawMotionValue: finiteNumber(match[6]),
    });
  }

  points.sort((left, right) => left.capturedAt.getTime() - right.capturedAt.getTime());
  return points;
}

function interpolateNumber(from: number, to: number, ratio: number): number {
  return from + (to - from) * ratio;
}

function interpolatedPoint(
  before: GpsTrackPoint,
  after: GpsTrackPoint,
  targetMs: number,
): GeoPoint {
  const beforeMs = before.capturedAt.getTime();
  const ratio = (targetMs - beforeMs) / (after.capturedAt.getTime() - beforeMs);
  const beforeAltitude = before.gps.altitudeMeters;
  const afterAltitude = after.gps.altitudeMeters;

  return {
    latitude: interpolateNumber(before.gps.latitude, after.gps.latitude, ratio),
    longitude: interpolateNumber(before.gps.longitude, after.gps.longitude, ratio),
    ...(typeof beforeAltitude === 'number' && typeof afterAltitude === 'number'
      ? { altitudeMeters: interpolateNumber(beforeAltitude, afterAltitude, ratio) }
      : {}),
  };
}

/** Find an exact GPS sample, interpolate a short gap, or use a very near sample. */
export function gpsAtTime(
  points: readonly GpsTrackPoint[],
  at: Date,
  options: GpsLookupOptions = {},
): GeoPoint | null {
  const targetMs = at.getTime();
  if (!Number.isFinite(targetMs) || points.length === 0) return null;

  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle].capturedAt.getTime() < targetMs) low = middle + 1;
    else high = middle;
  }

  const after = points[low];
  const before = low > 0 ? points[low - 1] : undefined;
  if (after?.capturedAt.getTime() === targetMs) return after.gps;

  const maxInterpolationSpanMs = Math.max(
    0,
    options.maxInterpolationSpanMs ?? 30_000,
  );
  if (before && after) {
    const spanMs = after.capturedAt.getTime() - before.capturedAt.getTime();
    if (spanMs > 0 && spanMs <= maxInterpolationSpanMs) {
      return interpolatedPoint(before, after, targetMs);
    }
  }

  const maxNearestDistanceMs = Math.max(
    0,
    options.maxNearestDistanceMs ?? 3_000,
  );
  const nearest = [before, after]
    .filter((point): point is GpsTrackPoint => Boolean(point))
    .map((point) => ({ point, distance: Math.abs(point.capturedAt.getTime() - targetMs) }))
    .sort((left, right) => left.distance - right.distance)[0];
  return nearest && nearest.distance <= maxNearestDistanceMs ? nearest.point.gps : null;
}

