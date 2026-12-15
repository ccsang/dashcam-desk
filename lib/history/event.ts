import type { SourceDevice } from '../plugins/contracts.ts';
import { verifyVideo } from '../export/frame-preview.ts';
import { contextChain } from '../recognition/context-chain.ts';
import { resolveReviewedGps } from '../review/gps.ts';
import { recorderGpsAtTime } from '../media/event-gps.ts';
import { gpsAtTime } from '../media/gps-dat.ts';
import { exiftoolJson, gpsFromExiftool, readEmbeddedGpsTrack } from '../media/exiftool.ts';
import { lstat, realpath } from 'node:fs/promises';
import type { ScanEvent } from '../../vite/scan-events.ts';
import type { ScanApiResponse } from '../../vite/scan-events.ts';
import type { MediaIndex } from '../storage/media-index.ts';
import type { HistoryStorageRow } from './types.ts';
import { retainedReviewSource } from '../media/retained-source.ts';
import { videoTimeAt } from '../media/video-timeline.ts';
import { formatSummaryTime } from '../export/case-summary.ts';

function streamUrl(id: string): string {
  return `/api/local/media/${encodeURIComponent(id)}`;
}

function framePreviewUrl(id: string, fingerprint: string, offsetSeconds: number): string {
  return `/api/local/frame/${encodeURIComponent(id)}?source=${encodeURIComponent(fingerprint)}&offset=${encodeURIComponent(String(offsetSeconds))}`;
}

async function trustedIndexedFile(index: MediaIndex, id: string, kind: 'photo' | 'video'): Promise<boolean> {
  const file = index.getMediaById(id);
  if (!file || file.kind !== kind) return false;
  try {
    const [info, canonical] = await Promise.all([lstat(file.path), realpath(file.path)]);
    return info.isFile() && !info.isSymbolicLink() && canonical === file.path
      && info.size === file.size && Math.trunc(info.mtimeMs) === Math.trunc(file.mtimeMs);
  } catch {
    return false;
  }
}

/**
 * A photo surviving a card removal is enough to render a historical row, but
 * it is not enough to reopen the review workspace.  Require the video sources
 * referenced by the saved review (or at least one current video for an
 * unreviewed case) before describing the case as online.
 */
