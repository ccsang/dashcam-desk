import { execFile } from 'node:child_process';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { probeUpload } from './upload-video.ts';
import { makeUploadVideo } from './upload-video.ts';
import { videoKeyframes } from './range-info.ts';
import { alignExportRange, ExportRangeEvidenceError } from './selected-range.ts';
import { streamCopyAndHash } from './source-material.ts';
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
  /** Optional local fast-SSD staging directory used when destination is on a slower external volume. */
  stagingDirectory?: string;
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

async function finalizeStagedOutput(
  stagedPath: string,
  destination: string,
  crossVolumeStaging: boolean,
): Promise<string | undefined> {
  if (!crossVolumeStaging) {
    await rename(stagedPath, destination);
    return undefined;
  }
  const { sourceSha256 } = await streamCopyAndHash(stagedPath, destination);
  return sourceSha256;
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

  // Always build this derived packet copy in a temporary sibling (or fast local SSD staging dir
  // when exporting to a slow external disk so +faststart and two-pass temp writes avoid external I/O).
  const crossVolumeStaging = Boolean(options.stagingDirectory);
  const selectedPath = crossVolumeStaging
    ? join(options.stagingDirectory!, 'upload.selected-range.mp4')
    : `${destination}.selected-range.mp4`;
  const stagedEncodePath = crossVolumeStaging
    ? join(options.stagingDirectory!, 'upload.encoded.mp4')
    : destination;
  try {
    await rm(selectedPath, {force: true});
    if (crossVolumeStaging) await rm(stagedEncodePath, {force: true});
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
        const outputSha256 = await finalizeStagedOutput(selectedPath, destination, crossVolumeStaging);
        return {
          ...actual,
          ...(outputSha256 ? { outputSha256 } : {}),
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
      stagedEncodePath,
      options.stagingDirectory ?? options.workDirectory ?? dirname(destination),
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
    const encodedBytes = (await stat(stagedEncodePath)).size;
    if (hardLimitBytes !== null && encodedBytes >= hardLimitBytes)
      throw Error(`导出视频超过 ${formatVideoLimitMb(hardLimitBytes)} 上限，未完成导出。`);
    const outputSha256 = crossVolumeStaging
      ? await finalizeStagedOutput(stagedEncodePath, destination, true)
      : undefined;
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
      ...(outputSha256 ? { outputSha256 } : {}),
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
    if (crossVolumeStaging) await rm(stagedEncodePath, {force: true});
  }
}

export interface ConcatSegmentInput {
  path: string;
  durationSeconds: number;
  sizeBytes: number;
}

function escapeConcatPath(filePath: string): string {
  return filePath.replaceAll("'", "'\\''");
}

/**
 * Direct multi-segment concat+trim via ffmpeg concat demuxer without writing a full
 * intermediate `.joined.mp4`. Returns null if segments have incompatible parameters
 * or if the direct trim misses tolerances, allowing callers to fall back safely.
 */
export async function makeMultiSegmentRangeVideo(
  ffmpeg: string,
  segments: readonly ConcatSegmentInput[],
  destination: string,
  range: { startSeconds: number; endSeconds: number },
  muteAudio = false,
  options: RangeVideoOptions = {},
): Promise<Awaited<ReturnType<typeof makeRangeVideo>> | null> {
  if (segments.length < 2) return null;
  const mediaList = await Promise.all(segments.map((seg) => probeUpload(seg.path)));
  const first = mediaList[0];
  if (
    mediaList.some(
      (m) =>
        m.codec !== first.codec ||
        m.width !== first.width ||
        m.height !== first.height ||
        Math.abs(m.frameRate - first.frameRate) > 0.05 ||
        m.hasAudio !== first.hasAudio,
    )
  ) {
    return null;
  }
  const keyLists = await Promise.all(segments.map((seg) => videoKeyframes(seg.path)));
  const joinedKeys: number[] = [];
  let totalDuration = 0;
  let totalSize = 0;
  for (let i = 0; i < segments.length; i++) {
    const keys = keyLists[i];
    if (!keys.length || Math.abs(keys[0] ?? Infinity) > 0.05) return null;
    for (const key of keys) {
      joinedKeys.push(totalDuration + key);
    }
    totalDuration += mediaList[i].durationSeconds;
    totalSize += segments[i].sizeBytes;
  }

  const aligned = alignExportRange(range.startSeconds, range.endSeconds, joinedKeys, totalDuration);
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
  if (missingOffset !== undefined) {
    throw new ExportRangeEvidenceError(
      `选定范围未包含必需时刻 ${Number.isFinite(missingOffset) ? missingOffset.toFixed(2) + ' 秒' : '（无效时间）'}。请核对事发时间和三张证据截图。`,
    );
  }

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
  ) {
    throw Error('视频大小预算无效。');
  }

  const crossVolumeStaging = Boolean(options.stagingDirectory);
  const workDir = options.stagingDirectory ?? options.workDirectory ?? dirname(destination);
  const concatListPath = join(workDir, `.concat-direct-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.txt`);
  const selectedPath = crossVolumeStaging
    ? join(options.stagingDirectory!, 'upload.concat-range.mp4')
    : `${destination}.selected-range.mp4`;
  const stagedEncodePath = crossVolumeStaging
    ? join(options.stagingDirectory!, 'upload.concat-encoded.mp4')
    : destination;

  try {
    await rm(selectedPath, { force: true });
    if (crossVolumeStaging) await rm(stagedEncodePath, { force: true });
    const rangeEndInSub = aligned.startSeconds + length;
    const concatLines: string[] = [];
    let segCursor = 0;
    for (let idx = 0; idx < segments.length; idx++) {
      const segDur = mediaList[idx].durationSeconds;
      const segStart = segCursor;
      const segEnd = segCursor + segDur;
      segCursor = segEnd;
      if (segEnd <= aligned.startSeconds + 0.000001 || segStart >= rangeEndInSub - 0.000001) {
        continue;
      }
      concatLines.push(`file '${escapeConcatPath(segments[idx].path)}'`);
      const localIn = Math.max(0, aligned.startSeconds - segStart);
      const localOut = Math.min(segDur, rangeEndInSub - segStart);
      if (localIn > 0.0001) {
        concatLines.push(`inpoint ${localIn.toFixed(6)}`);
      }
      if (localOut < segDur - 0.0001) {
        concatLines.push(`outpoint ${localOut.toFixed(6)}`);
      }
    }
    if (!concatLines.length) return null;
    await writeFile(concatListPath, `${concatLines.join('\n')}\n`, 'utf8');

    const estimatedCopyBytes = totalDuration > 0 ? (totalSize * length) / totalDuration : totalSize;
    const copyCeiling = targetBytes === null ? Infinity : originalCopyLimit(targetBytes);
    const directCopyPlausible =
      (!options.codec || options.codec === first.codec) &&
      (options.maxFps === undefined || first.frameRate <= options.maxFps + 0.01) &&
      estimatedCopyBytes <= copyCeiling * 1.15;

    await run(ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatListPath,
      '-t',
      length.toFixed(6),
      '-map',
      '0:v:0',
      '-c:v',
      'copy',
      ...(muteAudio || !first.hasAudio ? ['-an'] : ['-map', '0:a:0', '-c:a', 'copy']),
      ...(first.codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
      ...(directCopyPlausible ? ['-movflags', '+faststart'] : []),
      selectedPath,
    ]);

    const copiedBytes = (await stat(selectedPath)).size;
    const actual = await probeUpload(selectedPath);
    if (Math.abs(actual.durationSeconds - length) > 0.25) {
      // Fallback to legacy full concat if demuxer seek drifted beyond tolerance.
      return null;
    }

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
      actual.codec === first.codec &&
      (options.maxFps === undefined || actual.frameRate <= options.maxFps + 0.01) &&
      actual.width === first.width &&
      actual.height === first.height &&
      actual.hasAudio === (!muteAudio && first.hasAudio)
    ) {
      const outputSha256 = await finalizeStagedOutput(selectedPath, destination, crossVolumeStaging);
      return {
        ...actual,
        ...(outputSha256 ? { outputSha256 } : {}),
        startOffsetSeconds: aligned.startSeconds,
        plannedDurationSeconds: length,
        requestedRange: range,
        alignedRange: aligned,
        encodingMode: 'selected-range-copy',
        contextShortened: length < totalDuration,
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

    // Re-encode directly from the trimmed range slice (still avoids creating a full .joined.mp4!).
    options.onProgress?.('正在按目标规格编码所选范围');
    const localOffsets = protectedOffsets.map((offset) => offset - aligned.startSeconds);
    const localQualityOffsets = qualityOffsets.map((offset) => offset - aligned.startSeconds);
    const protectedEnd = Math.min(
      actual.durationSeconds - 0.000001,
      Math.max(
        1 / 30,
        actual.durationSeconds - 1 / 30,
        ...localOffsets.map((offset) => offset + 0.000001),
        ...localQualityOffsets.map((offset) => offset + 0.000001),
      ),
    );
    if (protectedEnd <= 0) return null;
    const trimForDurationCeiling =
      typeof options.maxDurationSeconds === 'number' &&
      Number.isFinite(options.maxDurationSeconds) &&
      options.maxDurationSeconds > 0 &&
      actual.durationSeconds > options.maxDurationSeconds + 0.001 &&
      localOffsets.length > 0;
    const requiredRange = trimForDurationCeiling
      ? {
          startSeconds: Math.max(0, Math.min(...localOffsets)),
          endSeconds: Math.min(
            actual.durationSeconds - 0.000001,
            Math.max(...localOffsets, ...localQualityOffsets) + 0.000001,
          ),
        }
      : { startSeconds: 0, endSeconds: protectedEnd };
    const encodeBudget = targetBytes ?? Math.min(
      MAX_ALLOWED_VIDEO_BUDGET_BYTES,
      Math.max(50_000_000, Math.ceil(copiedBytes * 1.5)),
    );
    const encoded = await makeUploadVideo(
      ffmpeg,
      selectedPath,
      stagedEncodePath,
      workDir,
      {
        muteAudio,
        codec: options.codec ?? (first.codec === 'hevc' ? 'hevc' : 'h264'),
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
        preprobedMedia: actual,
      },
    );
    const encodedBytes = (await stat(stagedEncodePath)).size;
    if (hardLimitBytes !== null && encodedBytes >= hardLimitBytes) {
      throw Error(`导出视频超过 ${formatVideoLimitMb(hardLimitBytes)} 上限，未完成导出。`);
    }
    const outputSha256 = crossVolumeStaging
      ? await finalizeStagedOutput(stagedEncodePath, destination, true)
      : undefined;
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
                ? { requestedSourceOffset: frame.requestedSourceOffset! + aligned.startSeconds }
                : {}),
              ...(Number.isFinite(frame.comparedSourceOffset)
                ? { comparedSourceOffset: frame.comparedSourceOffset! + aligned.startSeconds }
                : {}),
            };
          })
        : record.frames;
      return { ...record, frames };
    };
    type QualityAttempt = {
      startOffsetSeconds: number;
      durationSeconds: number;
      quality: unknown;
    };
    return {
      ...encoded,
      ...(outputSha256 ? { outputSha256 } : {}),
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
  } catch (error) {
    if (error instanceof ExportRangeEvidenceError) throw error;
    return null;
  } finally {
    await rm(concatListPath, { force: true }).catch(() => {});
    await rm(selectedPath, { force: true }).catch(() => {});
    if (crossVolumeStaging) await rm(stagedEncodePath, { force: true }).catch(() => {});
  }
}
