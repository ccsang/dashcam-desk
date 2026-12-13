import type {
  EventMatch,
  GeoPoint,
  MatchReason,
  PhotoMediaFile,
  VideoMediaFile,
} from '../media/types.ts';

export const DEFAULT_MATCH_WINDOW_MS = 90_000;

export interface MatchOptions {
  /** Positive values move the event later on the video clock. */
  readonly timeOffsetMs?: number;
  /** Candidate video-start window on either side of the adjusted event. */
  readonly windowMs?: number;
}

interface Candidate extends EventMatch {
  readonly sourceIndex: number;
}

function finiteDateMs(date: Date | null): number | null {
  if (!date) return null;
  const value = date.getTime();
  return Number.isFinite(value) ? value : null;
}

function validGps(point: GeoPoint | null): point is GeoPoint {
  return (
    point !== null &&
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude) &&
    point.latitude >= -90 &&
    point.latitude <= 90 &&
    point.longitude >= -180 &&
    point.longitude <= 180
  );
}

/** Haversine distance over WGS84's mean Earth radius. */
export function gpsDistanceMeters(from: GeoPoint, to: GeoPoint): number {
  const radians = Math.PI / 180;
  const latitudeDelta = (to.latitude - from.latitude) * radians;
  const longitudeDelta = (to.longitude - from.longitude) * radians;
  const fromLatitude = from.latitude * radians;
  const toLatitude = to.latitude * radians;
  const sinLatitude = Math.sin(latitudeDelta / 2);
  const sinLongitude = Math.sin(longitudeDelta / 2);
  const haversine =
    sinLatitude * sinLatitude +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * sinLongitude * sinLongitude;
  const clamped = Math.max(0, Math.min(1, haversine));
  const centralAngle =
    2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));
  return 6_371_008.8 * centralAngle;
}

function normalizedOption(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(0, value);
}

function formatSeconds(milliseconds: number): string {
  return (milliseconds / 1000).toFixed(milliseconds % 1000 === 0 ? 0 : 1);
}

function makeReasons(
  isInsideVideo: boolean,
  eventOffsetMs: number,
  intervalDistanceMs: number,
  gpsDistance: number | null,
  timeOffsetMs: number,
  windowMs: number,
): readonly MatchReason[] {
  const reasons: MatchReason[] = [];
  if (isInsideVideo) {
    reasons.push({
      code: 'event-inside-video',
      message: `事件时间落在视频区间内，位于视频开始后 ${formatSeconds(eventOffsetMs)} 秒`,
    });
  } else {
    reasons.push({
      code: 'video-near-event',
      message: `事件距视频区间 ${formatSeconds(intervalDistanceMs)} 秒，处于 ±${formatSeconds(windowMs)} 秒候选窗口内`,
    });
  }
  if (timeOffsetMs !== 0) {
    reasons.push({
      code: 'time-offset-applied',
      message: `已对事件时间应用 ${timeOffsetMs > 0 ? '+' : ''}${formatSeconds(timeOffsetMs)} 秒偏移`,
    });
  }
  if (gpsDistance !== null) {
    reasons.push({
      code: 'gps-distance',
      message: `照片与视频 GPS 相距 ${gpsDistance < 1000 ? `${Math.round(gpsDistance)} 米` : `${(gpsDistance / 1000).toFixed(1)} 公里`}`,
    });
  }
  return reasons;
}

function compareCandidates(left: Candidate, right: Candidate): number {
  if (left.isInsideVideo !== right.isInsideVideo)
    return left.isInsideVideo ? -1 : 1;
  if (left.timeDistanceMs !== right.timeDistanceMs) {
    return left.timeDistanceMs - right.timeDistanceMs;
  }

  const leftGps = left.gpsDistanceMeters ?? Number.POSITIVE_INFINITY;
  const rightGps = right.gpsDistanceMeters ?? Number.POSITIVE_INFINITY;
  if (leftGps !== rightGps) return leftGps - rightGps;
  if (left.sourceIndex !== right.sourceIndex)
    return left.sourceIndex - right.sourceIndex;
  return left.video.path < right.video.path
    ? -1
    : left.video.path > right.video.path
      ? 1
      : 0;
}

/**
 * Select the best video without modifying the event, video list, or media files.
 * Ranking is lexicographic: containing interval, start-time distance, GPS distance.
 */
export function matchEventPhotoToVideos(
  event: PhotoMediaFile,
  videos: readonly VideoMediaFile[],
  options: MatchOptions = {},
): EventMatch | null {
  const eventTimeMs = finiteDateMs(event.capturedAt);
  if (eventTimeMs === null) return null;

  const timeOffsetMs =
    options.timeOffsetMs === undefined || !Number.isFinite(options.timeOffsetMs)
      ? 0
      : options.timeOffsetMs;
  const windowMs = normalizedOption(options.windowMs, DEFAULT_MATCH_WINDOW_MS);
  const adjustedEventMs = eventTimeMs + timeOffsetMs;
  if (!Number.isFinite(adjustedEventMs)) return null;

  const candidates: Candidate[] = [];
  videos.forEach((video, sourceIndex) => {
    const videoStartMs = finiteDateMs(video.capturedAt);
    if (videoStartMs === null) return;

    const rawDurationMs = video.durationMs ?? 0;
    const durationMs = Number.isFinite(rawDurationMs)
      ? Math.max(0, rawDurationMs)
      : 0;
    const videoEndMs = videoStartMs + durationMs;
    if (!Number.isFinite(videoEndMs)) return;

    const isInsideVideo =
      adjustedEventMs >= videoStartMs && adjustedEventMs <= videoEndMs;
    const eventOffsetMs = adjustedEventMs - videoStartMs;
    const timeDistanceMs = Math.abs(eventOffsetMs);
    if (!isInsideVideo && timeDistanceMs > windowMs) return;

    const intervalDistanceMs = isInsideVideo
      ? 0
      : adjustedEventMs < videoStartMs
        ? videoStartMs - adjustedEventMs
        : adjustedEventMs - videoEndMs;
    const gpsDistance =
      validGps(event.gps) && validGps(video.gps)
        ? gpsDistanceMeters(event.gps, video.gps)
        : null;

    candidates.push({
      event,
      video,
      adjustedEventAt: new Date(adjustedEventMs),
      videoStartAt: new Date(videoStartMs),
      videoEndAt: new Date(videoEndMs),
      eventOffsetMs,
      timeDistanceMs,
      intervalDistanceMs,
      gpsDistanceMeters: gpsDistance,
      isInsideVideo,
      reasons: makeReasons(
        isInsideVideo,
        eventOffsetMs,
        intervalDistanceMs,
        gpsDistance,
        timeOffsetMs,
        windowMs,
      ),
      sourceIndex,
    });
  });

  candidates.sort(compareCandidates);
  const best = candidates[0];
  if (!best) return null;

  // Do not leak the internal stable-sort key into the public contract.
  const { sourceIndex: _, ...match } = best;
  return match;
}

export function matchEventPhotosToVideos(
  events: readonly PhotoMediaFile[],
  videos: readonly VideoMediaFile[],
  options: MatchOptions = {},
): readonly EventMatch[] {
  const matches: EventMatch[] = [];
  for (const event of events) {
    const match = matchEventPhotoToVideos(event, videos, options);
    if (match) matches.push(match);
  }
  return matches;
}
