import type { PlateRecognitionCoordinator } from '../lib/plugins/plate-coordinator.ts';
import type { AnchorMediaFile, EventAnchorCandidate, EventAnchorDetector, PluginRef, SourceDevice } from '../lib/plugins/contracts.ts';
import { isLockedVideoFile } from '../plugins/builtin/anchor-locked-video/index.ts';
import { legacySource } from '../lib/plugins/legacy.ts';
import { sourceFile } from '../lib/plugins/source-policy.ts';
import {videoClockRevision} from '../lib/media/manual-video-clock.ts';
import {readVideoClock,type ClockFrame} from '../lib/media/video-clock.ts';
import { open } from 'node:fs/promises';

import { parseExifDateTime } from '../lib/media/date.ts';
import { gpsAtTime, type GpsTrackPoint } from '../lib/media/gps-dat.ts';
import { readJpegExif } from '../lib/media/exif.ts';
import type { GeoPoint, PhotoMediaFile, TimestampSource, VideoMediaFile } from '../lib/media/types.ts';
import { probeVideo } from '../lib/media/ffprobe.ts';
import { DEFAULT_MATCH_WINDOW_MS, matchEventPhotoToVideos } from '../lib/matcher/event-matcher.ts';
import { applyTimeCalibration } from '../lib/review/timing.ts';
import {contextChain} from '../lib/recognition/context-chain.ts';
import type { ReviewRecord } from '../lib/review/document';
import type { GpsCandidate } from '../lib/review/gps';
import { exiftoolJson, gpsFromExiftool, readEmbeddedGpsTrack } from '../lib/media/exiftool.ts';
import { recorderGpsAtTime } from '../lib/media/event-gps.ts';
import type {
  MediaScanResult,
  ScannedMediaFile,
} from '../lib/scanner/media-scanner';
import type { MediaIndex } from '../lib/storage/media-index';
import type { VideoClockSegment } from '../lib/media/video-timeline';

const METADATA_CACHE_VERSION = 3;
const MAX_JPEG_METADATA_BYTES = 4 * 1024 * 1024;
const METADATA_CONCURRENCY = 4;
const MAX_API_WARNINGS = 20;

interface CachedMediaMetadata {
  version: typeof METADATA_CACHE_VERSION;
  sourceCacheKey?: string;
  capturedAt: string | null;
  videoClockFrames?:ClockFrame[];
  timestampSource: TimestampSource;
  gps: GeoPoint | null;
  durationMs: number | null;
  warnings: string[];
}

export interface ScanEventPhoto {
  id: string;
  name: string;
  relativePath: string;
  streamUrl: string;
}

export interface ScanEventVideo extends ScanEventPhoto {
  clockSegments?: VideoClockSegment[];
  fingerprint: string;
  durationSeconds: number;
  startTime: string;
  timestampSource?:TimestampSource;
}

export interface ScanEventMatch {
  video: ScanEventVideo;
  eventOffsetSeconds: number;
  deltaSeconds: number;
  score: number;
  reasons: string[];
}

export interface ScanEvent {
  anchorKind?: 'photo' | 'video';
  anchorReason?: string;
  sourceNotice?: string;
  ignored?: boolean;
  id: string;
  sourceKey?: string;
  review?: ReviewRecord;
  relatedVideos?: ScanEventVideo[];
  /** Original timestamp read from the event photo, before calibration. */
  originalPhotoTime: string | null;
  /** Device-clock calibration applied to photoTime, in seconds. */
  timeOffsetSeconds: number;
  /** Final event time on the calibrated/video clock. */
  eventTime: string;
  eventTimeSource: TimestampSource;
  gps?: GeoPoint;
  gpsSource?: 'exif' | 'gps-dat' | 'video-tag' | 'video-track';
  gpsCandidates?: GpsCandidate[];
  photo: ScanEventPhoto;
  match?: ScanEventMatch;
}