async function sourceOnline(index: MediaIndex, row: HistoryStorageRow): Promise<boolean> {
  // A saved review is tied to every indexed video clock and source
  // fingerprint. If that key is stale, keep the durable row visible but do not
  // hand a changed event back to the review workspace.
  if (row.review) {
    const draft = row.review.draft;
    try {
      if (typeof draft.sourceKey !== 'string' ||
          draft.sourceKey !== index.reviewSourceKey(row.eventId, draft.videoId, draft.timeOffsetSeconds)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const photo = index.getMediaById(row.eventId);
  if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video') || !(await trustedIndexedFile(index, row.eventId, photo.kind))) return false;

  const reviewVideoIds = row.review
    ? [row.review.draft.videoId,
      ...(Array.isArray(row.review.draft.evidence) ? row.review.draft.evidence : []).map(frame => frame.videoId)]
    : [];
  const requiredVideoIds = [...new Set(reviewVideoIds.filter(Boolean))];
  if (requiredVideoIds.length > 0) {
    return (await Promise.all(requiredVideoIds.map(id => trustedIndexedFile(index, id, 'video')))).every(Boolean);
  }

  if (!photo.rootPath) return false;
  const videos = index.listMediaByRoot(photo.rootPath).filter(file => file.kind === 'video');
  if (videos.length === 0) return false;
  return (await Promise.all(videos.map(file => trustedIndexedFile(index, file.id, 'video')))).some(Boolean);
}

function minimalEvent(index: MediaIndex, row: HistoryStorageRow): ScanEvent | null {
  const photo = index.getMediaById(row.eventId);
  if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video')) return null;
  const metadata = photo.metadata && typeof photo.metadata === 'object'
    ? photo.metadata as { capturedAt?: unknown; timestampSource?: unknown; durationMs?: unknown }
    : null;
  const review = row.review;
  const summaryOffset = typeof row.summary.anchorOffsetSeconds === 'number' && Number.isFinite(row.summary.anchorOffsetSeconds)
    ? row.summary.anchorOffsetSeconds
    : undefined;
  const durationSeconds = typeof metadata?.durationMs === 'number' && Number.isFinite(metadata.durationMs)
    ? metadata.durationMs / 1000
    : undefined;
  const fallbackOffset = summaryOffset ?? (durationSeconds && durationSeconds > 0 ? Math.min(15, Number((durationSeconds / 2).toFixed(2))) : 0);
  const eventTime = review?.draft.eventTime
    ?? (photo.kind === 'photo'
      ? (typeof metadata?.capturedAt === 'string' ? metadata.capturedAt : null)
      : (typeof row.eventTime === 'string'
        ? row.eventTime
        : typeof metadata?.capturedAt === 'string'
          ? new Date(Date.parse(metadata.capturedAt) + fallbackOffset * 1000).toISOString()
          : null))
    ?? row.eventTime;
  if (!eventTime) return null;
  const anchorReason = typeof row.summary.anchorReason === 'string' ? row.summary.anchorReason : undefined;
  return {
    anchorKind: photo.kind,
    ...(anchorReason ? { anchorReason } : {}),
    id: row.eventId,
    ignored: row.ignored,
    ...(review?.draft.sourceKey ? { sourceKey: review.draft.sourceKey } : {}),
    ...(review ? { review } : {}),
    originalPhotoTime: photo.kind === 'photo'
      ? (review?.draft.originalPhotoTime
        ?? (typeof metadata?.capturedAt === 'string' ? metadata.capturedAt : null)
        ?? row.originalPhotoTime)
      : null,
    timeOffsetSeconds: review?.draft.timeOffsetSeconds ?? 0,
    eventTime,
    eventTimeSource: typeof metadata?.timestampSource === 'string'
      ? metadata.timestampSource as ScanEvent['eventTimeSource']
      : 'unknown',
    photo: {
      id: photo.id,
      name: photo.name,
      relativePath: photo.relativePath,
      streamUrl: photo.kind === 'video'
        ? framePreviewUrl(photo.id, index.fingerprint(photo), fallbackOffset)
        : streamUrl(photo.id),
    },
  };
}

/**
 * Reconstruct the existing ScanEvent contract from indexed files only. This
 * reads source metadata and performs matching, but never enumerates a card or
 * copies raw media. If a source is unavailable, callers still receive null and
 * can render the persisted offline summary.
 */
export async function reconstructHistoryEvent(
  index: MediaIndex,
  row: HistoryStorageRow,
  device?: SourceDevice,
): Promise<ScanEvent | null> {
  if (!(await sourceOnline(index, row))) return null;
  const photo = index.getMediaById(row.eventId);
  if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video') || !photo.rootPath) return null;
  // Saved reviews already own the matched video, clocks and GPS. Reopening must
  // not run photo matching / embedded GPS extraction for the entire card again.
  if (row.review) {
    const draft = row.review.draft;
    const main = index.getMediaById(draft.videoId);
    if (!main) return null;
    const timing = await verifyVideo(main);
    const chain = await contextChain(main, timing, draft.eventTime,
      index.listMediaByRoot(photo.rootPath), verifyVideo, file => index.fingerprint(file), device);
    const relatedVideos = chain.sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime)).map(item=>{
      const file=index.getMediaById(item.id)!;
      return {id:file.id,name:file.name,relativePath:file.relativePath,streamUrl:streamUrl(file.id),
        fingerprint:item.fingerprint,startTime:item.startTime,durationSeconds:item.durationSeconds,
        clockSegments: (file.metadata as {clockSegments?: typeof timing.clockSegments} | null)?.clockSegments};
    });
    const event=minimalEvent(index,row)!;
    let gps = resolveReviewedGps(draft.gps);
    let gpsSource: ScanEvent['gpsSource'];
    let candidates = draft.gpsCandidates ?? [];
    if (!gps) {
      // Recover only this case, at its saved event time; leave manual coordinates intact.
      const photoGps = photo.kind === 'photo'
        ? await exiftoolJson(photo.path, ['GPSLatitude', 'GPSLongitude']).then(gpsFromExiftool).catch(() => null)
        : null;
      const dailyGps = await recorderGpsAtTime(photo.path, photo.rootPath, new Date(draft.eventTime), {device});
      const trackGps = photoGps || dailyGps ? null : gpsAtTime(
        (await Promise.all(chain.map(item => readEmbeddedGpsTrack(index.getMediaById(item.id)!.path)))).flat()
          .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime()), new Date(draft.eventTime));
      gps = photoGps ?? dailyGps ?? trackGps;
      gpsSource = photoGps ? 'exif' : dailyGps ? 'gps-dat' : trackGps ? 'video-track' : undefined;
      candidates = [...candidates, ...(gps ? [{ gps, source: gpsSource! }] : [])];
    }
    const retained = retainedReviewSource(main.metadata);
    const sourceNotice = retained ? retained.kind === 'submitted'
      ? `本次使用本地保存的提交视频，可在 ${formatSummaryTime(videoTimeAt(timing, 0))} 至 ${formatSummaryTime(videoTimeAt(timing, timing.durationSeconds, true))} 范围内重新选材；需要范围外画面时请连接 SD 卡。`
      : '本次使用本地保存的原片副本重新选材，无需连接 SD 卡。' : undefined;
    return {...event, relatedVideos, sourceNotice, ...(gps?{gps}:{}), ...(gpsSource ? {gpsSource} : {}), gpsCandidates:candidates,
      match:{video:relatedVideos.find(video=>video.id===main.id)!,
        eventOffsetSeconds:(Date.parse(draft.eventTime)-Date.parse(timing.startTime))/1000,
        deltaSeconds:0,score:1,reasons:['已保存的研判素材']}};
  }
  const otherVideos = index.listMediaByRoot(photo.rootPath).filter(file => file.kind === 'video' && file.id !== photo.id);
  const files = [photo, ...otherVideos];
  if (photo.kind === 'photo' && files.length < 2) return null;
  if (files.length < 1) return null;
  const scan = {
    root: photo.rootPath,
    scanId: `history-${row.caseId}`,
    files: files.map(file => ({ ...file, change: 'unchanged' as const })),
    counts: {
      discovered: files.length,
      photos: photo.kind === 'photo' ? 1 : 0,
      videos: files.filter(file => file.kind === 'video').length,
      inserted: 0,
      updated: 0,
      unchanged: files.length,
      removed: 0,
      skippedSymlinks: 0,
      skippedDirectories: 0,
      skippedUnsupported: 0,
    },
    warnings: [],
  };
  const offset = 0;
  try {
    const { buildScanApiResponse } = await import('../../vite/scan-events.ts');
    const videoAnchorOffset = typeof row.summary.anchorOffsetSeconds === 'number' && Number.isFinite(row.summary.anchorOffsetSeconds)
      ? row.summary.anchorOffsetSeconds
      : undefined;
    const videoAnchorReason = typeof row.summary.anchorReason === 'string' ? row.summary.anchorReason : 'video-anchor';
    const response: ScanApiResponse = await buildScanApiResponse(index, scan, {
      timeOffsetSeconds: offset,
      device,
      matchWindowSeconds: 90,
      ...(photo.kind === 'video'
        ? {
            anchorDetector: {
              detectAnchors: () => [{
                kind: 'video',
                mediaId: photo.id,
                ...(videoAnchorOffset !== undefined ? { eventOffsetSeconds: videoAnchorOffset } : {}),
                reason: videoAnchorReason,
              }],
            },
          }
        : {}),
    });
    const event = response.events.find(item => item.id === row.eventId);
    if (!event || !event.match) return null;
    event.ignored = row.ignored;
    return event;
  } catch {
    return minimalEvent(index, row);
  }
}
