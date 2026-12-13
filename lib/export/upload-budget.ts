import type {ExportRange} from './selected-range.ts';

/**
 * Default decimal byte reference retained for standalone budget helpers;
 * platform-specific limits live on PlatformMaterial.maxBytes (e.g. Shenzhen Suishoupai = 150,000,000 bytes).
 */
export const EXPORT_MAX_BYTES = 150_000_000;
export const UPLOAD_TARGET_BYTES = EXPORT_MAX_BYTES;
export const UPLOAD_HARD_LIMIT_BYTES = EXPORT_MAX_BYTES;
export const UPLOAD_ORIGINAL_COPY_CEILING_BYTES = EXPORT_MAX_BYTES;
export const MAX_ALLOWED_VIDEO_BUDGET_BYTES = 10_000_000_000;

export function formatVideoLimitMb(bytes: number): string {
  const mb = bytes / 1_000_000;
  return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`;
}

export function originalCopyLimit(targetBytes: number): number {
  return targetBytes === UPLOAD_TARGET_BYTES
    ? UPLOAD_ORIGINAL_COPY_CEILING_BYTES
    : targetBytes;
}

export interface UploadBudgetSegment {
  offset: number;
  durationSeconds: number;
  sizeBytes: number;
}

export type UploadBudgetStatus =
  | 'original-copy'
  | 'quality-encode'
  | 'evidence-too-large';

export interface BudgetAwareRangeSuggestion {
  range: Pick<ExportRange, 'startSeconds' | 'endSeconds'>;
  estimatedBytes: number;
  minimumEstimatedBytes: number;
  status: UploadBudgetStatus;
}

/** Estimate the bytes covered by a timeline range using each source's average bitrate. */
export function estimateRangeBytes(
  startSeconds: number,
  endSeconds: number,
  segments: readonly UploadBudgetSegment[],
): number {
  if (
    !Number.isFinite(startSeconds) ||
    !Number.isFinite(endSeconds) ||
    endSeconds <= startSeconds
  )
    return Infinity;
  return segments.reduce((total, segment) => {
    if (
      !Number.isFinite(segment.offset) ||
      !Number.isFinite(segment.durationSeconds) ||
      segment.durationSeconds <= 0 ||
      !Number.isFinite(segment.sizeBytes) ||
      segment.sizeBytes < 0
    )
      return total;
    const overlap = Math.max(
      0,
      Math.min(endSeconds, segment.offset + segment.durationSeconds) -
        Math.max(startSeconds, segment.offset),
    );
    return total + (overlap * segment.sizeBytes) / segment.durationSeconds;
  }, 0);
}

function centeredRange(
  duration: number,
  evidenceStart: number,
  evidenceEnd: number,
  length: number,
) {
  const safeLength = Math.min(duration, Math.max(1 / 30, length));
  const latestStart = Math.max(0, duration - safeLength);
  let start = Math.max(
    0,
    Math.min(latestStart, (evidenceStart + evidenceEnd - safeLength) / 2),
  );
  if (start > evidenceStart) start = Math.max(0, evidenceStart);
  if (start + safeLength < evidenceEnd)
    start = Math.min(latestStart, evidenceEnd - safeLength);
  start = Math.max(0, Math.floor(start * 30) / 30);
  return {
    startSeconds: start,
    endSeconds: Math.min(duration, start + safeLength),
  };
}

/**
 * Select the longest evidence-containing default range whose original packet
 * copy is estimated to stay under the target. Pass `null` when the active
 * platform imposes no video byte limit.
 */
export function suggestBudgetAwareRange(
  duration: number,
  evidenceOffsets: readonly number[],
  segments: readonly UploadBudgetSegment[],
  targetBytes: number | null | undefined = UPLOAD_TARGET_BYTES,
  maxDurationSeconds?: number,
): BudgetAwareRangeSuggestion {
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    (targetBytes !== null && (!Number.isFinite(targetBytes) || targetBytes <= 0)) ||
    evidenceOffsets.some(
      (offset) => !Number.isFinite(offset) || offset < 0 || offset >= duration,
    )
  )
    throw new Error('视频范围或证据时刻无效。');

  const sorted = [...evidenceOffsets].sort((a, b) => a - b);
  const evidenceStart = sorted[0] ?? duration / 2;
  const evidenceEnd = Math.min(duration, (sorted.at(-1) ?? evidenceStart) + 1 / 30);
  const minimumEvidenceSpan = Math.min(duration, Math.max(1 / 30, evidenceEnd - evidenceStart));
  const durationCap =
    typeof maxDurationSeconds === 'number' && Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0
      ? Math.min(duration, Math.max(minimumEvidenceSpan, maxDurationSeconds))
      : duration;
  const initialLength = Math.min(
    durationCap,
    Math.max(30, evidenceEnd - evidenceStart + 1),
  );
  const initial = centeredRange(duration, evidenceStart, evidenceEnd, initialLength);
  const initialEstimate = estimateRangeBytes(
    initial.startSeconds,
    initial.endSeconds,
    segments,
  );
  if (targetBytes === null || initialEstimate <= targetBytes)
    return {
      range: initial,
      estimatedBytes: initialEstimate,
      minimumEstimatedBytes: initialEstimate,
      status: 'original-copy',
    };

  const minimumLength = Math.min(
    duration,
    Math.max(1 / 30, evidenceEnd - evidenceStart),
  );
  const minimum = centeredRange(
    duration,
    evidenceStart,
    evidenceEnd,
    minimumLength,
  );
  const minimumEstimate = estimateRangeBytes(
    minimum.startSeconds,
    minimum.endSeconds,
    segments,
  );
  if (minimumEstimate > targetBytes)
    return {
      range: minimum,
      estimatedBytes: minimumEstimate,
      minimumEstimatedBytes: minimumEstimate,
      status: 'evidence-too-large',
    };

  let best = minimum;
  let bestEstimate = minimumEstimate;
  let low = minimumLength;
  let high = initialLength;
  for (let step = 0; step < 32; step++) {
    const length = (low + high) / 2;
    const candidate = centeredRange(duration, evidenceStart, evidenceEnd, length);
    const estimate = estimateRangeBytes(
      candidate.startSeconds,
      candidate.endSeconds,
      segments,
    );
    if (estimate <= targetBytes) {
      best = candidate;
      bestEstimate = estimate;
      low = length;
    } else high = length;
  }
  return {
    range: best,
    estimatedBytes: bestEstimate,
    minimumEstimatedBytes: minimumEstimate,
    status: 'original-copy',
  };
}
