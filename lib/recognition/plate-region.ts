import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exactFrame, videoFrameOffsets } from '../export/exact-frame.ts';
import { plateCandidates, plateRegions, type VisionResult } from './event-analyzer.ts';
import { PlateRecognitionCoordinator } from '../plugins/plate-coordinator.ts';
import { legacyRecognizers } from '../plugins/legacy-plate.ts';
import type { PluginRef } from '../plugins/contracts.ts';
import type { NormalizedBox } from './ocr-geometry.ts';
import { readAuxiliaryPlate } from './plate-aux.ts';

const run = promisify(execFile);
export interface RegionVideo {
  id: string;
  path: string;
  fingerprint: string;
  startTime: string;
  durationSeconds: number;
}

export function regionBox(value: unknown, target = false): NormalizedBox {
  const box = value as NormalizedBox;
  if (
    !box ||
    ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
    box.x < 0 ||
    box.y < 0 ||
    box.width < (target ? 0.0001 : 0.008) ||
    box.height < (target ? 0.0001 : 0.008) ||
    box.x + box.width > 1.000001 ||
    box.y + box.height > 1.000001
  )
    throw Error('请在原图上框选目标车辆或车牌所在区域。');
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

/** The displayed video frame is the last real PTS at or before currentTime, including playback end. */
export async function regionFrameOffset(
  video: Pick<RegionVideo, 'path' | 'durationSeconds'>,
  offset: number,
) {
  if (!Number.isFinite(offset) || offset < 0 || offset > video.durationSeconds)
    throw Error('帧时间无效。');
  const actual = (await videoFrameOffsets(video.path))
    .filter((at) => at <= offset + 0.000001)
    .at(-1);
  if (actual === undefined) throw Error('当前时间没有可用的原帧。');
  return actual;
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && length >= 7) {
      const height = bytes[offset + 3] * 256 + bytes[offset + 4];
      const width = bytes[offset + 5] * 256 + bytes[offset + 6];
      if (width > 0 && height > 0) return { width, height };
    }
    offset += length;
  }
  return null;
}

