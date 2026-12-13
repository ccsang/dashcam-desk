import {execFile} from 'node:child_process';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import type {TargetAnchor} from './cloud-judgment.ts';

export interface TargetTrack {
  method: 'anchored-optical-flow-v1';
  revision?: number;
  sampling?: import('./targeted-sampling.ts').SamplingReport;
  reacquisitions?: Array<{segment: number; anchorSeconds: number; confirmedSeconds: number}>;
  anchorSeconds: number;
  samples: Array<{
    seconds: number;
    segment?: number;
    state: 'anchored' | 'tracked' | 'uncertain';
    reason: string;
    box?: {x: number; y: number; width: number; height: number};
    similarity?: number;
    inliers?: number;
    retainedFeatureRatio?: number;
    spatialCoverage?: number;
  }>;
}

export async function trackTarget(source: string, target: TargetAnchor, startSeconds: number, durationSeconds: number): Promise<TargetTrack> {
  const b = target.bbox;
  if (![startSeconds, durationSeconds, target.offsetSeconds, b.x, b.y, b.width, b.height].every(Number.isFinite)
    || startSeconds < 0 || durationSeconds <= 0 || durationSeconds > 30
    || target.offsetSeconds < startSeconds || target.offsetSeconds >= startSeconds + durationSeconds
    || b.x < 0 || b.y < 0 || b.width <= 0 || b.height <= 0 || b.x + b.width > 1 || b.y + b.height > 1) {
    throw Error('目标锚点或跟踪时间范围无效。');
  }
  const dir = await mkdtemp(join(tmpdir(), 'target-track-'));
  try {
    const config = join(dir, 'input.json');
    await writeFile(config, JSON.stringify({bbox: b, anchorSeconds: target.offsetSeconds, startSeconds, durationSeconds}));
    const raw = await new Promise<string>((done, reject) => execFile(
      process.env.HYPERLPR_PYTHON || resolve('.data/hyperlpr-venv/bin/python'),
      [resolve('scripts/track-target.py'), source, config],
      {timeout: 120000, maxBuffer: 4 * 1024 * 1024, windowsHide: true},
      (error, out) => error ? reject(Error('本地目标连续关联失败，不能确认车辆身份。')) : done(out),
    ));
    const result = JSON.parse(raw) as TargetTrack;
    if (result.method !== 'anchored-optical-flow-v1' || !Number.isFinite(result.anchorSeconds)
      || Math.abs(result.anchorSeconds - target.offsetSeconds) > .15
      || !Array.isArray(result.samples) || !result.samples.length
      || !result.samples.some(s => s.state === 'anchored')
      || result.samples.some((s, i) => !Number.isFinite(s.seconds) || s.seconds < startSeconds - .15
        || s.seconds > startSeconds + durationSeconds + .15 || (i > 0 && s.seconds <= result.samples[i - 1].seconds)
        || !['anchored', 'tracked', 'uncertain'].includes(s.state)
        || (s.state !== 'uncertain' && (!s.box || !Object.values(s.box).every(Number.isFinite))))) {
      throw Error('目标轨迹格式无效。');
    }
    return result;
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

export function trackCovers(track: TargetTrack, start: number, end: number): boolean {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return false;
  const nearest = (time: number) => track.samples.reduce((best, s, i) => best < 0 || Math.abs(s.seconds - time) < Math.abs(track.samples[best].seconds - time) ? i : best, -1);
  const first = nearest(start), last = nearest(end);
  if (first < 0 || last < first || Math.abs(track.samples[first].seconds - start) > .12 || Math.abs(track.samples[last].seconds - end) > .12) return false;
  const samples = track.samples.slice(first, last + 1);
  return samples.length > 0 && samples[0].seconds <= start + .12 && samples.at(-1)!.seconds >= end - .12
    && samples.every((s, i) => s.state !== 'uncertain'
      && (i === 0 || ((s.segment ?? 0) === (samples[i - 1].segment ?? 0) && s.seconds > samples[i - 1].seconds && s.seconds - samples[i - 1].seconds < .25)));
}
