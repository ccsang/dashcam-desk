import type { ManualVideoClock } from '../media/manual-video-clock.ts';
import type { CasePlugins, PlatformMaterial, SourceDevice } from '../plugins/contracts.ts';
import { offlineMaterial } from '../plugins/legacy.ts';
import type { ClockFrame } from '../media/video-clock.ts';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';

import { exactFrame, reuseByteIdenticalTimeline } from './exact-frame.ts';
import {
  canPrepareSourceFast,
  prepareSourceMaterial,
  readSourceIdentity,
  recordVerifiedSourceCopy,
  sameFileIdentity,
  sha256File,
  writeCachedSourceSha256,
  type FileIdentity,
  type PrepareSourceOptions,
  type PreparedSourceMaterial,
} from './source-material.ts';
import { contextChain } from '../recognition/context-chain.ts';
import { measureFrame } from '../recognition/frame-quality.ts';
import { matchingFrameOcr, targetFrameOcr } from './frame-recognition.ts';
import { readJpegExif } from '../media/exif.ts';
import type { GeoPoint } from '../media/types.ts';
import type { IndexedMediaFile, MediaIndex } from '../storage/media-index.ts';
import { normalizeAbsolutePath } from '../storage/media-index.ts';
import { writeEvidenceExif } from './jpeg-exif.ts';
import {
  validateEvidence,
  type EvidenceSelection,
} from '../review/evidence.ts';
import { verifyVideo } from './frame-preview.ts';
import { makeMultiSegmentRangeVideo, makeRangeVideo } from './range-video.ts';
import { renderCaseSummary, type CaseSummarySnapshot } from './case-summary.ts';
import { videoKeyframes } from './range-info.ts';
import { ExportRangeEvidenceError, validateExportRange, type ExportRange } from './selected-range.ts';
import { formatVideoLimitMb, suggestBudgetAwareRange } from './upload-budget.ts';
import { verifyEvidenceExif } from '../media/exiftool.ts';
import { gcj02ToBd09, wgs84ToGcj02 } from '../recognition/coordinates.ts';
import type { GpsReview, GpsCandidate } from '../review/gps.ts';
import { videoTimeAt, type VideoClockSegment } from '../media/video-timeline.ts';
import { retainedReviewSource, type RetainedReviewSource } from '../media/retained-source.ts';
import { assertDesktopTestPath } from '../runtime/desktop-test.ts';

/**
 * Platform-neutral local export policy used when no regional platform plugin is bound.
 * Never imposes Shenzhen Suishoupai's 150 MB limit or GCJ-02 offset on unknown/local exports.
 */
export const neutralPlatformMaterial: PlatformMaterial = {
  channel: 'local',
  requireReadablePlate: true,
  requireGps: false,
  evidenceRoles: ['before', 'during', 'after'],
  maxBytes: null,
  maxFps: 30,
  codecs: ['h264', 'hevc'],
  coordinates: 'WGS-84',
  renderReport: renderCaseSummary,
};

export interface CaseFields {
  province?: string;
  city?: string;
  district?: string;
  road?: string;
  direction?: string;
  nearbyIntersection?: string;
  plate?: string;
  violationType?: string;
  violationCode?: string;
  /** Optional human-authored detail kept separate from the short violation label. */
  description?: string;
}

export interface CaseExportInput extends CaseFields {
  photoId: string;
  videoId: string;
  eventTime: string;
  originalPhotoTime?: string | null;
  eventOffsetSeconds: number;
  videoDurationSeconds: number;
  gps?: GeoPoint;
  gpsSource?: string;
  recognition?: unknown;
  evidence?: EvidenceSelection[];
  exportRange?: ExportRange;
  muteAudio?: boolean;
  uploadCodec?: 'h264' | 'hevc';
  gpsReview?: GpsReview;
  gpsCandidates?: GpsCandidate[];
  fieldSources?: unknown;
}

export interface CaseExportResult {
  evidenceEventTime: string;
  caseId: string;
  casePath: string;
  files: string[];
  uploadBytes: number;
  uploadSha256: string;
  sourceSha256: string;
  warnings: string[];
  plugins?: CasePlugins;
  reportingChannel?: PlatformMaterial['channel'];
  timingsMs: { exportMaterialCopy: number; exportEvidence: number; exportVideo: number };
  /** Exact fields and measured upload values used for 举报信息.txt. */
  summary: CaseSummarySnapshot;
}

export interface CaseExporterOptions {
  outputRoot?: string;
  onProgress?: (stage: string) => void;
  ffmpegPath?: string;
  timeZone?: string;
  device?: SourceDevice;
  material?: PlatformMaterial;
  plugins?: CasePlugins;
  /** Internal test hooks for deterministic failure/concurrency injection. */
  canPrepareFast?: (sourcePath: string, destinationDir: string) => Promise<boolean>;
  prepareSource?: (
    sourcePath: string,
    destinationPath: string,
    options?: PrepareSourceOptions,
  ) => Promise<PreparedSourceMaterial>;
  onBeforeRename?: (temporaryPath: string) => Promise<void> | void;
  onAfterRename?: (casePath: string) => Promise<void> | void;
}