/** A local, user-directed read of one real frame; it never changes formal evidence. */
export async function recognizePlateRegion(
  video: RegionVideo,
  offset: number,
  value: unknown,
  options: {
    signal?: AbortSignal;
    target?: boolean;
    defaultRegionPrefix?: string;
    auxiliary?: typeof readAuxiliaryPlate;
    coordinator?: PlateRecognitionCoordinator;
    recognize?: (paths: string[], engine: string) => Promise<VisionResult[]>;
  } = {},
) {
  const box = regionBox(value, options.target),
    signal = options.signal;
  if (!Number.isFinite(offset) || offset < 0 || offset > video.durationSeconds)
    throw Error('帧时间无效。');
  if (!Number.isFinite(Date.parse(video.startTime)))
    throw Error('原片时间无效。');
  signal?.throwIfAborted();
  const folder = await mkdtemp(join(tmpdir(), 'accidant-plate-region-'));
  try {
    const actualOffset = await regionFrameOffset(video, offset);
    const frame = await exactFrame(video.path, actualOffset, 'ffmpeg', signal),
      original = join(folder, 'source.jpg');
    await writeFile(original, frame.jpeg);
    const bind = (candidates: ReturnType<typeof plateCandidates>) => candidates.map(p => ({
      ...p, samplingOrigin: 'refinement' as const, sourceVideoId: video.id,
      sourceFingerprint: video.fingerprint,
      frameTime: new Date(Date.parse(video.startTime) + frame.offsetSeconds * 1000).toISOString(),
    }));
    const coordinator = options.coordinator ?? new PlateRecognitionCoordinator(legacyRecognizers(options.recognize));
    const dimensions =
      jpegDimensions(frame.jpeg) ??
      (JSON.parse(
        (
          await run(
            'ffprobe',
            [
              '-v',
              'error',
              '-show_entries',
              'stream=width,height',
              '-of',
              'json',
              original,
            ],
            { signal, timeout: 15000, windowsHide: true },
          )
        ).stdout,
      ).streams[0] as {
        width: number;
        height: number;
      });
    async function cropFrame(box: NormalizedBox, name: string) {
      const x = Math.min(dimensions.width - 2, Math.floor(box.x * dimensions.width));
      const y = Math.min(dimensions.height - 2, Math.floor(box.y * dimensions.height));
      const width = Math.min(dimensions.width - x, Math.max(2, Math.floor(box.width * dimensions.width)));
      const height = Math.min(dimensions.height - y, Math.max(2, Math.floor(box.height * dimensions.height)));
      const path = join(folder, name);
      await run('ffmpeg', ['-v', 'error', '-i', original, '-map_metadata', '-1', '-vf', `crop=${width}:${height}:${x}:${y}`,
        '-frames:v', '1', path], {signal, timeout: 30_000, windowsHide: true});
      return {path, width, height, crop: {x: x / dimensions.width, y: y / dimensions.height,
        width: width / dimensions.width, height: height / dimensions.height}};
    }
    function padTargetBox(target: NormalizedBox): NormalizedBox {
      const padX = Math.max(target.width * 0.25, 8 / dimensions.width);
      const padY = Math.max(target.height * 0.5, 8 / dimensions.height);
      const x0 = Math.max(0, target.x - padX);
      const y0 = Math.max(0, target.y - padY);
      const x1 = Math.min(1, target.x + target.width + padX);
      const y1 = Math.min(1, target.y + target.height + padY);
      return { x: x0, y: y0, width: Math.max(0.002, x1 - x0), height: Math.max(0.002, y1 - y0) };
    }
    async function refine(boxes: NormalizedBox[]) {
      const plugins = coordinator.pluginsFor('target-refine');
      if (!boxes.length) return {available: plugins.length > 0, warnings: [], candidates: [], attempts: [] as PluginRef[]};
      if (options.auxiliary) {
        const read = await options.auxiliary(original, boxes, signal);
        return {available: read.available, warnings: read.available ? [] : ['局部补读暂不可用，已保留原候选。'],
          candidates: plateCandidates(read.results, new Map([[original, frame.offsetSeconds]]), new Map(), options.defaultRegionPrefix), attempts: [] as PluginRef[]};
      }
      if (!plugins.length) return {available: false, warnings: ['当前没有可用的定向补读插件。'], candidates: [], attempts: [] as PluginRef[]};
      const crops = await Promise.all(boxes.map((target, index) => cropFrame(padTargetBox(target), `target-${index}.jpg`)));
      const paths = crops.map(crop => crop.path);
      const geometry = new Map(crops.map(crop => [crop.path, crop.crop]));
      const read = await coordinator.stage('target-refine', paths, {crops: geometry, explicit: true, signal}, {path: original, boxes});
      return {...read, candidates: plateCandidates(read.results, new Map([original, ...paths].map(path => [path, frame.offsetSeconds])), geometry, options.defaultRegionPrefix)};
    }
    const base = {videoId: video.id, sourceFingerprint: video.fingerprint, requestedOffsetSeconds: offset, offsetSeconds: frame.offsetSeconds};
    if (options.target) {
      const read = await refine([box]);
      return {...base, box, auxiliaryAvailable: read.available, warnings: read.warnings, candidates: bind(read.candidates), platePlugins: read.attempts};
    }
    const {path, crop, width, height} = await cropFrame(box, 'region.jpg');
    const offsets = new Map([[path, frame.offsetSeconds]]);
    const crops = new Map([[path, crop]]);
    const read = await coordinator.stage('region-crop', [path], {crops, explicit: true, signal});
    const localized = plateRegions(read.results, offsets, crops).filter(p => (p.detectionConfidence ?? 0) >= .5).slice(0, 6);
    const ratio = width / height;
    const boxes = localized.length ? localized.map(p => p.bbox) : ratio >= 2 && ratio <= 7 && crop.width * crop.height <= .03 ? [crop] : [];
    const extra = await refine(boxes);
    signal?.throwIfAborted();
    return {...base, box: crop, auxiliaryAvailable: extra.available, warnings: [...read.warnings, ...extra.warnings],
      candidates: bind(plateCandidates(read.results, offsets, crops, options.defaultRegionPrefix).concat(extra.candidates)), platePlugins: [...read.attempts, ...extra.attempts]};
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export type PlateRegionResult = Awaited<
  ReturnType<typeof recognizePlateRegion>
>;
