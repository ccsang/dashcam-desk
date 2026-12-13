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