export interface ScanApiResponse {
  sourcePlugin?: PluginRef;
  anchorPlugin?: PluginRef;
  anchorStats?: { photos: number; lockedVideos: number; totalVideos: number };
  root: string;
  stats: {
    photos: number;
    videos: number;
    matched: number;
    unmatched: number;
    newOrChanged: number;
  };
  events: ScanEvent[];
  clockVideos:Array<{id:string;name:string;sourceFingerprint:string;clockRevision:string;streamUrl:string;startTime:string|null;timestampSource:string}>;
  warnings: string[];
}

export interface BuildScanResponseOptions {
  device?: SourceDevice;
  anchorDetector?: EventAnchorDetector;
  anchorPluginRef?: PluginRef;
  selectedMediaIds?: readonly string[];
  sourceCacheKey?: string;
  plateCoordinator?: PlateRecognitionCoordinator;
  timeZone?: string;
  timeOffsetSeconds?: number;
  matchWindowSeconds?: number;
}

function validDate(value: string | null): Date | null {
  if(value===null)return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function validGps(value: unknown): value is GeoPoint {
  if (!value || typeof value !== 'object') return false;
  const point = value as Partial<GeoPoint>;
  return (
    typeof point.latitude === 'number' &&
    Number.isFinite(point.latitude) &&
    point.latitude >= -90 &&
    point.latitude <= 90 &&
    typeof point.longitude === 'number' &&
    Number.isFinite(point.longitude) &&
    point.longitude >= -180 &&
    point.longitude <= 180 &&
    (point.altitudeMeters === undefined ||
      (typeof point.altitudeMeters === 'number' &&
        Number.isFinite(point.altitudeMeters)))
  );
}

function cachedMetadata(value: unknown): CachedMediaMetadata | null {
  if (!value || typeof value !== 'object') return null;
  const metadata = value as Partial<CachedMediaMetadata>;
  const timestampSources: readonly TimestampSource[] = [
    'exif',
    'filename',
    'ffprobe',
    'overlay-ocr',
    'manual',
    'filesystem',
    'unknown',
  ];
  if (
    metadata.version !== METADATA_CACHE_VERSION ||
    (metadata.capturedAt !== null && (typeof metadata.capturedAt !== 'string' || !validDate(metadata.capturedAt))) ||
    !metadata.timestampSource ||
    !timestampSources.includes(metadata.timestampSource) ||
    (metadata.gps !== null && !validGps(metadata.gps)) ||
    (metadata.durationMs !== null &&
      (typeof metadata.durationMs !== 'number' ||
        !Number.isFinite(metadata.durationMs) ||
        metadata.durationMs < 0)) ||
    !Array.isArray(metadata.warnings) ||
    !metadata.warnings.every((warning) => typeof warning === 'string')
  ) {
    return null;
  }
  return metadata as CachedMediaMetadata;
}

async function readPrefix(
  file: ScannedMediaFile,
  maximumBytes: number,
): Promise<Uint8Array> {
  const length = Math.min(file.size, maximumBytes);
  const buffer = Buffer.alloc(length);
  const handle = await open(file.path, 'r');
  try {
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function filesystemTime(file: ScannedMediaFile): Date {
  const date = new Date(file.mtimeMs);
  return Number.isFinite(date.getTime()) ? date : new Date(0);
}

async function extractMetadata(
  file: ScannedMediaFile,
  timeZone: string | undefined,
  device: SourceDevice,
  plateCoordinator?: PlateRecognitionCoordinator,
): Promise<CachedMediaMetadata> {
  const fileNameTime = await Promise.resolve().then(() => device.filenameTime(sourceFile(file), timeZone)).catch(() => null);
  const warnings: string[] = [];

  if (file.kind === 'photo') {
    let exifTime: Date | null = null;
    let gps: GeoPoint | null = null;
    if (file.extension === 'jpg' || file.extension === 'jpeg') {
      try {
        const metadata = readJpegExif(
          await readPrefix(file, MAX_JPEG_METADATA_BYTES),
          {
            timeZone,
            maxScanBytes: MAX_JPEG_METADATA_BYTES,
          },
        );
        exifTime = metadata.capturedAt;
        gps = metadata.gps;
        warnings.push(...metadata.warnings);
      } catch (error) {
        warnings.push(
          `JPEG metadata read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (file.extension === 'png') {
      try {
        const metadata = await exiftoolJson(file.path,['DateTimeOriginal','CreateDate','GPSLatitude','GPSLongitude']);
        gps = gpsFromExiftool(metadata);
        const raw = metadata.DateTimeOriginal ?? metadata.CreateDate;
        if (typeof raw === 'string') exifTime = parseExifDateTime(raw, { timeZone });
      } catch (error) { warnings.push(error instanceof Error ? error.message : 'PNG metadata unavailable'); }
    }
    const capturedAt = exifTime ?? fileNameTime ?? filesystemTime(file);
    return {
      version: METADATA_CACHE_VERSION,
      capturedAt: capturedAt.toISOString(),
      timestampSource: exifTime
        ? 'exif'
        : fileNameTime
          ? 'filename'
          : 'filesystem',
      gps,
      durationMs: null,
      warnings,
    };
  }

  const probed = await probeVideo(file.path);
  warnings.push(...probed.warnings);
  let gps: GeoPoint | null = null;
  try { gps = gpsFromExiftool(await exiftoolJson(file.path,['GPSLatitude','GPSLongitude','GPSAltitude'])); }
  catch (error) { warnings.push(error instanceof Error ? error.message : 'Video GPS unavailable'); }
  const clockConflict=Boolean(probed.createdAt&&fileNameTime&&Math.abs(probed.createdAt.getTime()-fileNameTime.getTime())>2000);
  const requiresClockCheck=device.clock.needsCheck(file.name,clockConflict);
  const clock=requiresClockCheck?await readVideoClock(file.path,(probed.durationMs??0)/1000,timeZone,device.clock.watermarkCrop,plateCoordinator):null;
  if(clock?.warning)warnings.push(clock.warning);
  if(clockConflict)warnings.push('视频创建时间与文件名不一致，创建时间可能是编辑或转存时间。');
  if(clock?.start)warnings.push('录像起点来自多帧水印推算，水印仅到整秒，请复核关键事件时刻。');
  if(requiresClockCheck&&!clock?.start)warnings.push('片段起点待确认，暂不参与自动时间匹配。');
  const capturedAt = requiresClockCheck ? clock?.start??null : probed.createdAt ?? fileNameTime ?? filesystemTime(file);
  return {
    version: METADATA_CACHE_VERSION,
    capturedAt: capturedAt?.toISOString()??null,
    videoClockFrames:clock?.frames,
    timestampSource: requiresClockCheck ? clock?.start ? 'overlay-ocr' : 'unknown' : probed.createdAt
      ? 'ffprobe'
      : fileNameTime
        ? 'filename'
        : 'filesystem',
    gps,
    durationMs: probed.durationMs,
    warnings,
  };
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(values[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, () =>
      worker(),
    ),
  );
  return results;
}

interface HydratedMedia {
  file: ScannedMediaFile;
  metadata: CachedMediaMetadata;
}

async function hydrateMedia(
  index: MediaIndex,
  files: readonly ScannedMediaFile[],
  timeZone: string | undefined,
  device: SourceDevice,
  options: BuildScanResponseOptions,
): Promise<HydratedMedia[]> {
  return mapWithConcurrency(files, METADATA_CONCURRENCY, async (file) => {
    const cached = cachedMetadata(file.metadata);
    // Stable size + mtime rows reuse their derived metadata. New/changed rows
    // have their cache invalidated by the SQLite upsert and are parsed exactly once.
    if (file.change === 'unchanged' && cached && (cached.timestampSource === 'manual' || !options.sourceCacheKey ||
      !cached.sourceCacheKey || cached.sourceCacheKey === options.sourceCacheKey))
      return { file, metadata: cached };

    const metadata = await extractMetadata(file, timeZone, device, options.plateCoordinator);
    if (options.sourceCacheKey) metadata.sourceCacheKey = options.sourceCacheKey;
    index.setMediaMetadata(file.id, metadata, { cachePhoto: false });
    if (file.kind === 'photo') {
      await index.cacheHistoryPhotoAsync(file.id);
    }
    return { file, metadata };
  });
}

function mediaBase(item: HydratedMedia) {
  return {
    id: item.file.id,
    kind: item.file.kind,
    path: item.file.path,
    name: item.file.name,
    relativePath: item.file.relativePath,
    size: item.file.size,
    mtimeMs: item.file.mtimeMs,
    capturedAt: validDate(item.metadata.capturedAt),
    timestampSource: item.metadata.timestampSource,
    gps: item.metadata.gps,
  };
}

function photoMedia(item: HydratedMedia): PhotoMediaFile {
  return { ...mediaBase(item), kind: 'photo', durationMs: null };
}

function videoMedia(item: HydratedMedia): VideoMediaFile {
  return {
    ...mediaBase(item),
    kind: 'video',
    durationMs: item.metadata.durationMs,
  };
}

function streamUrl(id: string): string {
  return `/api/local/media/${encodeURIComponent(id)}`;
}

function frameThumbStreamUrl(id: string, fingerprint: string, offsetSeconds: number): string {
  return `/api/local/frame/${encodeURIComponent(id)}?source=${encodeURIComponent(fingerprint)}&offset=${encodeURIComponent(String(offsetSeconds))}`;
}

function clampVideoOffset(offsetSeconds: number | undefined, durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  const fallback = Math.min(15, Number((durationSeconds / 2).toFixed(2)));
  const raw = typeof offsetSeconds === 'number' && Number.isFinite(offsetSeconds) ? offsetSeconds : fallback;
  return Math.max(0, Math.min(raw, Math.max(0, Number((durationSeconds - 0.1).toFixed(3)))));
}

function matchScore(
  isInsideVideo: boolean,
  intervalDistanceMs: number,
  windowMs: number,
): number {
  if (isInsideVideo) return 1;
  if (windowMs <= 0) return 0;
  return (
    Math.round(Math.max(0, 1 - intervalDistanceMs / windowMs) * 1000) / 1000
  );
}

function compactWarnings(warnings: readonly string[]): string[] {
  const unique = [...new Set(warnings)];
  if (unique.length <= MAX_API_WARNINGS) return unique;
  return [
    ...unique.slice(0, MAX_API_WARNINGS),
    `${unique.length - MAX_API_WARNINGS} additional warnings were suppressed.`,
  ];
}

function roundSeconds(milliseconds: number): number {
  return Math.round((milliseconds / 1000) * 1000) / 1000;
}

/** Convert storage/scanner records into the intentionally path-free client API. */
export async function buildScanApiResponse(
  index: MediaIndex,
  scan: MediaScanResult,
  options: BuildScanResponseOptions = {},
): Promise<ScanApiResponse> {
  const hydrated = await hydrateMedia(index, scan.files, options.timeZone, options.device ?? legacySource, options);
  const rawPhotos = hydrated
    .filter((item) => item.file.kind === 'photo')
    .map(photoMedia);
  const videos = hydrated
    .filter((item) => item.file.kind === 'video')
    .map(videoMedia);
  const lockedVideosCount = videos.filter((video) => isLockedVideoFile(video.relativePath, video.name)).length;
  const windowMs = Math.max(
    0,
    (options.matchWindowSeconds ?? DEFAULT_MATCH_WINDOW_MS / 1000) * 1000,
  );
  const timeOffsetMs = (options.timeOffsetSeconds ?? 0) * 1000;
  const warnings = [...scan.warnings];
  const timeZone = options.timeZone ?? 'Asia/Shanghai';
  const gpsTracks = new Map<string, Promise<GpsTrackPoint[]>>();
  for (const item of hydrated) {
    for (const warning of item.metadata.warnings) {
      warnings.push(`${item.file.relativePath}: ${warning}`);
    }
  }

  const anchorInputs: AnchorMediaFile[] = hydrated.map((item) => ({
    id: item.file.id,
    name: item.file.name,
    relativePath: item.file.relativePath,
    extension: item.file.extension,
    kind: item.file.kind,
    size: item.file.size,
    mtimeMs: item.file.mtimeMs,
    ...(item.metadata.durationMs !== null ? { durationSeconds: item.metadata.durationMs / 1000 } : {}),
    capturedAt: item.metadata.capturedAt,
  }));
  const anchorCandidates: EventAnchorCandidate[] = options.anchorDetector
    ? await options.anchorDetector.detectAnchors({
        files: anchorInputs,
        ...(options.selectedMediaIds ? { selectedIds: options.selectedMediaIds } : {}),
      })
    : rawPhotos
        .filter((photo) => !options.selectedMediaIds || options.selectedMediaIds.includes(photo.id))
        .map((photo) => ({
          kind: 'photo' as const,
          mediaId: photo.id,
          reason: 'photo-trigger',
          label: '语音/手动拍照',
        }));

  const photoCandidateIds = new Set(anchorCandidates.filter((c) => c.kind === 'photo').map((c) => c.mediaId));
  const selectedPhotoMedias = rawPhotos.filter((photo) => photoCandidateIds.has(photo.id));
  const photos = await Promise.all(
    selectedPhotoMedias.map(async (photo): Promise<{media:PhotoMediaFile;gpsSource?:'exif'|'gps-dat';candidates?:GpsCandidate[]}> => {
      if (!photo.capturedAt) return { media: photo };

      const gps = await recorderGpsAtTime(photo.path, scan.root,
        new Date(applyTimeCalibration(photo.capturedAt, timeOffsetMs/1000)!), { timeZone, tracks: gpsTracks, device: options.device });
      return {
        candidates: [...(photo.gps ? [{gps:photo.gps,source:"照片 EXIF"}] : []), ...(gps ? [{gps,source:"GPS 日轨迹插值"}] : [])],
        media: photo.gps ? photo : gps ? { ...photo, gps } : photo,
        ...(photo.gps ? {gpsSource:"exif" as const} : gps ? { gpsSource: 'gps-dat' as const } : {}),
      };
    }),
  );

  const embeddedTracks = new Map<string,Promise<GpsTrackPoint[]>>();
  const indexedVideos = videos.map(video => index.getMediaById(video.id)).filter(file => file !== null);
  const photoEvents: ScanEvent[] = await Promise.all(photos.map(async ({ media: photo, gpsSource, candidates }) => {
    const photoTime = photo.capturedAt?.toISOString() ?? null;
    const calibratedEventTime = applyTimeCalibration(
      photo.capturedAt,
      timeOffsetMs / 1000,
    );
    const match = matchEventPhotoToVideos(photo, videos, {
      timeOffsetMs,
      windowMs,
    });
    const event: ScanEvent = {
      anchorKind: 'photo',
      anchorReason: 'photo-trigger',
      id: photo.id,
      ignored: index.isEventIgnored(photo.id),
      originalPhotoTime: photoTime,
      timeOffsetSeconds: roundSeconds(timeOffsetMs),
      eventTime: calibratedEventTime ?? (photo.capturedAt ?? new Date(0)).toISOString(),
      eventTimeSource: photo.timestampSource,
      ...(photo.gps ? { gps: photo.gps } : {}),
      ...(gpsSource ? { gpsSource } : {}),
      photo: {
        id: photo.id,
        name: photo.name,
        relativePath: photo.relativePath,
        streamUrl: streamUrl(photo.id),
      },
    };
    if (match) {
      let track = embeddedTracks.get(match.video.id);
      if(!track) {track=readEmbeddedGpsTrack(match.video.path);embeddedTracks.set(match.video.id,track);}
      const trackGps = gpsAtTime(await track, new Date(event.eventTime));
      event.gpsCandidates = [...(candidates ?? []), ...(trackGps ? [{gps:trackGps,source:'视频 GPS 轨迹插值'}] : []), ...(match.video.gps ? [{gps:match.video.gps,source:'视频 GPS 标签（静态位置，需核对）'}] : [])];
      if (!event.gps && trackGps) {event.gps=trackGps;event.gpsSource='video-track';}
      if (!event.gps && match.video.gps) { event.gps=match.video.gps; event.gpsSource='video-tag'; }
      event.sourceKey = index.reviewSourceKey(photo.id, match.video.id, timeOffsetMs / 1000);
      event.review = index.getReview(photo.id) ?? undefined;
      const source=index.getMediaById(match.video.id)!;
      const chain=await contextChain(source,{startTime:match.videoStartAt.toISOString(),durationSeconds:match.video.durationMs!/1000},event.eventTime,indexedVideos,async file=>{
        const parsed=videos.find(video=>video.id===file.id);
        if(!parsed?.capturedAt||!parsed.durationMs)throw new Error('视频时间不可用。');
        return {startTime:parsed.capturedAt.toISOString(),durationSeconds:parsed.durationMs/1000};
      },file=>index.fingerprint(file),options.device);
      event.relatedVideos=chain.sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime)).map(item=>{
        const video=videos.find(video=>video.id===item.id)!;
        return {id:item.id,fingerprint:item.fingerprint,startTime:item.startTime,timestampSource:video.timestampSource,durationSeconds:item.durationSeconds,name:video.name,relativePath:video.relativePath,streamUrl:streamUrl(video.id)};
      });
      event.match = {
        video: {
          fingerprint: index.fingerprint(match.video),
          id: match.video.id,
          name: match.video.name,
          relativePath: match.video.relativePath,
          streamUrl: streamUrl(match.video.id),
          durationSeconds: roundSeconds(match.video.durationMs ?? 0),
          startTime: match.videoStartAt.toISOString(),
          timestampSource:match.video.timestampSource,
        },
        eventOffsetSeconds: roundSeconds(match.eventOffsetMs),
        deltaSeconds: roundSeconds(match.intervalDistanceMs),
        score: matchScore(
          match.isInsideVideo,
          match.intervalDistanceMs,
          windowMs,
        ),
        reasons: match.reasons.map((reason) => reason.message),
      };
    }
    return event;
  }));

  const videoCandidateList = anchorCandidates.filter((c) => c.kind === 'video');
  const videoEvents = (await Promise.all(videoCandidateList.map(async (candidate): Promise<ScanEvent | null> => {
    const video = videos.find((item) => item.id === candidate.mediaId);
    const source = video ? index.getMediaById(video.id) : null;
    if (!video || !source) return null;
    if (!video.capturedAt || !video.durationMs || video.durationMs <= 0) {
      warnings.push(`${video.name}：未能确认录像起始时间或时长，请校准时间起点后重试。`);
      return null;
    }
    const durationSeconds = roundSeconds(video.durationMs);
    const offsetSeconds = clampVideoOffset(candidate.eventOffsetSeconds, durationSeconds);
    const eventAt = new Date(video.capturedAt.getTime() + offsetSeconds * 1000);
    const eventTimeIso = eventAt.toISOString();
    const fingerprint = index.fingerprint(source);
    let track = embeddedTracks.get(video.id);
    if (!track) {
      track = readEmbeddedGpsTrack(video.path);
      embeddedTracks.set(video.id, track);
    }
    const [dailyGps, embeddedTrack] = await Promise.all([
      recorderGpsAtTime(video.path, scan.root, eventAt, { timeZone, tracks: gpsTracks, device: options.device }).catch(() => null),
      track,
    ]);
    const trackGps = gpsAtTime(embeddedTrack, eventAt);
    const candidates: GpsCandidate[] = [
      ...(dailyGps ? [{ gps: dailyGps, source: 'GPS 日轨迹插值' }] : []),
      ...(trackGps ? [{ gps: trackGps, source: '视频 GPS 轨迹插值' }] : []),
      ...(video.gps ? [{ gps: video.gps, source: '视频 GPS 标签（静态位置，需核对）' }] : []),
    ];
    const gps = dailyGps ?? trackGps ?? video.gps ?? undefined;
    const gpsSource: ScanEvent['gpsSource'] = dailyGps ? 'gps-dat' : trackGps ? 'video-track' : video.gps ? 'video-tag' : undefined;
    const chain = await contextChain(source, { startTime: video.capturedAt.toISOString(), durationSeconds }, eventTimeIso, indexedVideos, async (file) => {
      const parsed = videos.find((item) => item.id === file.id);
      if (!parsed?.capturedAt || !parsed.durationMs) throw new Error('视频时间不可用。');
      return { startTime: parsed.capturedAt.toISOString(), durationSeconds: parsed.durationMs / 1000 };
    }, file => index.fingerprint(file), options.device);
    const relatedVideos: ScanEventVideo[] = chain.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)).map((item) => {
      const relVideo = videos.find((v) => v.id === item.id)!;
      return {
        id: item.id,
        fingerprint: item.fingerprint,
        startTime: item.startTime,
        timestampSource: relVideo.timestampSource,
        durationSeconds: item.durationSeconds,
        name: relVideo.name,
        relativePath: relVideo.relativePath,
        streamUrl: streamUrl(relVideo.id),
      };
    });
    const scanVideo: ScanEventVideo = {
      fingerprint,
      id: video.id,
      name: video.name,
      relativePath: video.relativePath,
      streamUrl: streamUrl(video.id),
      durationSeconds,
      startTime: video.capturedAt.toISOString(),
      timestampSource: video.timestampSource,
    };
    index.syncCaseHistory(video.id, false, {
      anchorKind: 'video',
      anchorOffsetSeconds: offsetSeconds,
      anchorReason: candidate.reason,
    });
    const sourceKey = index.reviewSourceKey(video.id, video.id, timeOffsetMs / 1000);
    return {
      anchorKind: 'video',
      anchorReason: candidate.reason,
      id: video.id,
      ignored: index.isEventIgnored(video.id),
      sourceKey,
      review: index.getReview(video.id) ?? undefined,
      relatedVideos,
      originalPhotoTime: null,
      timeOffsetSeconds: roundSeconds(timeOffsetMs),
      eventTime: eventTimeIso,
      eventTimeSource: video.timestampSource,
      ...(gps ? { gps, gpsSource } : {}),
      gpsCandidates: candidates,
      photo: {
        id: video.id,
        name: video.name,
        relativePath: video.relativePath,
        streamUrl: frameThumbStreamUrl(video.id, fingerprint, offsetSeconds),
      },
      match: {
        video: scanVideo,
        eventOffsetSeconds: offsetSeconds,
        deltaSeconds: 0,
        score: 1,
        reasons: [candidate.label ?? '视频锚点'],
      },
    };
  }))).filter((item): item is ScanEvent => item !== null);

  const events = [...photoEvents, ...videoEvents];
  events.sort((left, right) => left.eventTime.localeCompare(right.eventTime));

  const matched = events.filter(event=>event.match&&event.match.eventOffsetSeconds>=0&&event.match.eventOffsetSeconds<event.match.video.durationSeconds).length;
  for(const event of events)if(event.anchorKind !== 'video' && event.match&&(event.match.eventOffsetSeconds<0||event.match.eventOffsetSeconds>=event.match.video.durationSeconds))warnings.push(`${event.photo.name}：仅找到附近候选，事件不在该视频内，请检查缺失片段或校准时间。`);
  return {
    ...(options.anchorPluginRef ? { anchorPlugin: options.anchorPluginRef } : {}),
    anchorStats: {
      photos: scan.counts.photos,
      lockedVideos: lockedVideosCount,
      totalVideos: scan.counts.videos,
    },
    root: scan.root,
    stats: {
      photos: scan.counts.photos,
      videos: scan.counts.videos,
      matched,
      unmatched: events.length - matched,
      newOrChanged: scan.counts.inserted + scan.counts.updated,
    },
    events,
    clockVideos:hydrated.filter(item=>item.file.kind==='video').map(({file,metadata})=>({id:file.id,name:file.name,sourceFingerprint:index.fingerprint(file),clockRevision:videoClockRevision(metadata),streamUrl:streamUrl(file.id),startTime:metadata.capturedAt,timestampSource:metadata.timestampSource})),
    warnings: compactWarnings(warnings),
  };
}
