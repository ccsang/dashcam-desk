import type { PlateCandidate } from './event-analyzer.ts';
import { conflictingPlateReadings } from './plate-conflicts.ts';

export const normalizedPlateText = (text: string) =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[·•.。\s:_-]/gu, '');

const sourceMoment = (p: PlateCandidate) =>
  p.sourceVideoId &&
  p.sourceFingerprint &&
  p.frameOffsetSeconds !== null &&
  Number.isFinite(p.frameOffsetSeconds) &&
  p.frameOffsetSeconds >= 0
    ? JSON.stringify([
        p.sourceVideoId,
        p.sourceFingerprint,
        p.frameOffsetSeconds,
      ])
    : null;

/** Rank suggestions by independent scan moments; additional crops do not elect a target. */
export function rankedPlateChoices(candidates: readonly PlateCandidate[]) {
  const groups = new Map<string, PlateCandidate[]>();
  for (const candidate of candidates) {
    const key = normalizedPlateText(candidate.text);
    if (key) groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const scan = group.filter((p) => p.samplingOrigin !== 'refinement');
      const moments = new Set(scan.map(sourceMoment).filter(Boolean));
      const conflicting = group.some(
        (p) => conflictingPlateReadings(p, candidates).length > 0,
      );
      const inferred = group.every((p) => p.inferredPrefix);
      const candidate = [...group].sort(
        (a, b) =>
          Number(conflictingPlateReadings(a, candidates).length > 0) -
            Number(conflictingPlateReadings(b, candidates).length > 0) ||
          Number(a.inferredPrefix) - Number(b.inferredPrefix) ||
          b.confidence - a.confidence,
      )[0];
      return {
        key,
        candidate,
        candidates: group,
        count: moments.size,
        conflicting,
        inferred,
        score:
          Math.log1p(moments.size) * 2 +
          Math.max(0, ...scan.map((p) => p.confidence)) -
          (inferred ? 2 : 0) -
          (conflicting ? 0.4 : 0),
      };
    })
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}
