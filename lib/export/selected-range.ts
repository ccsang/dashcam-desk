export interface ExportRange {
  startSeconds: number;
  endSeconds: number;
  sourceVideoIds: string[];
}
export class ExportRangeEvidenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportRangeEvidenceError';
  }
}
/** Preserve a saved trim when verified neighboring sources expand the timeline. */
export function rebaseExportRange(range: ExportRange | null, sources: readonly {id: string; durationSeconds: number}[]): ExportRange | null {
  if (!range || !range.sourceVideoIds.length) return null;
  const first = sources.findIndex(source => source.id === range.sourceVideoIds[0]);
  const oldSources = sources.slice(first, first + range.sourceVideoIds.length);
  if (first < 0 || oldSources.map(source => source.id).join('|') !== range.sourceVideoIds.join('|')) return null;
  const oldDuration = oldSources.reduce((total, source) => total + source.durationSeconds, 0);
  if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds) || range.startSeconds < 0 || range.endSeconds <= range.startSeconds || range.endSeconds > oldDuration + 0.001) return null;
  const shift = sources.slice(0, first).reduce((total, source) => total + source.durationSeconds, 0);
  return {...range, startSeconds: range.startSeconds + shift, endSeconds: range.endSeconds + shift, sourceVideoIds: sources.map(source => source.id)};
}
/**
 * Trim unused leading/trailing segments from a multi-segment export range while preserving
 * every segment touched by the selected range (with a keyframe-alignment lead buffer)
 * or required by evidence frames / primary video.
 */
export function narrowExportRangeToUsedSources(
  range: ExportRange | undefined,
  sources: readonly { id: string; durationSeconds: number }[],
  requiredVideoIds: readonly string[],
  keyframeLeadSeconds = 2,
): ExportRange | undefined {
  if (!range || !range.sourceVideoIds.length || sources.length <= 1) return range;
  const sourceMap = new Map(sources.map((s) => [s.id, s]));
  const ordered = range.sourceVideoIds
    .map((id) => sourceMap.get(id))
    .filter((s): s is { id: string; durationSeconds: number } => Boolean(s));
  if (ordered.length !== range.sourceVideoIds.length || ordered.length <= 1) return range;

  const requiredSet = new Set(requiredVideoIds);
  const effectiveStart = Math.max(0, range.startSeconds - keyframeLeadSeconds);
  const effectiveEnd = range.endSeconds;
  let offset = 0;
  let minIdx = ordered.length;
  let maxIdx = -1;
  const starts: number[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const segStart = offset;
    const segEnd = offset + ordered[i].durationSeconds;
    starts.push(segStart);
    const touchedByRange = segEnd > effectiveStart + 0.001 && segStart < effectiveEnd - 0.001;
    if (touchedByRange || requiredSet.has(ordered[i].id)) {
      if (i < minIdx) minIdx = i;
      if (i > maxIdx) maxIdx = i;
    }
    offset = segEnd;
  }
  if (minIdx > maxIdx || (minIdx === 0 && maxIdx === ordered.length - 1)) return range;

  const shift = starts[minIdx];
  const kept = ordered.slice(minIdx, maxIdx + 1);
  const keptDuration = kept.reduce((sum, s) => sum + s.durationSeconds, 0);
  const nextStart = Math.max(0, range.startSeconds - shift);
  const nextEnd = Math.min(keptDuration, range.endSeconds - shift);
  if (nextEnd <= nextStart) return range;
  return {
    startSeconds: nextStart,
    endSeconds: nextEnd,
    sourceVideoIds: kept.map((s) => s.id),
  };
}
export function validateExportRange(
  range: ExportRange,
  duration: number,
  ids: string[],
) {
  if (
    !range ||
    !Number.isFinite(range.startSeconds) ||
    !Number.isFinite(range.endSeconds) ||
    range.startSeconds < 0 ||
    range.endSeconds <= range.startSeconds ||
    range.endSeconds > duration + 0.001 ||
    !Array.isArray(range.sourceVideoIds) ||
    range.sourceVideoIds.join('|') !== ids.join('|')
  )
    throw Error('导出范围无效或源片段已变化，请重新选择范围。');
}
export function defaultExportRange(duration: number, offsets: number[]) {
  const first = Math.min(...offsets),
    last = Math.max(...offsets);
  const length = Math.min(duration, Math.max(30, last - first + 1));
  const start = Math.max(
    0,
    Math.min(duration - length, (first + last - length) / 2),
  );
  return {
    startSeconds: Math.floor(start * 30) / 30,
    endSeconds: Math.min(duration, Math.floor(start * 30) / 30 + length),
  };
}
export function alignExportRange(
  start: number,
  end: number,
  keys: number[],
  duration: number,
) {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end <= start ||
    end > duration + 0.001
  )
    throw Error('请选择有效的起止范围。');
  return {
    startSeconds: keys.filter((k) => k <= start + 0.00001).at(-1) ?? 0,
    endSeconds: Math.min(duration, Math.ceil(end * 30) / 30),
  };
}
