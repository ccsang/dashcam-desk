import { constants, createReadStream } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import type { MediaIndex, IndexedMediaFile } from '../storage/media-index.ts';
import type { HistoryStorageRow } from './types.ts';
import type { ReviewDraft } from '../review/document.ts';
import { activeExport } from './lifecycle-server.ts';
import {
  openExportEvidence,
  openExportMetadata,
  openHistoryPreview,
} from './preview.ts';
import { openReviewedUpload } from '../export/upload-review.ts';
import { probeVideo } from '../media/ffprobe.ts';
import { exactFrame } from '../export/exact-frame.ts';
import {
  retainedReviewRoot,
  type RetainedReviewSource,
} from '../media/retained-source.ts';
import {
  parseVideoClockSegments,
  videoOffsetAt,
  videoTimeAt,
  type VideoClockSegment,
} from '../media/video-timeline.ts';

interface SavedSource {
  id: string;
  file: string;
  sha256: string;
  startTime: string;
  durationSeconds: number;
  clockSegments?: VideoClockSegment[];
}
interface SavedMetadata {
  caseId?: string;
  source?: {
    files?: SavedSource[];
    retainedReviewSource?: RetainedReviewSource;
  };
  upload?: {
    startTime?: string;
    startOffsetSeconds?: number;
    sha256?: string;
    sourceSegments?: Array<{
      startTime: string;
      joinedOffsetSeconds: number;
      durationSeconds: number;
      clockSegments?: VideoClockSegment[];
    }>;
  };
}
interface LocalVideo {
  originalId?: string;
  path: string;
  sha256: string;
  startTime: string;
  durationSeconds: number;
  clockSegments?: VideoClockSegment[];
}
async function hash(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}
async function trustedVideo(
  path: string,
  expectedHash: string,
  startTime: string,
  clockSegments?: unknown,
): Promise<LocalVideo> {
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (await realpath(path)) !== resolve(path) ||
    !/^[a-f0-9]{64}$/.test(expectedHash) ||
    !Number.isFinite(Date.parse(startTime)) ||
    (await hash(path)) !== expectedHash
  )
    throw Error('本地视频校验失败。');
  const duration = (await probeVideo(path)).durationMs;
  if (!duration || duration <= 0) throw Error('本地视频时长不可读取。');
  return {
    path,
    sha256: expectedHash,
    startTime,
    durationSeconds: duration / 1000,
    clockSegments: parseVideoClockSegments(clockSegments, duration / 1000),
  };
}

/** Retain every original camera-clock boundary when a saved upload joins clips. */
export function retainedUploadClock(
  metadata: SavedMetadata,
  durationSeconds: number,
): VideoClockSegment[] {
  const upload = metadata.upload;
  if (!upload?.startTime || !Number.isFinite(Date.parse(upload.startTime)))
    throw Error('本地提交视频缺少可信起始时间，请连接原素材重新选材。');
  const segments = upload.sourceSegments;
  if (!Array.isArray(segments) || !segments.length || segments.length > 20)
    throw Error('本地提交视频缺少原片时间对应关系，请连接原素材重新选材。');
  const points: VideoClockSegment[] = [];
  let elapsed = 0;
  for (const segment of segments) {
    if (
      !segment ||
      typeof segment !== 'object' ||
      !Number.isFinite(segment.joinedOffsetSeconds) ||
      Math.abs(segment.joinedOffsetSeconds - elapsed) > 0.002 ||
      !Number.isFinite(segment.durationSeconds) ||
      segment.durationSeconds <= 0 ||
      typeof segment.startTime !== 'string' ||
      !Number.isFinite(Date.parse(segment.startTime))
    )
      throw Error('本地提交视频的时间记录无效。');
    const clock = parseVideoClockSegments(
      segment.clockSegments,
      segment.durationSeconds,
    ) ?? [{ offsetSeconds: 0, startTime: segment.startTime }];
    if (Date.parse(clock[0].startTime) !== Date.parse(segment.startTime))
      throw Error('本地提交视频的时间记录无效。');
    for (const point of clock)
      points.push({
        offsetSeconds: segment.joinedOffsetSeconds + point.offsetSeconds,
        startTime: point.startTime,
      });
    elapsed += segment.durationSeconds;
  }
  points.sort((a, b) => a.offsetSeconds - b.offsetSeconds);
  const start = upload.startOffsetSeconds;
  if (
    !Number.isFinite(start) ||
    start! < 0 ||
    start! >= elapsed ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    start! + durationSeconds > elapsed + 0.25 ||
    !points.length ||
    points[0].offsetSeconds !== 0
  )
    throw Error('本地提交视频缺少可核对的裁剪时间，请连接原素材重新选材。');
  const first = points.findLast((point) => point.offsetSeconds <= start!)!;
  const result = [
    {
      offsetSeconds: 0,
      startTime: videoTimeAt(
        { startTime: first.startTime },
        start! - first.offsetSeconds,
      ),
    },
    ...points
      .filter(
        (point) =>
          point.offsetSeconds > start! &&
          point.offsetSeconds < start! + durationSeconds,
      )
      .map((point) => ({
        ...point,
        offsetSeconds: point.offsetSeconds - start!,
      })),
  ];
  if (
    Math.abs(Date.parse(result[0].startTime) - Date.parse(upload.startTime)) > 2
  )
    throw Error('本地提交视频的起始时间与原片记录不一致。');
  return parseVideoClockSegments(result, durationSeconds)!;
}

