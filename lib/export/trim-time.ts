/** Accept seconds or mm:ss[.fraction], without silently normalizing malformed edits. */
export function parseTrimTime(input: string): number | null {
  const text = input.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const value = Number(text);
    return Number.isFinite(value) ? value : null;
  }
  const match = /^(\d+):([0-5]?\d(?:\.\d+)?)$/.exec(text);
  if (!match) return null;
  const value = Number(match[1]) * 60 + Number(match[2]);
  return Number.isFinite(value) ? value : null;
}

export function formatTrimTime(seconds: number, digits = 1): string {
  const scale = 10 ** digits;
  const ticks = Math.round(Math.max(0, seconds) * scale);
  const minutes = Math.floor(ticks / (60 * scale));
  const remainder = (ticks % (60 * scale)) / scale;
  return `${String(minutes).padStart(2, '0')}:${remainder.toFixed(digits).padStart(digits ? 3 + digits : 2, '0')}`;
}
