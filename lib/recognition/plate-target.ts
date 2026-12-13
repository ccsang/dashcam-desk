import type { PlateCandidate } from './event-analyzer.ts';
import { normalizedPlateText, rankedPlateChoices } from './plate-choices.ts';

export type PlateTarget = Pick<
  PlateCandidate,
  'sourceVideoId' | 'sourceFingerprint' | 'frameOffsetSeconds' | 'bbox'
>;

export function plateTargetKey(target: PlateTarget): string {
  return JSON.stringify([
    target.sourceVideoId,
    target.sourceFingerprint,
    target.frameOffsetSeconds,
    ...['x', 'y', 'width', 'height'].map((key) =>
      Math.round(target.bbox[key as keyof typeof target.bbox] * 1e6),
    ),
  ]);
}

export function samePlateMoment(a: PlateTarget, b: PlateTarget): boolean {
  return Boolean(
    a.sourceVideoId &&
    a.sourceFingerprint &&
    a.sourceVideoId === b.sourceVideoId &&
    a.sourceFingerprint === b.sourceFingerprint &&
    a.frameOffsetSeconds !== null &&
    b.frameOffsetSeconds !== null &&
    Number.isFinite(a.frameOffsetSeconds) &&
    Number.isFinite(b.frameOffsetSeconds) &&
    Math.abs(a.frameOffsetSeconds - b.frameOffsetSeconds) < 0.0001,
  );
}

/** Same source pixels only. This never associates different cars across time. */
export function atPlateTarget(
  candidate: PlateTarget,
  target: PlateTarget,
): boolean {
  if (!samePlateMoment(candidate, target)) return false;
  const a = candidate.bbox,
    b = target.bbox;
  if (
    ![a, b].every(
      (box) =>
        Object.values(box).every(Number.isFinite) &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.width > 0 &&
        box.height > 0 &&
        box.x + box.width <= 1.000001 &&
        box.y + box.height <= 1.000001,
    )
  )
    return false;
  const intersection =
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return intersection / Math.min(a.width * a.height, b.width * b.height) >= 0.7;
}

/** Same-moment nearby detections of identical normalized plate text (e.g., full-frame vs crop jitter). */
function samePlateDetection(a: PlateCandidate, b: PlateCandidate): boolean {
  if (!samePlateMoment(a, b)) return false;
  if (normalizedPlateText(a.text) !== normalizedPlateText(b.text)) return false;
  const boxA = a.bbox,
    boxB = b.bbox;
  if (!validBox(boxA) || !validBox(boxB)) return false;
  const intersection =
    Math.max(0, Math.min(boxA.x + boxA.width, boxB.x + boxB.width) - Math.max(boxA.x, boxB.x)) *
    Math.max(0, Math.min(boxA.y + boxA.height, boxB.y + boxB.height) - Math.max(boxA.y, boxB.y));
  if (intersection / Math.min(boxA.width * boxA.height, boxB.width * boxB.height) >= 0.35) {
    return true;
  }
  const cxA = boxA.x + boxA.width / 2,
    cyA = boxA.y + boxA.height / 2;
  const cxB = boxB.x + boxB.width / 2,
    cyB = boxB.y + boxB.height / 2;
  return (
    Math.abs(cxA - cxB) <= Math.max(boxA.width, boxB.width) * 0.75 &&
    Math.abs(cyA - cyB) <= Math.max(boxA.height, boxB.height) * 1.0
  );
}

function validBox(box: PlateTarget['bbox']): boolean {
  return (
    Object.values(box).every(Number.isFinite) &&
    box.x >= 0 &&
    box.y >= 0 &&
    box.width > 0 &&
    box.height > 0 &&
    box.x + box.width <= 1.000001 &&
    box.y + box.height <= 1.000001
  );
}

function sameSourceSlot(a: PlateTarget, b: PlateTarget): boolean {
  if (a.frameOffsetSeconds === null && b.frameOffsetSeconds === null) return true;
  return samePlateMoment(a, b);
}

/** Group alternate reads of the same pixels, while retaining independent scan support.
 * Equal primary readings may share a card across moments; same-frame positions stay separate.
 * This is a suggestion list, never vehicle tracking or an automatic plate decision.
 */
export function plateChoiceCards(
  candidates: readonly PlateCandidate[],
  _selectedPlate: string,
  target?: PlateTarget | null,
) {
  const ranked = rankedPlateChoices(candidates);
  const global = new Map(ranked.map((choice) => [choice.key, choice]));
  const remaining = new Set(candidates);
  type Choice = (typeof ranked)[number];
  const cards: Array<{
    key: string;
    primary: Choice;
    alternatives: Choice[];
    targeted: boolean;
  }> = [];
  const covered = new Map<string, PlateTarget[]>();
  const add = (
    seed: PlateCandidate,
    targeted: boolean,
    stableKey = plateTargetKey(seed),
  ) => {
    const local = candidates.filter(
      (item) =>
        remaining.has(item) &&
        (atPlateTarget(item, seed) ||
          (!targeted && samePlateDetection(item, seed)) ||
          item === seed),
    );
    if (!local.length) return;
    for (const item of local) remaining.delete(item);
    const choices = rankedPlateChoices(local)
      .map((choice) => ({
        ...choice,
        count: global.get(choice.key)!.count,
        score: global.get(choice.key)!.score,
      }))
      .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    // Selection changes the checked radio, never its DOM ordering.
    const primary = choices[0];
    const duplicate =
      !targeted &&
      cards.find(
        (card) =>
          card.primary.key === primary.key &&
          covered
            .get(card.key)!
            .every((moment) => !sameSourceSlot(moment, seed)),
      );
    if (duplicate) {
      covered.get(duplicate.key)!.push(seed);
      for (const incoming of choices) {
        const existing = [duplicate.primary, ...duplicate.alternatives].find(
          (item) => item.key === incoming.key,
        );
        if (existing) {
          existing.candidates.push(...incoming.candidates);
        } else {
          duplicate.alternatives.push(incoming);
        }
      }
      duplicate.alternatives.sort(
        (a, b) => b.score - a.score || a.key.localeCompare(b.key),
      );
      return;
    }
    covered.set(stableKey, [seed]);
    cards.push({
      key: stableKey,
      primary,
      alternatives: choices.filter((item) => item.key !== primary.key),
      targeted,
    });
  };
  if (target) {
    const nearby = rankedPlateChoices(
      candidates.filter((item) => atPlateTarget(item, target)),
    );
    const seed = nearby[0]?.candidate;
    if (seed) add(seed, true, plateTargetKey(target));
  }
  for (const choice of ranked) {
    for (const candidate of [choice.candidate, ...choice.candidates])
      if (remaining.has(candidate)) add(candidate, false);
  }
  return cards;
}
