import { wgs84ToGcj02 } from '../recognition/coordinates.ts';
import type { GeoPoint } from '../media/types.ts';
import { videoTimeAt, type VideoTimeline } from '../media/video-timeline.ts';
import type { EvidenceSelection, EvidenceVideo } from './evidence.ts';

export interface GpsReview {
  latitude: string;
  longitude: string;
  sourceCoordinateSystem: 'WGS-84' | 'GCJ-02';
  source: string;
  confirmed: boolean;
  manualSelection?: boolean;
}
export interface GpsCandidate { gps: GeoPoint; source: string }
export interface EvidenceGpsSamples { daily: GeoPoint | null; embedded: GeoPoint | null; watermark?: GeoPoint | null }

export function evidenceGpsTime(video: VideoTimeline & { durationSeconds: number }, offsetSeconds: number) {
  if (!Number.isFinite(video.durationSeconds) || !Number.isFinite(offsetSeconds) ||
      offsetSeconds < 0 || offsetSeconds >= video.durationSeconds) return null;
  try { return videoTimeAt(video, offsetSeconds); }
  catch { return null; }
}

export function activeEvidenceGpsFrame(
  frames: readonly EvidenceSelection[], videos: readonly EvidenceVideo[], manuallySelected: boolean,
) {
  const frame = frames.find(item => item.role === 'during');
  if (!frame || (!manuallySelected && !frame.manualConfirmed)) return null;
  const video = videos.find(item => item.id === frame.videoId && item.fingerprint === frame.sourceFingerprint);
  const eventTime = video && evidenceGpsTime(video, frame.offsetSeconds);
  return eventTime ? { videoId: frame.videoId, sourceFingerprint: frame.sourceFingerprint,
    offsetSeconds: frame.offsetSeconds, eventTime } : null;
}

export function canResampleEvidenceGps(gps: GpsReview) {
  return !gps.confirmed && !gps.manualSelection && (gps.source === 'manual'
    ? !gps.latitude && !gps.longitude
    : ['exif', 'gps-dat', 'video-tag', 'video-track', 'source-gps', 'watermark', 'frame-gps-unavailable'].includes(gps.source));
}

export function reviewEvidenceGps(previous: GpsReview, samples: EvidenceGpsSamples | null): GpsReview {
  if (!canResampleEvidenceGps(previous)) return previous;
  if (samples?.embedded && (previous.source === 'video-track' || !samples.daily))
    return initialGpsReview(undefined, samples.embedded, 'video-track');
  if (samples?.daily) return initialGpsReview(undefined, samples.daily, 'gps-dat');
  if (samples?.watermark) return initialGpsReview(undefined, samples.watermark, 'watermark');
  return { latitude: '', longitude: '', sourceCoordinateSystem: 'WGS-84',
    source: 'frame-gps-unavailable', confirmed: false };
}

export function evidenceGpsCandidates(samples: EvidenceGpsSamples | null): GpsCandidate[] {
  return [
    ...(samples?.daily ? [{ gps: samples.daily, source: 'GPS 日轨迹插值' }] : []),
    ...(samples?.embedded ? [{ gps: samples.embedded, source: '视频 GPS 轨迹插值' }] : []),
    ...(samples?.watermark ? [{ gps: samples.watermark, source: '画面水印坐标' }] : []),
  ];
}

/** An unfinished saved draft must not hide valid GPS recovered from its own sources. */
export function initialGpsReview(saved: GpsReview | undefined, gps?: GeoPoint, source?: string): GpsReview {
  if (resolveReviewedGps(saved)) return saved!;
  if (gps && Number.isFinite(gps.latitude) && Math.abs(gps.latitude) <= 90 &&
      Number.isFinite(gps.longitude) && Math.abs(gps.longitude) <= 180) {
    return { latitude: String(gps.latitude), longitude: String(gps.longitude),
      sourceCoordinateSystem: 'WGS-84', source: source ?? 'source-gps', confirmed: false };
  }
  return saved ?? { latitude: '', longitude: '', sourceCoordinateSystem: 'WGS-84', source: 'manual', confirmed: false };
}

export function resolveReviewedGps(review: GpsReview | undefined): GeoPoint | null {
  if(typeof review?.latitude!=='string'||typeof review.longitude!=='string'||!review.latitude.trim()||!review.longitude.trim())return null;
  const latitude=Number(review.latitude),longitude=Number(review.longitude);
  if(!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180)return null;
  if(review.sourceCoordinateSystem==='WGS-84')return {latitude,longitude};
  if(review.sourceCoordinateSystem!=='GCJ-02')return null;
  let result={latitude,longitude};
  for(let i=0;i<8;i++) {
    const mapped=wgs84ToGcj02(result.latitude,result.longitude);
    result={latitude:result.latitude+latitude-mapped.latitude,longitude:result.longitude+longitude-mapped.longitude};
  }
  return result;
}
