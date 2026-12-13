import { execFile } from 'node:child_process';
import { rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { probeUpload } from './upload-video.ts';
import { makeUploadVideo } from './upload-video.ts';
import { videoKeyframes } from './range-info.ts';
import { alignExportRange, ExportRangeEvidenceError } from './selected-range.ts';
import {
  formatVideoLimitMb,
  MAX_ALLOWED_VIDEO_BUDGET_BYTES,
  UPLOAD_HARD_LIMIT_BYTES,
  UPLOAD_TARGET_BYTES,
  originalCopyLimit,
} from './upload-budget.ts';
const run = (binary: string, args: string[]) =>
  new Promise<void>((resolve, reject) =>
    execFile(
      binary,
      args,
      { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, _out, err) =>
        error ? reject(Error(err || error.message)) : resolve(),
    ),
  );
export interface RangeVideoOptions {
  /** Temporary directory for two-pass logs and derived output. */
  workDirectory?: string;
  /** Platform video byte budget; pass `null` when the target platform imposes no size limit. */
  targetBytes?: number | null;
  /** Strict exclusive upper byte ceiling enforced by a platform rule, if any. */
  hardLimitBytes?: number | null;
  codec?: 'h264' | 'hevc';
  maxFps?: number;
  maxDurationSeconds?: number;
  minVideoBitrate1080p?: number;
  ssimFloor?: number;
  audioBitrate?: number;
  /** Frames that must remain present when the range is encoded. */
  qualityOffsets?: number[];
  /** Evidence offsets are protected from a user range that omits them. */
  requiredOffsets?: number[];
  onProgress?: (stage: string) => void;
}

/** Copy a selected range when it fits; otherwise use the quality-checked encoder. */
export async function makeRangeVideo(
  ffmpeg: string,
  source: string,
  destination: string,
  range: { startSeconds: number; endSeconds: number },
  muteAudio = false,
  options: RangeVideoOptions = {},
) {
  const media = await probeUpload(source);
  const keys = await videoKeyframes(source);
  const aligned = alignExportRange(
    range.startSeconds,
    range.endSeconds,
    keys,
    media.durationSeconds,
  );
  const length = aligned.endSeconds - aligned.startSeconds;
  const requiredOffsets = options.requiredOffsets ?? [];
  const qualityOffsets = options.qualityOffsets ?? requiredOffsets;
  const protectedOffsets = [...new Set([...requiredOffsets, ...qualityOffsets])];
  const missingOffset = protectedOffsets.find(
    (offset) =>
      !Number.isFinite(offset) ||
      offset < aligned.startSeconds - 0.001 ||
      offset >= aligned.endSeconds - 0.000001,
  );
  if (missingOffset !== undefined)
    throw new ExportRangeEvidenceError(`选定范围未包含必需时刻 ${Number.isFinite(missingOffset) ? missingOffset.toFixed(2) + ' 秒' : '（无效时间）'}。请核对事发时间和三张证据截图。`);

  const unbounded = options.targetBytes === null;
  const targetBytes = unbounded ? null : (options.targetBytes ?? UPLOAD_TARGET_BYTES);
  const hardLimitBytes = unbounded
    ? null
    : options.hardLimitBytes !== undefined
      ? options.hardLimitBytes
      : options.targetBytes === undefined
        ? UPLOAD_HARD_LIMIT_BYTES
        : options.targetBytes;
  if (
    targetBytes !== null &&
    (!Number.isSafeInteger(targetBytes) ||
      targetBytes < 100_000 ||
      targetBytes > MAX_ALLOWED_VIDEO_BUDGET_BYTES)
  )
    throw Error('视频大小预算无效。');

  // Always build this derived packet copy in a temporary sibling. If it misses
  // the budget, the encoder receives exactly the selected range as its source;
  // it cannot silently fall back to the full recording or trim user context.
  const selectedPath = `${destination}.selected-range.mp4`;
  try {
    await rm(selectedPath, {force: true});
    const sourceSize = (await stat(source)).size;
    const estimatedCopyBytes = media.durationSeconds > 0 ? (sourceSize * length) / media.durationSeconds : sourceSize;
    const copyCeiling = targetBytes === null ? Infinity : originalCopyLimit(targetBytes);
    const directCopyPlausible =
      (!options.codec || options.codec === media.codec) &&
      (options.maxFps === undefined || media.frameRate <= options.maxFps + 0.01) &&
      estimatedCopyBytes <= copyCeiling * 1.15;
    let selectedMedia: Awaited<ReturnType<typeof probeUpload>>;
    {
      await run(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-ss',
      aligned.startSeconds.toFixed(6),
      '-i',
      source,
      '-t',
      length.toFixed(6),
      '-map',
      '0:v:0',
      '-c:v',
      'copy',
      ...(muteAudio || !media.hasAudio
        ? ['-an']
        : ['-map', '0:a:0', '-c:a', 'copy']),
      ...(media.codec === 'hevc' ? ['-tag:v','hvc1'] : []),
      ...(directCopyPlausible ? ['-movflags', '+faststart'] : []),
      selectedPath,
      ]);
      const copiedBytes = (await stat(selectedPath)).size;
      const actual = selectedMedia = await probeUpload(selectedPath);
      const underLimit =
        copiedBytes <= copyCeiling &&
        (hardLimitBytes === null || copiedBytes < hardLimitBytes);
      const underDuration =
        options.maxDurationSeconds === undefined ||
        actual.durationSeconds <= options.maxDurationSeconds + 0.05;
      if (
        underLimit &&
        underDuration &&
        (!options.codec || options.codec === actual.codec) &&
        actual.codec === media.codec &&
        (options.maxFps === undefined || actual.frameRate <= options.maxFps + 0.01) &&
        actual.width === media.width &&
        actual.height === media.height &&
        Math.abs(actual.durationSeconds - length) <= 0.25 &&
        actual.hasAudio === (!muteAudio && media.hasAudio)
      ) {
        await rename(selectedPath, destination);
        return {
          ...actual,
          startOffsetSeconds: aligned.startSeconds,
          plannedDurationSeconds: length,
          requestedRange: range,
          alignedRange: aligned,
          encodingMode: 'selected-range-copy',
          contextShortened: length < media.durationSeconds,
          qualityVerified: false,
          targetBytes,
          hardLimitBytes,
          sizePolicy: 'targeted-original-copy',
          quality: {
            status: 'original-packets-preserved',
            humanLegibilityVerified: false,
          },
        };
      }
    }

    options.onProgress?.('正在按目标规格编码所选范围');
    const localOffsets = protectedOffsets.map(
      (offset) => offset - aligned.startSeconds,
    );
    const localQualityOffsets = qualityOffsets.map(
      (offset) => offset - aligned.startSeconds,
    );
    const protectedEnd = Math.min(
      selectedMedia.durationSeconds - 0.000001,
      Math.max(
        1 / 30,
        selectedMedia.durationSeconds - 1 / 30,
        ...localOffsets.map((offset) => offset + 0.000001),
        ...localQualityOffsets.map((offset) => offset + 0.000001),
      ),
    );
    if (protectedEnd <= 0)
      throw Error('选定范围没有足够时长保留证据画面。');
    const trimForDurationCeiling =
      typeof options.maxDurationSeconds === 'number' &&
      Number.isFinite(options.maxDurationSeconds) &&
      options.maxDurationSeconds > 0 &&
      selectedMedia.durationSeconds > options.maxDurationSeconds + 0.001 &&
      localOffsets.length > 0;
    const requiredRange = trimForDurationCeiling
      ? {
          startSeconds: Math.max(0, Math.min(...localOffsets)),
          endSeconds: Math.min(
            selectedMedia.durationSeconds - 0.000001,
            Math.max(...localOffsets, ...localQualityOffsets) + 0.000001,
          ),
        }
      : { startSeconds: 0, endSeconds: protectedEnd };
    const encodeBudget = targetBytes ?? Math.min(
      MAX_ALLOWED_VIDEO_BUDGET_BYTES,
      Math.max(50_000_000, Math.ceil((await stat(selectedPath)).size * 1.5)),
    );
    const encoded = await makeUploadVideo(
      ffmpeg,
      selectedPath,
      destination,
      options.workDirectory ?? dirname(destination),
      {
        muteAudio,
        codec: options.codec ?? (media.codec === 'hevc' ? 'hevc' : 'h264'),
        targetBytes: encodeBudget,
        hardLimitBytes,
        maxFps: options.maxFps,
        maxDurationSeconds: options.maxDurationSeconds,
        minVideoBitrate1080p: options.minVideoBitrate1080p,
        ssimFloor: options.ssimFloor,
        audioBitrate: options.audioBitrate,
        requiredRange,
        qualityOffsets: localQualityOffsets,
        onProgress: options.onProgress,
        preprobedMedia: selectedMedia,
      },
    );
    const encodedBytes = (await stat(destination)).size;
    if (hardLimitBytes !== null && encodedBytes >= hardLimitBytes)
      throw Error(`导出视频超过 ${formatVideoLimitMb(hardLimitBytes)} 上限，未完成导出。`);
    type QualityFrame = Record<string, unknown> & {
      requestedSourceOffset?: number;
      comparedSourceOffset?: number | null;
    };
    const shiftQuality = (quality: unknown) => {
      if (!quality || typeof quality !== 'object') return quality;
      const record = quality as Record<string, unknown>;
      const frames = Array.isArray(record.frames)
        ? record.frames.map((candidate) => {
            if (!candidate || typeof candidate !== 'object') return candidate;
            const frame = candidate as QualityFrame;
            return {
              ...frame,
              ...(Number.isFinite(frame.requestedSourceOffset)
                ? {
                    requestedSourceOffset:
                      frame.requestedSourceOffset! + aligned.startSeconds,
                  }
                : {}),
              ...(Number.isFinite(frame.comparedSourceOffset)
                ? {
                    comparedSourceOffset:
                      frame.comparedSourceOffset! + aligned.startSeconds,
                  }
                : {}),
            };
          })
        : record.frames;
      return {...record, frames};
    };
    type QualityAttempt = {
      startOffsetSeconds: number;
      durationSeconds: number;
      quality: unknown;
    };
    return {
      ...encoded,
      startOffsetSeconds: aligned.startSeconds + encoded.startOffsetSeconds,
      requestedRange: range,
      alignedRange: aligned,
      quality: shiftQuality(encoded.quality),
      qualityAttempts: encoded.qualityAttempts?.map((attempt: QualityAttempt) => ({
        ...attempt,
        startOffsetSeconds: aligned.startSeconds + attempt.startOffsetSeconds,
        quality: shiftQuality(attempt.quality),
      })),
      targetBytes,
      hardLimitBytes,
      sizePolicy: 'quality-checked-encoding',
    };
  } finally {
    await rm(selectedPath, {force: true});
  }
}