export interface PreparedReselection {
  draft: ReviewDraft;
  root: string;
  caseId: string;
  generation: string;
  kind: RetainedReviewSource['kind'];
}
export async function discardLocalReselection(
  index: MediaIndex,
  prepared: PreparedReselection,
) {
  if (index.discardRetainedReviewSource(prepared.caseId, prepared.generation))
    await rm(prepared.root, { recursive: true, force: true });
}
/** Build a case-bound working copy; the original index, exports and archive stay intact. */
export async function prepareLocalReselection(
  index: MediaIndex,
  row: HistoryStorageRow,
  generation: string,
): Promise<PreparedReselection> {
  const review = row.review;
  const exported = review && activeExport(review.draft, row.exports);
  if (!review || !exported)
    throw Error('未找到原提交材料，请连接原素材后再重新选材。');
  let metadata: SavedMetadata;
  try {
    metadata = (await openExportMetadata(
      index,
      row.caseId,
      exported.caseId,
    )) as SavedMetadata;
  } catch {
    throw Error('本地没有完整的已保存材料，请连接原素材后再重新选材。');
  }
  if (metadata.caseId !== exported.caseId)
    throw Error('本地材料版本不匹配，未修改案件。');
  let videos: LocalVideo[] = [];
  let kind: RetainedReviewSource['kind'] =
    metadata.source?.retainedReviewSource?.kind === 'submitted'
      ? 'submitted'
      : 'original';
  const sources = metadata.source?.files;
  if (
    Array.isArray(sources) &&
    sources.length > 0 &&
    sources.length <= 20 &&
    sources.every((source) => source && typeof source === 'object') &&
    sources.some((source) => source.id === review.draft.videoId)
  ) {
    try {
      videos = await Promise.all(
        sources.map(async (source) => {
          if (
            !/^original(?:_\d+)?\.(?:mp4|mov)$/iu.test(source.file) ||
            basename(source.file) !== source.file
          )
            throw Error('原片副本路径无效。');
          return {
            ...(await trustedVideo(
              resolve(exported.casePath, source.file),
              source.sha256,
              source.startTime,
              source.clockSegments,
            )),
            originalId: source.id,
          };
        }),
      );
    } catch {
      videos = [];
    }
  }
  if (!videos.length) {
    const upload = await openReviewedUpload(index, row.caseId, exported.caseId);
    try {
      if (!metadata.upload?.sha256 || metadata.upload.sha256 !== upload.sha256)
        throw Error('本地提交视频校验失败，请连接原素材重新选材。');
      const video = await trustedVideo(
        upload.path,
        upload.sha256,
        metadata.upload.startTime ?? '',
      );
      videos = [
        {
          ...video,
          originalId: review.draft.videoId,
          clockSegments: retainedUploadClock(metadata, video.durationSeconds),
        },
      ];
      kind = 'submitted';
    } finally {
      await upload.handle.close();
    }
  }
  const root = retainedReviewRoot(index.databasePath, row.caseId, generation);
  await mkdir(dirname(root), { recursive: true });
  await mkdir(root);
  if ((await realpath(root)) !== root) throw Error('本地选材目录不可用。');
  try {
    const paths: Array<{ video: LocalVideo; path: string }> = [];
    for (const [i, video] of videos.entries()) {
      const path = join(
        root,
        `source-${i}${extname(video.path).toLowerCase()}`,
      );
      await copyFile(
        video.path,
        path,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
      );
      if ((await hash(path)) !== video.sha256)
        throw Error('本地视频复制校验失败。');
      paths.push({ video, path });
    }
    const main =
      paths.find((item) => item.video.originalId === review.draft.videoId) ??
      paths[0];
    if (!main) throw Error('本地没有可用的视频，请连接原素材后重新选材。');
    const referencePath = join(root, 'reference.jpg');
    let reference: string | null = null;
    try {
      reference = (await openHistoryPreview(index, row.caseId, 'thumbnail'))
        .path;
    } catch {
      /* Historical evidence can anchor the same case. */
    }
    if (!reference)
      try {
        reference = (
          await openExportEvidence(index, row.caseId, exported.caseId, 'during')
        ).path;
      } catch {
        /* Rebuild a navigation image from the retained video. */
      }
    if (
      reference &&
      ['.jpg', '.jpeg'].includes(extname(reference).toLowerCase())
    )
      await copyFile(reference, referencePath, constants.COPYFILE_EXCL);
    else
      await writeFile(referencePath, (await exactFrame(main.path, 0)).jpeg, {
        flag: 'wx',
      });
    const scanId = index.beginScan(root, generation);
    const register = async (
      path: string,
      mediaKind: 'photo' | 'video',
    ): Promise<IndexedMediaFile> => {
      const info = await lstat(path),
        extension = extname(path).slice(1);
      return index.upsertMediaFile(
        {
          path,
          rootPath: root,
          relativePath: basename(path),
          name: basename(path),
          extension,
          kind: mediaKind,
          mimeType:
            mediaKind === 'photo'
              ? 'image/jpeg'
              : `video/${extension === 'mov' ? 'quicktime' : 'mp4'}`,
          size: info.size,
          mtimeMs: info.mtimeMs,
          scanId,
        },
        { history: false },
      ).file;
    };
    const photo = await register(referencePath, 'photo');
    index.setMediaMetadata(
      photo.id,
      { capturedAt: review.draft.originalPhotoTime ?? review.draft.eventTime },
      { history: false },
    );
    let mainId = '';
    for (const item of paths) {
      const file = await register(item.path, 'video');
      const retainedReviewSource: RetainedReviewSource = {
        caseId: row.caseId,
        exportId: exported.caseId,
        generation,
        referencePhotoId: photo.id,
        kind,
        sha256: item.video.sha256,
      };
      index.setMediaMetadata(
        file.id,
        {
          version: 3,
          capturedAt: item.video.startTime,
          durationMs: item.video.durationSeconds * 1000,
          timestampSource: 'manual',
          clockSegments: item.video.clockSegments,
          retainedReviewSource,
        },
        { history: false },
      );
      if (item === main) mainId = file.id;
    }
    const offset =
      videoOffsetAt(
        main.video,
        main.video.durationSeconds,
        review.draft.eventTime,
      ) ?? main.video.durationSeconds / 2;
    index.finishScan({
      scanId,
      rootPath: root,
      status: 'complete',
      discovered: paths.length + 1,
      inserted: paths.length + 1,
      updated: 0,
      unchanged: 0,
      pruneMissing: false,
    });
    // The existing editor uses a linear playback anchor; report times come
    // from each selected frame's retained camera-clock mapping.
    return {
      root,
      kind,
      caseId: row.caseId,
      generation,
      draft: {
        ...review.draft,
        videoId: mainId,
        videoStartTime: main.video.startTime,
        videoDurationSeconds: main.video.durationSeconds,
        timeOffsetSeconds: 0,
        eventTime: new Date(
          Date.parse(main.video.startTime) + offset * 1000,
        ).toISOString(),
        sourceKey: index.reviewSourceKey(row.caseId, mainId, 0),
        analysis: null,
        status: 'unreviewed',
        evidence: [],
        evidenceOrigin: 'manual',
        exportRange: undefined,
      },
    };
  } catch (error) {
    if (index.discardRetainedReviewSource(row.caseId, generation))
      await rm(root, { recursive: true, force: true });
    throw error;
  }
}
