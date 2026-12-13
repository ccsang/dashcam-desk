/** Resolve the source frame presentation timestamp currently displayed at `current`. */
export function displayedFrameTime(
  offsets: readonly number[],
  current: number,
): number | null {
  if (!offsets.length || !Number.isFinite(current) || current < 0) return null;
  const index = offsets.findLastIndex((time) => time <= current + 0.000001);
  return index >= 0 ? offsets[index] : offsets[0];
}

/** Use presentation timestamps, including variable-rate footage, rather than assuming 30 fps. */
export function adjacentFrameTime(
  offsets: number[],
  current: number,
  direction: -1 | 1,
  duration: number,
): number | null {
  if (!offsets.length || !Number.isFinite(current) || duration <= 0)
    return null;
  const index = offsets.findLastIndex((time) => time <= current + 0.000001);
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= offsets.length) return null;
  const start = offsets[targetIndex];
  const end = Math.min(duration, offsets[targetIndex + 1] ?? duration);
  if (start < 0 || end <= start) return null;
  return start + Math.min(0.001, (end - start) / 4);
}
