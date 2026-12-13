/**
 * Shared event-clock helpers.
 *
 * A media timestamp is the timestamp read from the event photo. The review
 * event time lives on the calibrated/video clock. A positive calibration moves
 * the photo timestamp later on that clock, matching the matcher contract.
 */

export type TimeValue = string | Date;

export type ReviewTimingStatus =
  | 'valid'
  | 'invalid-event-time'
  | 'invalid-video-start'
  | 'invalid-video-duration'
  | 'outside-video';

export interface ReviewTiming {
  /** Canonical final event time on the shared clock, or null when invalid. */
  eventTime: string | null;
  /** Signed event position relative to the matched video's start. */
  eventOffsetSeconds: number | null;
  /** Whether the final event position is inside the matched video interval. */
  isInsideVideo: boolean;
  /** Export is safe only for a valid event time inside the matched video. */
  canExport: boolean;
  /** Position used to preview the event, clamped to the available video range. */
  playerEventSeconds: number | null;
  status: ReviewTimingStatus;
}

function timeMilliseconds(value: TimeValue | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const milliseconds =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function isoFromMilliseconds(milliseconds: number): string | null {
  if (!Number.isFinite(milliseconds)) return null;
  try {
    return new Date(milliseconds).toISOString();
  } catch {
    // Date accepts finite numbers outside its representable ISO range but
    // toISOString() throws for them. Treat those values as invalid input.
    return null;
  }
}

/** Return a canonical ISO timestamp, preserving invalid input as null. */
export function canonicalTime(value: TimeValue | null | undefined): string | null {
  const milliseconds = timeMilliseconds(value);
  return milliseconds === null ? null : isoFromMilliseconds(milliseconds);
}

/**
 * Apply the configured device-clock calibration to a raw photo timestamp.
 * Positive seconds move the event later; negative seconds move it earlier.
 */
export function applyTimeCalibration(
  photoTime: TimeValue | null | undefined,
  offsetSeconds: number,
): string | null {
  const milliseconds = timeMilliseconds(photoTime);
  if (milliseconds === null || !Number.isFinite(offsetSeconds)) return null;
  const calibrated = milliseconds + offsetSeconds * 1000;
  return isoFromMilliseconds(calibrated);
}

/** Compute a final event's signed position on a video clock. */
export function eventOffsetFromTime(
  eventTime: TimeValue | null | undefined,
  videoStartTime: TimeValue | null | undefined,
): number | null {
  const eventMilliseconds = timeMilliseconds(eventTime);
  const startMilliseconds = timeMilliseconds(videoStartTime);
  if (eventMilliseconds === null || startMilliseconds === null) return null;
  const offset = (eventMilliseconds - startMilliseconds) / 1000;
  return Number.isFinite(offset) ? offset : null;
}

export interface ResolveReviewTimingInput {
  eventTime: TimeValue | null | undefined;
  videoStartTime: TimeValue | null | undefined;
  videoDurationSeconds: number;
}

/**
 * Resolve the one timing record used by the player and export request.
 *
 * Out-of-range events retain their signed offset for diagnosis, while
 * `canExport` stays false so a nearby match cannot silently produce a frame at
 * the wrong boundary.
 */
export function resolveReviewTiming(
  input: ResolveReviewTimingInput,
): ReviewTiming {
  const eventTime = canonicalTime(input.eventTime);
  if (!eventTime) {
    return {
      eventTime: null,
      eventOffsetSeconds: null,
      isInsideVideo: false,
      canExport: false,
      playerEventSeconds: null,
      status: 'invalid-event-time',
    };
  }

  const videoStartTime = canonicalTime(input.videoStartTime);
  if (!videoStartTime) {
    return {
      eventTime,
      eventOffsetSeconds: null,
      isInsideVideo: false,
      canExport: false,
      playerEventSeconds: null,
      status: 'invalid-video-start',
    };
  }

  const duration = input.videoDurationSeconds;
  if (!Number.isFinite(duration) || duration <= 0) {
    return {
      eventTime,
      eventOffsetSeconds: null,
      isInsideVideo: false,
      canExport: false,
      playerEventSeconds: null,
      status: 'invalid-video-duration',
    };
  }

  const eventOffsetSeconds = eventOffsetFromTime(eventTime, videoStartTime);
  if (eventOffsetSeconds === null) {
    return {
      eventTime,
      eventOffsetSeconds: null,
      isInsideVideo: false,
      canExport: false,
      playerEventSeconds: null,
      status: 'invalid-event-time',
    };
  }

  // A timestamp exactly at duration is the ended boundary and does not have a
  // decodable frame to seek/export. Keep the interval half-open here.
  const isInsideVideo = eventOffsetSeconds >= 0 && eventOffsetSeconds < duration;
  const playerMaximum = Math.max(0, duration - 0.05);
  return {
    eventTime,
    eventOffsetSeconds,
    isInsideVideo,
    canExport: isInsideVideo,
    playerEventSeconds: Math.min(playerMaximum, Math.max(0, eventOffsetSeconds)),
    status: isInsideVideo ? 'valid' : 'outside-video',
  };
}

export interface AnalysisTimeSuggestion {
  value: string;
  source: string;
}

/**
 * Normalize an OCR/media time suggestion onto the shared review clock.
 *
 * The timestamp read from a photo overlay is still on the device/photo clock,
 * so it receives the calibration. A media-timestamp suggestion already came
 * from the calibrated request input and must not receive the offset twice.
 */
export function normalizeAnalysisTimeSuggestion(
  suggestion: AnalysisTimeSuggestion,
  offsetSeconds: number,
): string | null {
  if (suggestion.source === 'overlay-ocr') {
    return applyTimeCalibration(suggestion.value, offsetSeconds);
  }
  return canonicalTime(suggestion.value);
}
