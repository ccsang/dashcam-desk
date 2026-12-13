import {trackTarget, trackCovers, type TargetTrack} from './target-track.ts';
import type {TargetAnchor} from './cloud-judgment.ts';
export type IdentityAnchor = TargetAnchor & {confidence: number; unambiguous: boolean};
const normalize = (s: string) => s.toUpperCase().replace(/[·•.。\s:_-]/gu, '');
/** Two distinct OCR frames are required; duplicate passes over one image do not count. */
export function reacquisitionPairs(target: TargetAnchor, candidates: readonly IdentityAnchor[], start: number, end: number): Array<[IdentityAnchor, IdentityAnchor]> {
  const valid = candidates.filter(c => normalize(c.plate) === normalize(target.plate)
    && c.videoId === target.videoId && c.fingerprint === target.fingerprint && c.unambiguous
    && Number.isFinite(c.confidence) && c.confidence >= .9 && c.confidence <= 1
    && c.offsetSeconds >= start && c.offsetSeconds < end
    && Object.values(c.bbox).every(Number.isFinite) && c.bbox.width > 0 && c.bbox.height > 0
    && c.bbox.x >= 0 && c.bbox.y >= 0 && c.bbox.x + c.bbox.width <= 1 && c.bbox.y + c.bbox.height <= 1)
    .sort((a, b) => a.offsetSeconds - b.offsetSeconds);
  const pairs: Array<[IdentityAnchor, IdentityAnchor]> = [];
  for (const a of valid) {
    const b = valid.find(b => b.offsetSeconds - a.offsetSeconds >= .3 && b.offsetSeconds - a.offsetSeconds <= 3);
    if (b) pairs.push([a, b]);
  }
  return pairs;
}
export function anchorMatchesTrack(track: TargetTrack, anchor: TargetAnchor): boolean {
  const sample = track.samples.find(s => Math.abs(s.seconds - anchor.offsetSeconds) <= .12 && s.state !== 'uncertain' && s.box);
  if (!sample?.box) return false;
  const a = anchor.bbox, b = sample.box;
  // Plate center must fall inside the locally tracked rear region.
  return a.x + a.width / 2 >= b.x && a.x + a.width / 2 <= b.x + b.width
    && a.y + a.height / 2 >= b.y && a.y + a.height / 2 <= b.y + b.height;
}
export function mergeReacquiredTrack(base: TargetTrack, next: TargetTrack, first: IdentityAnchor, second: IdentityAnchor): TargetTrack {
  if (!trackCovers(next, first.offsetSeconds, second.offsetSeconds) || !anchorMatchesTrack(next, second)) return base;
  const segment = (base.reacquisitions?.length ?? 0) + 1;
  // Do not backfill the occlusion with the new track's backwards predictions.
  const samples = base.samples.map(s => {
    if (s.state !== 'uncertain' || s.seconds < first.offsetSeconds - .05) return s;
    const n = next.samples.find(n => Math.abs(n.seconds - s.seconds) < .05 && n.state !== 'uncertain');
    return n ? {...n, seconds: s.seconds, segment, reason: 'plate-reidentified'} : s;
  });
  if (!samples.some(s => s.segment === segment)) return base;
  return {...base, revision: 3, samples, reacquisitions: [...(base.reacquisitions ?? []), {segment, anchorSeconds: first.offsetSeconds, confirmedSeconds: second.offsetSeconds}]};
}
/** Refresh a feature cohort only where independent tracks overlap with consistent geometry. */
export function extendOverlappingTrack(base: TargetTrack, next: TargetTrack, first: IdentityAnchor, second: IdentityAnchor): TargetTrack {
  if (!anchorMatchesTrack(base, first) || !anchorMatchesTrack(next, second)
    || !trackCovers(next, first.offsetSeconds, second.offsetSeconds)) return base;
  const overlap = base.samples.filter(s => s.seconds >= first.offsetSeconds && s.seconds <= second.offsetSeconds && s.state !== 'uncertain');
  if (overlap.length < 4 || overlap.at(-1)!.seconds - overlap[0].seconds < .3) return base;
  const end = overlap.at(-1)!;
  if (!trackCovers(base, first.offsetSeconds, end.seconds)) return base;
  const agrees = overlap.every(s => {
    const n = next.samples.find(n => Math.abs(n.seconds - s.seconds) < .05 && n.state !== 'uncertain');
    if (!s.box || !n?.box) return false;
    const a=s.box,b=n.box;
    const intersection=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
    return intersection/(a.width*a.height+b.width*b.height-intersection)>=.4;
  });
  if (!agrees) return base;
  let extended = false;
  const samples = base.samples.map(s => {
    if(s.state!=='uncertain'||s.seconds<=end.seconds) return s;
    const n=next.samples.find(n=>Math.abs(n.seconds-s.seconds)<.05&&n.state!=='uncertain');
    if(!n||!trackCovers(next,end.seconds,n.seconds))return s;
    extended=true;return {...n,seconds:s.seconds,segment:end.segment,reason:'verified-overlap-refresh'};
  });
  return extended?{...base,revision:4,samples}:base;
}
export async function trackWithReacquisition(source: string, target: TargetAnchor, start: number, duration: number, candidates: readonly IdentityAnchor[] = [], initial?:TargetTrack): Promise<TargetTrack> {
  let result = initial ?? await trackTarget(source, target, start, duration);
  let attempts = 0;
  for (const [a, b] of reacquisitionPairs(target, candidates, target.offsetSeconds + .3, start + duration)) {
    if (trackCovers(result, a.offsetSeconds, b.offsetSeconds)) continue;
    if (attempts++ >= 3) break;
    const next = await trackTarget(source, a, start, duration);
    if(anchorMatchesTrack(result,a))result=extendOverlappingTrack(result,next,a,b);
    else result = mergeReacquiredTrack(result, next, a, b);
  }
  return result;
}