function text(value: string | undefined, maximum = 120): string {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

function finite(
  value: number,
  label: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} is outside the supported range.`);
  }
  return value;
}

async function trustedFile(file: IndexedMediaFile): Promise<void> {
  const [fileStat, canonical] = await Promise.all([
    lstat(file.path),
    realpath(file.path),
  ]);
  if (!fileStat.isFile() || fileStat.isSymbolicLink())
    throw new Error('Indexed source is not a regular file.');
  if (normalizeAbsolutePath(canonical) !== file.path)
    throw new Error('Indexed source path has changed.');
  if (
    fileStat.size !== file.size ||
    Math.trunc(fileStat.mtimeMs) !== Math.trunc(file.mtimeMs)
  ) {
    throw new Error('Source changed after scanning; scan again before export.');
  }
}

function run(executable: string, args: readonly string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      executable,
      [...args],
      { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, shell: false, windowsHide: true },
      (error, _stdout, stderr) => {
        if (error)
          reject(new Error(stderr.trim() || error.message, { cause: error }));
        else resolvePromise();
      },
    );
  });
}

const MAX_CONCURRENT_FAST_COPIES = 3;
const MAX_CONCURRENT_VERIFIES = 3;

function createAsyncSemaphore(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active < limit) {
        active++;
      } else {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      try {
        return await task();
      } finally {
        const next = waiters.shift();
        if (next) next();
        else active--;
      }
    },
  };
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (!items.length) return;
  let cursor = 0;
  let failed = false;
  const workerCount = Math.min(limit, items.length);
  const outcomes = await Promise.allSettled(
    Array.from({ length: workerCount }, async () => {
      while (!failed && cursor < items.length) {
        const current = items[cursor++];
        try {
          await worker(current);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
  const firstFailure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (firstFailure?.status === 'rejected') throw firstFailure.reason;
}

function caseStem(eventTime: Date, plate: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(eventTime);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '00';
  const safePlate = (plate || '待确认')
    .replace(/[\\/:*?"<>|\s]+/gu, '_')
    .slice(0, 24);
  return `${part('year')}-${part('month')}-${part('day')}_${part('hour')}-${part('minute')}-${part('second')}_${safePlate}`;
}

export async function exportCase(
  index: MediaIndex,
  input: CaseExportInput,
  options: CaseExporterOptions = {},
): Promise<CaseExportResult> {
  await assertDesktopTestPath(options.outputRoot ?? join(process.cwd(), '.data', 'output', 'cases'));
  options.onProgress?.('校验源素材');
  const photo = index.getReviewPhoto(input.photoId, input.videoId);
  const video = index.getMediaById(input.videoId);
  if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video'))
    throw new Error('Indexed event photo was not found.');
  if (!video || video.kind !== 'video')
    throw new Error('Indexed source video was not found.');
  await Promise.all([trustedFile(photo), trustedFile(video)]);

  const offlineReferralPreview = index.getOfflineReferral(input.photoId);
  const effectiveMaterial = options.material ?? (offlineReferralPreview ? offlineMaterial : neutralPlatformMaterial);
  const requireGps = effectiveMaterial.requireGps ?? true;
  const eventTime = new Date(input.eventTime);
  const hasValidGps = Boolean(
    input.gps &&
    Number.isFinite(input.gps.latitude) &&
    Math.abs(input.gps.latitude) <= 90 &&
    Number.isFinite(input.gps.longitude) &&
    Math.abs(input.gps.longitude) <= 180,
  );
  if (requireGps && !hasValidGps)
    throw new Error('缺少有效 GPS，无法生成可提交证据。');
  const exportGps = hasValidGps ? input.gps : undefined;
  if (!Number.isFinite(eventTime.getTime()))
    throw new Error('Event time is invalid.');
  const eventOffset = finite(
    input.eventOffsetSeconds,
    'Event offset',
    0,
    24 * 60 * 60,
  );
  const timing = await verifyVideo(video);
  const duration = timing.durationSeconds;
  if (
    eventOffset >= duration ||
    Math.abs(
      (eventTime.getTime() - Date.parse(timing.startTime)) / 1000 - eventOffset,
    ) > 0.002
  )
    throw new Error('事件时间与源视频偏移不一致。');
  const selections = input.evidence ?? [];
  const rangeIds = input.exportRange?.sourceVideoIds ?? [];
  if (!Array.isArray(rangeIds) || rangeIds.length > 20 || rangeIds.some(id => typeof id !== 'string'))
    throw new Error('请选择有效的连续视频范围。');
  const sourceFiles = [
    ...new Set([video.id, ...selections.map((frame) => frame.videoId), ...rangeIds]),
  ].map((id) => {
    const file = index.getMediaById(id);
    if (!file || file.kind !== 'video' || file.rootPath !== video.rootPath)
      throw new Error('证据图源视频不属于本次素材。');
    return file;
  });
  const sourceVideos = await Promise.all(
    sourceFiles.map(async (file) => ({
      file,
      id: file.id,
      fingerprint: index.fingerprint(file),
      ...(file.id === video.id ? timing : await verifyVideo(file)),
    })),
  );
  const chain = await contextChain(
    video,
    timing,
    input.eventTime,
    index.listMediaByRoot(video.rootPath),
    verifyVideo,
    (file) => index.fingerprint(file),
    options.device,
  );
  if (
    sourceVideos.some((source) => !chain.some((item) => item.id === source.id))
  )
    throw new Error('证据源不在可验证的连续相机视频链中。');
  const firstStart = Math.min(
    ...sourceVideos.map((source) => Date.parse(source.startTime)),
  );
  const lastStart = Math.max(
    ...sourceVideos.map((source) => Date.parse(source.startTime)),
  );
  for (const item of chain)
    if (
      Date.parse(item.startTime) > firstStart &&
      Date.parse(item.startTime) < lastStart &&
      !sourceVideos.some((source) => source.id === item.id)
    ) {
      sourceVideos.push({ ...item, file: index.getMediaById(item.id)! });
    }
  sourceVideos.sort(
    (left, right) => Date.parse(left.startTime) - Date.parse(right.startTime),
  );
  const offlineReferral=index.getOfflineReferral(input.photoId);
  const material = options.material ?? (offlineReferral ? offlineMaterial : neutralPlatformMaterial);
  const maxVideoBytes = typeof material.maxBytes === 'number' && Number.isFinite(material.maxBytes) && material.maxBytes > 0
    ? material.maxBytes
    : null;
  if (input.uploadCodec && !material.codecs.includes(input.uploadCodec)) throw new Error('目标平台不接受所选编码。');
  const {evidenceRoles} = material;
  const problem = validateEvidence(selections, sourceVideos, true, material.requireReadablePlate);
  if (problem) throw new Error(problem);
  for (let i = 1; i < sourceVideos.length; i++) {
    const previous = sourceVideos[i - 1];
    const current = sourceVideos[i];
    if (
      Math.abs(
        Date.parse(current.startTime) -
          Date.parse(previous.startTime) -
          previous.durationSeconds * 1000,
      ) > 1000
    )
      throw new Error('证据涉及的视频不连续，请检查所选片段。');
  }
  // Reject an impossible trim before copying and hashing the original videos.
  // In particular, an evidence frame in a following one-minute file uses that
  // file's local offset, not the offset shown on the joined export timeline.
  if (input.exportRange) {
    let offset = 0;
    const sourceStarts = new Map<string, number>();
    for (const source of sourceVideos) {
      sourceStarts.set(source.id, offset);
      offset += source.durationSeconds;
    }
    validateExportRange(input.exportRange, offset, sourceVideos.map((source) => source.id));
    const roleNames = {before: '事发前', during: '关键画面', after: '事发后'} as const;
    const formatSeconds = (seconds: number) =>
      `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
    const missing = selections.find((frame) =>
      sourceStarts.get(frame.videoId)! + frame.offsetSeconds < input.exportRange!.startSeconds - 0.001 ||
      sourceStarts.get(frame.videoId)! + frame.offsetSeconds >= input.exportRange!.endSeconds - 0.000001,
    );
    if (missing) {
      const frameTime = sourceStarts.get(missing.videoId)! + missing.offsetSeconds;
      throw new ExportRangeEvidenceError(
        `${roleNames[missing.role]}截图位于合并时间轴 ${formatSeconds(frameTime)}，不在导出范围 ${formatSeconds(input.exportRange.startSeconds)}～${formatSeconds(input.exportRange.endSeconds)} 内。请调整截图或范围。`,
      );
    }
  }
  const fields = {
    province: text(input.province),
    city: text(input.city),
    district: text(input.district),
    road: text(input.road),
    direction: text(input.direction),
    nearbyIntersection: text(input.nearbyIntersection),
    plate: text(input.plate, 32),
    violationType: text(input.violationType),
    violationCode: text(input.violationCode, 64),
    description: text(input.description, 800),
  };
  const timeZone = options.timeZone ?? 'Asia/Shanghai';
  const duringSelection = selections.find(frame => frame.role === 'during')!;
  const duringSource = sourceVideos.find(source => source.id === duringSelection.videoId)!;
  const initialIdentities = new Map<string, FileIdentity>(
    await Promise.all(
      sourceVideos.map(async (source) => {
        await trustedFile(source.file);
        return [source.id, await readSourceIdentity(source.file.path)] as const;
      }),
    ),
  );
  const duringDecoded = await exactFrame(duringSource.file.path, duringSelection.offsetSeconds, options.ffmpegPath ?? 'ffmpeg');
  const evidenceEventTime = new Date(videoTimeAt(duringSource, duringDecoded.offsetSeconds));
  const outputRoot = await realpath(
    resolve(options.outputRoot ?? join(process.cwd(), '.data', 'output', 'cases')),
  ).catch(async () => {
    const fallback = resolve(options.outputRoot ?? join(process.cwd(), '.data', 'output', 'cases'));
    await mkdir(fallback, { recursive: true });
    return realpath(fallback);
  });
  await mkdir(outputRoot, { recursive: true });
  const caseId = `${caseStem(evidenceEventTime, fields.plate, timeZone)}_${randomUUID().slice(0, 8)}`;
  const temporaryPath = join(outputRoot, `.building-${caseId}`);
  const casePath = join(outputRoot, caseId);
  await mkdir(temporaryPath);

  const inFlightTasks: Promise<unknown>[] = [];
  const trackTask = <T>(promise: Promise<T>): Promise<T> => {
    inFlightTasks.push(promise);
    promise.catch(() => {});
    return promise;
  };
  let progressRank = -1;
  const reportProgress = (rank: number, stage: string) => {
    if (rank < progressRank) return;
    progressRank = rank;
    options.onProgress?.(stage);
  };
  const prepareSourceImpl = options.prepareSource ?? prepareSourceMaterial;

  // Use a local fast-SSD staging directory when exporting onto an external volume so
  // ffmpeg +faststart rewrites and two-pass temp files avoid slow external disk I/O.
  let externalVideoStagingDir: string | undefined;
  try {
    const [tmpRootStat, dstStat] = await Promise.all([
      stat(tmpdir(), { bigint: true }),
      stat(temporaryPath, { bigint: true }),
    ]);
    if (tmpRootStat.dev !== dstStat.dev) {
      externalVideoStagingDir = await mkdtemp(join(tmpdir(), `dashcam-desk-stage-${caseId.slice(0, 12)}-`));
    }
  } catch {
    externalVideoStagingDir = undefined;
  }

  try {
    const uploadPath = join(temporaryPath, 'upload.mp4');
    const uploadDuration = sourceVideos.reduce(
      (sum, source) => sum + source.durationSeconds,
      0,
    );
    // Concatenation removes small clock gaps; use cumulative media offsets to
    // protect the actual selected frames, not wall-clock distances between files.
    const joinedOffsets = new Map<string, number>();
    let joinedDuration = 0;
    for (const source of sourceVideos) {
      joinedOffsets.set(source.id, joinedDuration);
      joinedDuration += source.durationSeconds;
    }
    const ids = sourceVideos.map((source) => source.id);

    const offsets = evidenceRoles.map((role) => {
      const selection = selections.find((frame) => frame.role === role)!;
      return {
        ...selection,
        file: `${String(evidenceRoles.indexOf(role) + 1).padStart(2, '0')}_${role}.jpg`,
        offset: selection.offsetSeconds,
      };
    });

    interface SourceCopyDescriptor {
      sourceVideo: (typeof sourceVideos)[number];
      sourceIndex: number;
      originalName: string;
      originalPath: string;
    }
    const descriptors: SourceCopyDescriptor[] = sourceVideos.map((sourceVideo, sourceIndex) => {
      const originalName =
        sourceVideo.id === video.id
          ? `original${extname(video.path).toLowerCase()}`
          : `original_${String(sourceIndex + 1).padStart(2, '0')}${extname(sourceVideo.file.path).toLowerCase()}`;
      return {
        sourceVideo,
        sourceIndex,
        originalName,
        originalPath: join(temporaryPath, originalName),
      };
    });

    const preparedResults: Array<{ descriptor: SourceCopyDescriptor; prepared: PreparedSourceMaterial } | undefined> =
      new Array(descriptors.length);
    const descriptorById = new Map<string, SourceCopyDescriptor>(
      descriptors.map((descriptor) => [descriptor.sourceVideo.id, descriptor]),
    );
    const requiredEvidenceIds = new Set(offsets.map((frame) => frame.videoId));

    // Identify whether input.exportRange qualifies for a single-file direct trim
    // so cross-volume copies can overlap local SSD transcode with slower remaining reads.
    let singleDirectCandidate: {
      descriptor: SourceCopyDescriptor;
      start: number;
      range: ExportRange;
    } | null = null;
    if (sourceVideos.length > 1 && input.exportRange) {
      const preRange = input.exportRange;
      const single = sourceVideos.find((source) => {
        const start = joinedOffsets.get(source.id)!;
        return (
          preRange.startSeconds >= start &&
          preRange.endSeconds < start + source.durationSeconds - 1 / 30 &&
          offsets.every(
            (frame) =>
              frame.videoId === source.id &&
              start + frame.offset >= start &&
              start + frame.offset < start + source.durationSeconds,
          )
        );
      });
      if (single) {
        const desc = descriptorById.get(single.id);
        if (desc) {
          singleDirectCandidate = {
            descriptor: desc,
            start: joinedOffsets.get(single.id)!,
            range: preRange,
          };
        }
      }
    }

    const extractEvidenceFromCopies = async () => {
      reportProgress(1, '提取并校验证据图');
      const evidenceStarted = performance.now();
      const frameResults = await Promise.allSettled(
        offsets.map(async (frame) => {
          const framePath = join(temporaryPath, frame.file);
          const frameSource = sourceVideos.find((source) => source.id === frame.videoId)!;
          const localCopyPath = descriptorById.get(frame.videoId)!.originalPath;
          const decoded = await exactFrame(
            localCopyPath,
            frame.offset,
            options.ffmpegPath ?? 'ffmpeg',
          );
          if (
            frame.role === 'during' &&
            (decoded.frameIndex !== duringDecoded.frameIndex ||
              Math.abs(decoded.ptsSeconds - duringDecoded.ptsSeconds) > 0.000001)
          ) {
            throw new Error('关键帧对应的源视频版本已发生变化，请重新导出。');
          }
          const frameTime = new Date(videoTimeAt(frameSource, decoded.offsetSeconds));
          const jpeg = writeEvidenceExif(decoded.jpeg, {
            capturedAt: frameTime,
            ...(input.gps ? { gps: input.gps } : {}),
            timeZone,
          });
          await writeFile(framePath, jpeg);
          const readBack = readJpegExif(jpeg, { timeZone });
          if (
            readBack.capturedAt === null ||
            Math.floor(readBack.capturedAt.getTime() / 1000) !==
              Math.floor(frameTime.getTime() / 1000)
          ) {
            throw new Error(`${frame.file} EXIF time verification failed.`);
          }
          if (
            input.gps &&
            (!readBack.gps ||
              Math.abs(readBack.gps.latitude - input.gps.latitude) > 1e-6 ||
              Math.abs(readBack.gps.longitude - input.gps.longitude) > 1e-6)
          )
            throw new Error(`${frame.file} EXIF GPS verification failed.`);
          const [independentExif, measuredQuality] = await Promise.all([
            verifyEvidenceExif(framePath, readBack.dateTimeOriginal!, exportGps),
            measureFrame(framePath).catch(() => null),
          ]);
          const frameOcr = matchingFrameOcr(
            input.recognition,
            frame.videoId,
            frame.sourceFingerprint,
            decoded.offsetSeconds,
          );
          const targetOcr = targetFrameOcr(frameOcr, input.plate);
          return {
            quality: measuredQuality
              ? {
                  ...measuredQuality,
                  source: 'exported-jpeg',
                  sampleWidth: 320,
                  sampleHeight: 180,
                }
              : null,
            qualityStatus: measuredQuality ? 'measured' : 'unavailable',
            plateCandidates: frameOcr,
            plateText: targetOcr?.text ?? null,
            plateConfidence: targetOcr?.confidence ?? null,
            sourceFingerprint: frame.sourceFingerprint,
            role: frame.role,
            file: frame.file,
            videoOffsetSeconds: decoded.offsetSeconds,
            requestedOffsetSeconds: frame.offset,
            frameIndex: decoded.frameIndex,
            sourcePtsSeconds: decoded.ptsSeconds,
            sourceVideoId: frame.videoId,
            sourceFile: frameSource.file.name,
            manualConfirmed: frame.manualConfirmed,
            plateReadable: frame.plateReadable,
            capturedAt: frameTime.toISOString(),
            exifVerified: true,
            exif: {
              dateTimeOriginal: readBack.dateTimeOriginal,
              gps: readBack.gps,
              independentReadBack: independentExif,
            },
          };
        }),
      );
      const failedFrame = frameResults.find((result) => result.status === 'rejected');
      if (failedFrame?.status === 'rejected') throw failedFrame.reason;
      const records = frameResults.map((result) => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
      return {
        frameRecords: records,
        exportEvidence: performance.now() - evidenceStarted,
      };
    };

    const runSingleDirectEncode = async (
      singlePath: string,
      sourceOffset: number,
      range: ExportRange,
      requiredOffsets: number[],
    ) => {
      reportProgress(3, '按选定范围导出并检查大小');
      const videoStarted = performance.now();
      const localEncoding = await makeRangeVideo(
        options.ffmpegPath ?? 'ffmpeg',
        singlePath,
        uploadPath,
        {
          startSeconds: range.startSeconds - sourceOffset,
          endSeconds: range.endSeconds - sourceOffset,
        },
        input.muteAudio ?? true,
        {
          workDirectory: temporaryPath,
          stagingDirectory: externalVideoStagingDir,
          targetBytes: maxVideoBytes,
          hardLimitBytes: maxVideoBytes,
          maxFps: options.material?.maxFps,
          maxDurationSeconds: options.material?.maxDurationSeconds,
          minVideoBitrate1080p: options.material?.minVideoBitrate1080p,
          ssimFloor: options.material?.ssimFloor,
          audioBitrate: options.material?.audioBitrate,
          codec: input.uploadCodec,
          requiredOffsets: requiredOffsets.map((offset) => offset - sourceOffset),
          qualityOffsets: requiredOffsets.map((offset) => offset - sourceOffset),
          onProgress: (stage) => reportProgress(3, stage),
        },
      );
      return {
        localEncoding,
        sourceOffset,
        range,
        exportVideo: performance.now() - videoStarted,
      };
    };

    let evidenceTask: Promise<{
      frameRecords: Awaited<ReturnType<typeof extractEvidenceFromCopies>>['frameRecords'];
      exportEvidence: number;
    }> | null = null;
    let overlappingVideoTask: Promise<
      Awaited<ReturnType<typeof runSingleDirectEncode>> | null
    > | null = null;

    const maybeStartOverlappingStages = (allFastMode: boolean) => {
      if (allFastMode) return;
      if (
        !evidenceTask &&
        [...requiredEvidenceIds].every(
          (id) => preparedResults[descriptorById.get(id)!.sourceIndex] !== undefined,
        )
      ) {
        evidenceTask = trackTask(extractEvidenceFromCopies());
      }
      if (
        evidenceTask &&
        singleDirectCandidate &&
        !overlappingVideoTask &&
        preparedResults[singleDirectCandidate.descriptor.sourceIndex] !== undefined
      ) {
        const candidate = singleDirectCandidate;
        overlappingVideoTask = trackTask(
          (async () => {
            const evidenceOut = await evidenceTask!;
            const exactRequiredOffsets = evidenceOut.frameRecords.map(
              (frame) => joinedOffsets.get(frame.sourceVideoId)! + frame.videoOffsetSeconds,
            );
            const inRange = exactRequiredOffsets.every(
              (offset) =>
                offset >= candidate.start &&
                offset <
                  candidate.start + candidate.descriptor.sourceVideo.durationSeconds,
            );
            if (!inRange) return null;
            const keys = await videoKeyframes(candidate.descriptor.originalPath);
            if (
              Math.abs(keys[0] ?? Infinity) < 0.000001 &&
              keys.some(
                (key) =>
                  key >= 0 &&
                  key <= candidate.range.startSeconds - candidate.start + 0.00001,
              )
            ) {
              return runSingleDirectEncode(
                candidate.descriptor.originalPath,
                candidate.start,
                candidate.range,
                exactRequiredOffsets,
              );
            }
            return null;
          })(),
        );
      }
    };

    reportProgress(0, '复制原片并验证哈希');
    const copyStarted = performance.now();
    const canPrepareFastImpl = options.canPrepareFast ?? canPrepareSourceFast;
    const fastMask = await Promise.all(
      descriptors.map((descriptor) =>
        canPrepareFastImpl(descriptor.sourceVideo.file.path, temporaryPath),
      ),
    );
    const allFast = fastMask.every(Boolean);
    const verifySemaphore = createAsyncSemaphore(MAX_CONCURRENT_VERIFIES);
    const verifyPromises: Promise<void>[] = [];
    let copyAborted = false;
    let firstCopyFailure: unknown = null;
    const recordFailure = (error: unknown) => {
      if (!copyAborted) {
        copyAborted = true;
        firstCopyFailure = error;
      }
    };

    const sequentialHotVerifySlowDisk = !options.prepareSource;
    const prepareOne = async (descriptor: SourceCopyDescriptor, awaitVerifyImmediately = false) => {
      if (copyAborted) return;
      const expectedSourceIdentity = initialIdentities.get(descriptor.sourceVideo.id)!;
      try {
        const prepared = await prepareSourceImpl(
          descriptor.sourceVideo.file.path,
          descriptor.originalPath,
          { expectedSourceIdentity },
        );
        const verifyTask = trackTask(
          verifySemaphore.run(async () => {
            if (copyAborted) return;
            try {
              await prepared.verify();
              await trustedFile(descriptor.sourceVideo.file);
              const currentIdentity = await readSourceIdentity(descriptor.sourceVideo.file.path);
              if (!sameFileIdentity(currentIdentity, expectedSourceIdentity)) {
                throw new Error('Source changed after scanning; scan again before export.');
              }
              await reuseByteIdenticalTimeline(
                descriptor.sourceVideo.file.path,
                descriptor.originalPath,
              );
              preparedResults[descriptor.sourceIndex] = { descriptor, prepared };
              maybeStartOverlappingStages(allFast);
            } catch (error) {
              recordFailure(error);
              throw error;
            }
          }),
        );
        verifyPromises.push(verifyTask);
        if (awaitVerifyImmediately) {
          // Verify immediately while the just-written bytes are still hot in OS page cache (~97 ms)
          // instead of thrashing an external HDD head with concurrent read-back + next-file write.
          await verifyTask;
        }
      } catch (error) {
        recordFailure(error);
        throw error;
      }
    };

    try {
      const fastDescriptors = descriptors.filter((_, idx) => fastMask[idx]);
      const slowDescriptors = descriptors
        .filter((_, idx) => !fastMask[idx])
        .sort((left, right) => {
          const leftPriority =
            left.sourceVideo.id === video.id || requiredEvidenceIds.has(left.sourceVideo.id)
              ? 0
              : 1;
          const rightPriority =
            right.sourceVideo.id === video.id || requiredEvidenceIds.has(right.sourceVideo.id)
              ? 0
              : 1;
          if (leftPriority !== rightPriority) return leftPriority - rightPriority;
          return left.sourceIndex - right.sourceIndex;
        });

      await trackTask(
        runWithConcurrency(fastDescriptors, MAX_CONCURRENT_FAST_COPIES, (desc) => prepareOne(desc, false)),
      );
      for (const descriptor of slowDescriptors) {
        if (copyAborted) break;
        await trackTask(prepareOne(descriptor, sequentialHotVerifySlowDisk));
      }
      await Promise.all(verifyPromises);
      if (firstCopyFailure) throw firstCopyFailure;
    } catch (error) {
      copyAborted = true;
      await Promise.allSettled(verifyPromises);
      throw firstCopyFailure ?? error;
    }

    const exportMaterialCopy = performance.now() - copyStarted;
    const preparedEntries = preparedResults.map((entry) => entry!);
    const sourceRecords: Array<{
      clockSegments?: VideoClockSegment[];
      retainedReviewSource?: RetainedReviewSource;
      id: string;
      file: string;
      fileName: string;
      path: string;
      sizeBytes: number;
      sha256: string;
      startTime: string;
      durationSeconds: number;
      timestampSource?: string;
      videoClockFrames?: ClockFrame[];
      manualClock?: ManualVideoClock;
    }> = preparedEntries.map(({ descriptor, prepared }) => {
      const { sourceVideo, originalName } = descriptor;
      const timingMetadata = sourceVideo.file.metadata as {
        timestampSource?: string;
        videoClockFrames?: ClockFrame[];
        manualClock?: ManualVideoClock;
      } | null;
      return {
        clockSegments: sourceVideo.clockSegments,
        retainedReviewSource: retainedReviewSource(sourceVideo.file.metadata) ?? undefined,
        manualClock: timingMetadata?.manualClock,
        timestampSource: timingMetadata?.timestampSource,
        videoClockFrames: timingMetadata?.videoClockFrames,
        id: sourceVideo.id,
        file: originalName,
        fileName: sourceVideo.file.name,
        path: sourceVideo.file.path,
        sizeBytes: sourceVideo.file.size,
        sha256: prepared.sha256,
        startTime: sourceVideo.startTime,
        durationSeconds: sourceVideo.durationSeconds,
      };
    });
    const sourceHash = sourceRecords.find(
      (source) => source.id === video.id,
    )!.sha256;
    await writeFile(
      join(temporaryPath, 'source.sha256'),
      sourceRecords
        .map((source) => `${source.sha256}  ${source.file}\n`)
        .join(''),
      'utf8',
    );
    if (!evidenceTask) {
      evidenceTask = trackTask(extractEvidenceFromCopies());
    }
    const { frameRecords, exportEvidence } = await evidenceTask;

    let uploadSource = join(temporaryPath, sourceRecords[0].file);
    const requiredOffsets = frameRecords.map(
      (frame) =>
        joinedOffsets.get(frame.sourceVideoId)! + frame.videoOffsetSeconds,
    );
    const defaultSuggestion = suggestBudgetAwareRange(
      uploadDuration,
      requiredOffsets,
      sourceRecords.map((source) => ({
        offset: joinedOffsets.get(source.id)!,
        durationSeconds: source.durationSeconds,
        sizeBytes: source.sizeBytes,
      })),
      maxVideoBytes,
      options.material?.maxDurationSeconds,
    );
    const range = input.exportRange ?? {
      ...defaultSuggestion.range,
      sourceVideoIds: ids,
    };
    validateExportRange(range, uploadDuration, ids);

    let localEncodingResult: Awaited<ReturnType<typeof runSingleDirectEncode>> | null =
      overlappingVideoTask ? await overlappingVideoTask : null;
    let joinedPath: string | null = null;
    if (!localEncodingResult) {
      reportProgress(2, '准备提交视频');
      // If the complete selected range and its aligned start are inside one
      // source, there is no need to write and re-read a concatenation of every
      // original. Preserve the joined timeline in the returned metadata.
      let sourceOffset = 0;
      if (sourceRecords.length > 1) {
        let direct = false;
        const single = sourceRecords.find((source) => {
          const start = joinedOffsets.get(source.id)!;
          return range.startSeconds >= start &&
            range.endSeconds < start + source.durationSeconds - 1 / 30 &&
            requiredOffsets.every(offset => offset >= start && offset < start + source.durationSeconds);
        });
        if (single) {
          const start = joinedOffsets.get(single.id)!;
          const candidate = join(temporaryPath, single.file);
          const keys = await videoKeyframes(candidate);
          if (Math.abs(keys[0] ?? Infinity) < 0.000001 &&
              keys.some(key => key >= 0 && key <= range.startSeconds - start + 0.00001)) {
            uploadSource = candidate;
            sourceOffset = start;
            direct = true;
          }
        }
        if (!direct) {
          // Fast multi-segment path: direct concat demuxer trim over only the touched segments,
          // avoiding writing and re-reading a full multi-hundred-MB `.joined.mp4` file.
          const touchedIndices: number[] = [];
          const leadStart = Math.max(0, range.startSeconds - 2);
          for (let i = 0; i < sourceRecords.length; i++) {
            const seg = sourceRecords[i];
            const segStart = joinedOffsets.get(seg.id)!;
            const segEnd = segStart + seg.durationSeconds;
            if (segEnd > leadStart + 0.001 && segStart < range.endSeconds - 0.001) {
              touchedIndices.push(i);
            }
          }
          const subFirst = touchedIndices.length ? touchedIndices[0] : 0;
          const subLast = touchedIndices.length ? touchedIndices[touchedIndices.length - 1] : sourceRecords.length - 1;
          const subSegments = sourceRecords.slice(subFirst, subLast + 1);
          const subOffset = joinedOffsets.get(subSegments[0].id)!;
          if (subSegments.length >= 2) {
            reportProgress(3, '按选定范围导出并检查大小');
            const directVideoStarted = performance.now();
            const directConcat = await makeMultiSegmentRangeVideo(
              options.ffmpegPath ?? 'ffmpeg',
              subSegments.map((seg) => ({
                path: join(temporaryPath, seg.file),
                durationSeconds: seg.durationSeconds,
                sizeBytes: seg.sizeBytes,
              })),
              uploadPath,
              {
                startSeconds: range.startSeconds - subOffset,
                endSeconds: range.endSeconds - subOffset,
              },
              input.muteAudio ?? true,
              {
                workDirectory: temporaryPath,
                stagingDirectory: externalVideoStagingDir,
                targetBytes: maxVideoBytes,
                hardLimitBytes: maxVideoBytes,
                maxFps: options.material?.maxFps,
                maxDurationSeconds: options.material?.maxDurationSeconds,
                minVideoBitrate1080p: options.material?.minVideoBitrate1080p,
                ssimFloor: options.material?.ssimFloor,
                audioBitrate: options.material?.audioBitrate,
                codec: input.uploadCodec,
                requiredOffsets: requiredOffsets.map((offset) => offset - subOffset),
                qualityOffsets: requiredOffsets.map((offset) => offset - subOffset),
                onProgress: (stage) => reportProgress(3, stage),
              },
            );
            if (directConcat) {
              localEncodingResult = {
                localEncoding: directConcat,
                sourceOffset: subOffset,
                range,
                exportVideo: performance.now() - directVideoStarted,
              };
            }
          }
          if (!localEncodingResult) {
            const concatPath = join(temporaryPath, '.concat.txt');
            joinedPath = join(externalVideoStagingDir ?? temporaryPath, '.joined.mp4');
            uploadSource = joinedPath;
            const concatDir = externalVideoStagingDir ?? temporaryPath;
            const concatLines = sourceRecords.map((source) => {
              const p = externalVideoStagingDir ? join(temporaryPath, source.file) : source.file;
              return `file '${p.replaceAll("'", "'\\''")}'`;
            });
            await writeFile(concatPath, concatLines.join('\n'));
            await run(options.ffmpegPath ?? 'ffmpeg', [
              '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat',
              '-safe', '0', '-i', concatPath, '-map', '0', '-c', 'copy', uploadSource,
            ]);
            await rm(concatPath);
            void concatDir;
          }
        }
      }
      if (!localEncodingResult) {
        localEncodingResult = await trackTask(
          runSingleDirectEncode(uploadSource, sourceOffset, range, requiredOffsets),
        );
      }
    }

    const { localEncoding, sourceOffset, exportVideo } = localEncodingResult;
    const shiftQuality = (quality: typeof localEncoding.quality) => {
      if (!sourceOffset || !quality || typeof quality !== 'object' || !('frames' in quality) || !Array.isArray(quality.frames)) return quality;
      return {...quality, frames: quality.frames.map(frame => ({
        ...frame,
        ...(Number.isFinite(frame.requestedSourceOffset) ? {requestedSourceOffset: frame.requestedSourceOffset + sourceOffset} : {}),
        ...(Number.isFinite(frame.comparedSourceOffset) ? {comparedSourceOffset: frame.comparedSourceOffset! + sourceOffset} : {}),
      }))};
    };
    const { outputSha256: precomputedUploadSha256, ...cleanLocalEncoding } = localEncoding as typeof localEncoding & {
      outputSha256?: string;
    };
    const encoding = {
      ...cleanLocalEncoding,
      startOffsetSeconds: localEncoding.startOffsetSeconds + sourceOffset,
      requestedRange: range,
      alignedRange: {
        startSeconds: localEncoding.alignedRange.startSeconds + sourceOffset,
        endSeconds: localEncoding.alignedRange.endSeconds + sourceOffset,
      },
      quality: shiftQuality(localEncoding.quality),
      ...('qualityAttempts' in localEncoding && localEncoding.qualityAttempts
        ? {qualityAttempts: localEncoding.qualityAttempts.map(attempt => ({
            ...attempt, startOffsetSeconds: attempt.startOffsetSeconds + sourceOffset,
            quality: shiftQuality(attempt.quality as typeof localEncoding.quality),
          }))}
        : {}),
    };
    if (joinedPath) await rm(joinedPath);
    const uploadStat = await stat(uploadPath);
    if (maxVideoBytes !== null && uploadStat.size >= maxVideoBytes)
      throw new Error(`导出视频超过 ${formatVideoLimitMb(maxVideoBytes)} 上限，未完成导出。`);
    if (options.material && encoding.frameRate > material.maxFps + 0.01) throw new Error('导出帧率超出目标平台要求。');
    if (options.material?.maxDurationSeconds !== undefined && encoding.durationSeconds > options.material.maxDurationSeconds + 0.25)
      throw new Error('导出时长超出目标平台要求。');

    const sourceTimeAt = (offset: number, end = false) => {
      const segment =
        sourceRecords.findLast((source) =>
          end
            ? joinedOffsets.get(source.id)! < offset
            : joinedOffsets.get(source.id)! <= offset,
        ) ?? sourceRecords[0];
      return videoTimeAt(segment, offset - joinedOffsets.get(segment.id)!, end);
    };
    const uploadSha256 =
      precomputedUploadSha256 ?? (await sha256File(uploadPath, { sizeBytes: uploadStat.size }));
    const metadata = {
      schemaVersion: 1,
      reportingChannel: material.channel,
      ...(options.plugins ? {plugins: options.plugins} : {}),
      offlineReferral,
      caseId,
      exportedAt: new Date().toISOString(),
      event: {
        time: evidenceEventTime.toISOString(),
        timeSource: 'during-evidence-frame',
        evidenceSpan: {
          startTime: frameRecords.find(frame => frame.role === 'before')!.capturedAt,
          endTime: frameRecords.find(frame => frame.role === 'after')!.capturedAt,
        },
        photoCapturedAt: input.originalPhotoTime ?? (photo.metadata as {capturedAt?:string} | null)?.capturedAt ?? eventTime.toISOString(),
        photoReferenceTime: eventTime.toISOString(),
        gps: exportGps ?? null,
        gpsSource: input.gpsSource ?? null,
        gpsUtcTime: null,
        gpsUtcTimeStatus: 'not-verified-omitted-from-exif',
        gpsRaw: input.gpsReview ?? exportGps ?? null,
        gpsCandidates: input.gpsCandidates ?? [],
        gpsForMap: exportGps ? wgs84ToGcj02(exportGps.latitude, exportGps.longitude) : null,
        ...(options.material && exportGps ? {platformCoordinateSystem: material.coordinates, gpsForPlatform:
          material.coordinates === 'BD-09'
            ? (() => { const gcj = wgs84ToGcj02(exportGps.latitude, exportGps.longitude); return gcj02ToBd09(gcj.latitude, gcj.longitude); })()
            : material.coordinates === 'GCJ-02' ? wgs84ToGcj02(exportGps.latitude, exportGps.longitude) : exportGps} : {}),
        fieldSources: input.fieldSources ?? null,
        timeZone,
        eventOffsetSeconds: duringDecoded.offsetSeconds,
        eventSourceVideoId: duringSource.id,
        ...fields,
        confirmation: { humanConfirmed: true, evidenceFramesConfirmed: true },
      },
      recognition: input.recognition ?? null,
      source: {
        retainedReviewSource: retainedReviewSource(video.metadata) ?? undefined,
        photoFileName: basename(photo.path),
        videoFileName: basename(video.path),
        videoSizeBytes: video.size,
        sha256: sourceHash,
        files: sourceRecords,
      },
      frames: frameRecords,
      upload: {
        file: 'upload.mp4',
        sha256: uploadSha256,
        startTime: sourceTimeAt(encoding.startOffsetSeconds),
        sourceDurationSeconds: uploadDuration,
        endTime: sourceTimeAt(
          encoding.startOffsetSeconds + encoding.durationSeconds,
          true,
        ),
        sourceSegments: sourceRecords.map((source) => ({
          clockSegments: source.clockSegments,
          sourceVideoId: source.id,
          startTime: source.startTime,
          joinedOffsetSeconds: joinedOffsets.get(source.id),
          durationSeconds: source.durationSeconds,
        })),
        actualSizeBytes: uploadStat.size,
        muteAudio: input.muteAudio ?? true,
        ...encoding,
      },
      verification: {
        jpegMetadataReadBack: process.env.EXIFTOOL_PATH
          ? 'ExifTool + built-in-exif-reader'
          : 'built-in-exif-reader',
        exiftoolAvailable: true,
        platformCompatibility: 'not-yet-tested',
      },
    };
    const summary: CaseSummarySnapshot = {
      eventTime: evidenceEventTime.toISOString(),
      timeZone,
      province: fields.province,
      city: fields.city,
      district: fields.district,
      road: fields.road,
      direction: fields.direction,
      nearbyIntersection: fields.nearbyIntersection,
      plate: fields.plate,
      violation: fields.violationType,
      violationCode: fields.violationCode,
      description: fields.description,
      upload: {
        file: 'upload.mp4',
        actualSizeBytes: uploadStat.size,
        durationSeconds: encoding.durationSeconds,
        muteAudio: input.muteAudio ?? true,
        hasAudio: encoding.hasAudio,
      },
    };
    await writeFile(
      join(temporaryPath, '举报信息.txt'),
      material.renderReport(summary, offlineReferral?.note),
      'utf8',
    );
    reportProgress(4, '保存案件清单');
    await writeFile(
      join(temporaryPath, 'metadata.json'),
      `${JSON.stringify(metadata, null, 2)}\n`,
      'utf8',
    );
    if (options.onBeforeRename) {
      await options.onBeforeRename(temporaryPath);
    }
    await Promise.all(
      preparedEntries.map(async ({ descriptor, prepared }) => {
        if (!prepared.copyIdentity) {
          throw new Error('原片副本身份校验缺失，请重新导出。');
        }
        const currentCopyIdentity = await readSourceIdentity(descriptor.originalPath);
        if (!sameFileIdentity(currentCopyIdentity, prepared.copyIdentity)) {
          throw new Error('原片副本在导出结束前发生异常变化，请重新导出。');
        }
      }),
    );
    await rename(temporaryPath, casePath);
    try {
      if (options.onAfterRename) {
        await options.onAfterRename(casePath);
      }
      await Promise.all(
        preparedEntries.map(async ({ descriptor, prepared }) => {
          const publishedIdentity = await readSourceIdentity(
            join(casePath, descriptor.originalName),
          );
          if (
            !prepared.copyIdentity ||
            !sameFileIdentity(publishedIdentity, prepared.copyIdentity)
          ) {
            throw new Error('原片副本在导出结束前发生异常变化，请重新导出。');
          }
        }),
      );
    } catch (error) {
      await rm(casePath, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }).catch(() => {});
      throw error;
    }
    await Promise.all(
      preparedEntries.map(async ({ descriptor, prepared }) => {
        await writeCachedSourceSha256(
          descriptor.sourceVideo.file.path,
          prepared.sourceIdentity,
          prepared.sha256,
        );
        await recordVerifiedSourceCopy(
          descriptor.sourceVideo.file.path,
          prepared.sourceIdentity,
          prepared.sha256,
          join(casePath, descriptor.originalName),
          prepared.copyIdentity,
        );
      }),
    );
    return {
      evidenceEventTime: evidenceEventTime.toISOString(),
      caseId,
      casePath,
      files: [
        ...sourceRecords.map((source) => source.file),
        'upload.mp4',
        '01_before.jpg',
        '02_during.jpg',
        '03_after.jpg',
        'metadata.json',
        '举报信息.txt',
        'source.sha256',
      ],
      uploadBytes: uploadStat.size,
      uploadSha256,
      sourceSha256: sourceHash,
      ...(options.plugins ? {plugins: options.plugins, reportingChannel: material.channel} : {}),
      timingsMs: { exportMaterialCopy, exportEvidence, exportVideo },
      warnings: [
        encoding.sizePolicy === 'targeted-original-copy'
          ? `选定范围保留原画质，实际大小 ${(uploadStat.size/1_000_000).toFixed(1)}MB；为保证首帧可解码，开始时间向前对齐关键帧。`
          : '选定范围原画质复制超过安全上限，已使用画质检查编码；before/during/after证据时刻保持在提交视频内。',
        maxVideoBytes !== null
          ? `导出视频小于 ${formatVideoLimitMb(maxVideoBytes)}。请播放实际文件核对车牌、标线和前后过程。`
          : '当前规则未限制视频体积。请播放实际文件核对车牌、标线和前后过程。',
        exportGps ? '照片时间和GPS已回读校验。' : '证据图拍摄时间已回读校验（未写入 GPS）。',
      ],
      summary,
    };
  } catch (error) {
    await Promise.allSettled(inFlightTasks);
    await rm(temporaryPath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch(() => {});
    throw error;
  } finally {
    if (externalVideoStagingDir) {
      await rm(externalVideoStagingDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }).catch(() => {});
    }
  }
}
