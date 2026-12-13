export type MediaKind = 'photo' | 'video';

export type TimestampSource =
  | 'exif'
  | 'filename'
  | 'ffprobe'
  | 'overlay-ocr'
  | 'manual'
  | 'filesystem'
  | 'unknown';

/** A WGS84 coordinate. */
export interface GeoPoint {
  readonly latitude: number;
  readonly longitude: number;
  readonly altitudeMeters?: number;
}

/**
 * Canonical, local-only representation of an indexed media file.
 *
 * Dates and metadata are deliberately nullable: damaged or metadata-free media
 * should remain indexable. The generic kind keeps photos and videos distinct at
 * call sites without duplicating the shared fields.
 */
export interface MediaFile<K extends MediaKind = MediaKind> {
  readonly id: string;
  readonly kind: K;
  readonly path: string;
  readonly name: string;
  readonly relativePath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly capturedAt: Date | null;
  readonly timestampSource: TimestampSource;
  readonly gps: GeoPoint | null;
  readonly durationMs: K extends 'video' ? number | null : null;
}

export type PhotoMediaFile = MediaFile<'photo'>;
export type VideoMediaFile = MediaFile<'video'>;

export type MatchReasonCode =
  | 'event-inside-video'
  | 'video-near-event'
  | 'time-offset-applied'
  | 'gps-distance';

export interface MatchReason {
  readonly code: MatchReasonCode;
  readonly message: string;
}

/** A fully explained match between one event photo and one dashcam video. */
export interface EventMatch {
  readonly event: PhotoMediaFile;
  readonly video: VideoMediaFile;
  /** Event time after applying MatchOptions.timeOffsetMs. */
  readonly adjustedEventAt: Date;
  readonly videoStartAt: Date;
  readonly videoEndAt: Date;
  /** Signed position of the adjusted event relative to the video start. */
  readonly eventOffsetMs: number;
  /** Absolute distance from the adjusted event to the video start. */
  readonly timeDistanceMs: number;
  /** Zero inside the video; otherwise distance to its nearest boundary. */
  readonly intervalDistanceMs: number;
  readonly gpsDistanceMeters: number | null;
  readonly isInsideVideo: boolean;
  readonly reasons: readonly MatchReason[];
}
