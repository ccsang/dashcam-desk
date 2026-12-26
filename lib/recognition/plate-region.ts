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
import { sourceBox, type NormalizedBox } from './ocr-geometry.ts';
import { readAuxiliaryPlate } from './plate-aux.ts';

const run = promisify(execFile);
export interface RegionVideo {
  id: string;
  path: string;
  fingerprint: string;
  startTime: string;
  durationSeconds: number;
}

export interface RegionRawObservation {
  text: string;
  confidence: number;
  engine: string;
  bbox: NormalizedBox | null;
}

export interface RegionRecognitionStep {
  id: string;
  label: string;
  status: 'ok' | 'empty' | 'warning';
  durationMs: number;
  detail: string;
}

export interface RegionUpscaleOutput {
  ok: boolean;
  backend: string;
  scale: number;
  inputWidth: number;
  inputHeight: number;
  outputWidth: number;
  outputHeight: number;
  darkEnhanced?: boolean;
  luminance?: number;
}

export interface RegionSuperResolutionInfo {
  applied: boolean;
  backend: string;
  scale: number;
  inputWidth: number;
  inputHeight: number;
  outputWidth: number;
  outputHeight: number;
  darkEnhanced: boolean;
  luminance?: number;
}

export type RegionSuperResolutionMode = '4x' | '4x-hq' | 'off';

function collectRawObservations(
  results: readonly VisionResult[],
  crops: ReadonlyMap<string, NormalizedBox>,
): RegionRawObservation[] {
  const byKey = new Map<string, RegionRawObservation>();
  for (const result of results) {
    const engine = result.engine ?? 'vision';
    const crop = crops.get(result.path);
    for (const obs of result.observations) {
      const text = obs.text.trim();
      if (text.length < 2 || !Number.isFinite(obs.confidence) || obs.confidence < 0.2) continue;
      const key = text.normalize('NFKC').toUpperCase().replace(/[·•.。\s:_-]/gu, '');
      if (key.length < 2) continue;
      const dedupeKey = `${key}::${engine}`;
      const existing = byKey.get(dedupeKey);
      if (existing && existing.confidence >= obs.confidence) continue;
      byKey.set(dedupeKey, {
        text,
        confidence: obs.confidence,
        engine,
        bbox: sourceBox(obs.box, crop),
      });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 8);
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
    superResolution?: RegionSuperResolutionMode;
    enhanceDark?: boolean | 'auto';
    upscale?: (
      inputPath: string,
      outputPath: string,
      opts: {
        crop?: NormalizedBox;
        scale?: '4' | '2' | '1.5' | 'auto';
        enhanceDark?: boolean | 'auto';
        quality?: 'fast' | 'hq';
        signal?: AbortSignal;
      },
    ) => Promise<RegionUpscaleOutput | null>;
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
    const startedAt = Date.now();
    const steps: RegionRecognitionStep[] = [];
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
        '-q:v', '1', '-frames:v', '1', path], {signal, timeout: 30_000, windowsHide: true});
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
      if (!boxes.length) {
        return {
          available: plugins.length > 0,
          warnings: [],
          candidates: [],
          attempts: [] as PluginRef[],
          results: [] as VisionResult[],
          geometry: new Map<string, NormalizedBox>(),
        };
      }
      if (options.auxiliary) {
        const read = await options.auxiliary(original, boxes, signal);
        return {
          available: read.available,
          warnings: read.available ? [] : ['局部补读暂不可用，已保留原候选。'],
          candidates: plateCandidates(read.results, new Map([[original, frame.offsetSeconds]]), new Map(), options.defaultRegionPrefix),
          attempts: [] as PluginRef[],
          results: read.results,
          geometry: new Map<string, NormalizedBox>(),
        };
      }
      if (!plugins.length) {
        return {
          available: false,
          warnings: ['当前没有可用的定向补读插件。'],
          candidates: [],
          attempts: [] as PluginRef[],
          results: [] as VisionResult[],
          geometry: new Map<string, NormalizedBox>(),
        };
      }
      const crops = await Promise.all(boxes.map((target, index) => cropFrame(padTargetBox(target), `target-${index}.jpg`)));
      const paths = crops.map(crop => crop.path);
      const geometry = new Map(crops.map(crop => [crop.path, crop.crop]));
      const read = await coordinator.stage('target-refine', paths, {crops: geometry, explicit: true, signal}, {path: original, boxes});
      return {
        ...read,
        geometry,
        candidates: plateCandidates(read.results, new Map([original, ...paths].map(path => [path, frame.offsetSeconds])), geometry, options.defaultRegionPrefix),
      };
    }
    const base = {
      videoId: video.id,
      sourceFingerprint: video.fingerprint,
      requestedOffsetSeconds: offset,
      offsetSeconds: frame.offsetSeconds,
      frameDimensions: dimensions,
    };
    if (options.target) {
      const refineStart = Date.now();
      const read = await refine([box]);
      const rawObservations = collectRawObservations(read.results, read.geometry);
      const targetCropDims = {
        width: Math.max(1, Math.round(box.width * dimensions.width)),
        height: Math.max(1, Math.round(box.height * dimensions.height)),
      };
      steps.push({
        id: 'target-refine',
        label: '定向补读',
        status: read.candidates.length ? 'ok' : read.warnings.length ? 'warning' : 'empty',
        durationMs: Date.now() - refineStart,
        detail: read.candidates.length
          ? `命中 ${new Set(read.candidates.map(c => c.text)).size} 个车牌候选`
          : rawObservations.length
            ? `未构成完整车牌，读到 ${rawObservations.length} 处字符`
            : '当前区域未识别出有效字符',
      });
      return {
        ...base,
        box,
        cropDimensions: targetCropDims,
        superResolution: undefined as RegionSuperResolutionInfo | undefined,
        auxiliaryAvailable: read.available,
        warnings: read.warnings,
        candidates: bind(read.candidates),
        platePlugins: read.attempts,
        rawObservations,
        steps,
      };
    }
    const {path, crop, width, height} = await cropFrame(box, 'region.jpg');
    steps.push({
      id: 'extract',
      label: '原片抽帧与高保真裁切',
      status: 'ok',
      durationMs: Date.now() - startedAt,
      detail: `${dimensions.width}×${dimensions.height} → ${width}×${height} px（${frame.offsetSeconds.toFixed(2)}s）`,
    });
    const srMode: RegionSuperResolutionMode = options.superResolution ?? '4x';
    const darkPref: boolean | 'auto' = options.enhanceDark ?? 'auto';
    let superResolution: RegionSuperResolutionInfo | undefined;
    let srPath: string | null = null;
    if (!options.recognize && srMode !== 'off') {
      const srStart = Date.now();
      const candidateSrPath = join(folder, 'region-sr4x.jpg');
      try {
        const meta = options.upscale
          ? await options.upscale(original, candidateSrPath, {
              crop,
              scale: '4',
              enhanceDark: darkPref,
              quality: srMode === '4x-hq' ? 'hq' : 'fast',
              signal,
            })
          : null;
        if (meta && meta.ok) {
          srPath = candidateSrPath;
          superResolution = {
            applied: true,
            backend: meta.backend,
            scale: meta.scale,
            inputWidth: meta.inputWidth || width,
            inputHeight: meta.inputHeight || height,
            outputWidth: meta.outputWidth,
            outputHeight: meta.outputHeight,
            darkEnhanced: Boolean(meta.darkEnhanced),
            luminance: meta.luminance,
          };
        } else {
          signal?.throwIfAborted();
          const maxScale = Math.min(3840 / Math.max(1, width), 2160 / Math.max(1, height));
          const scaleFactor = Math.max(1, Math.min(4, maxScale));
          const outW = Math.max(2, Math.round((width * scaleFactor) / 2) * 2);
          const outH = Math.max(2, Math.round((height * scaleFactor) / 2) * 2);
          const vfParts: string[] = [];
          if (scaleFactor > 1.01) vfParts.push(`scale=${outW}:${outH}:flags=lanczos`);
          if (darkPref === true) vfParts.push('eq=brightness=0.06:contrast=1.22:gamma=1.35');
          vfParts.push('unsharp=5:5:0.6');
          await run(
            'ffmpeg',
            ['-v', 'error', '-y', '-i', path, '-vf', vfParts.join(','), '-q:v', '1', '-frames:v', '1', candidateSrPath],
            { signal, timeout: 20_000, windowsHide: true },
          );
          srPath = candidateSrPath;
          superResolution = {
            applied: true,
            backend: 'ffmpeg-lanczos',
            scale: Number((outW / Math.max(1, width)).toFixed(2)),
            inputWidth: width,
            inputHeight: height,
            outputWidth: outW,
            outputHeight: outH,
            darkEnhanced: darkPref === true,
          };
        }
        steps.push({
          id: 'super-res',
          label: '4× 超分辨率处理',
          status: 'ok',
          durationMs: Date.now() - srStart,
          detail: `${superResolution.inputWidth}×${superResolution.inputHeight} → ${superResolution.outputWidth}×${superResolution.outputHeight} px（${superResolution.scale}×${superResolution.darkEnhanced ? ' · 夜视提亮' : ''}）`,
        });
      } catch {
        signal?.throwIfAborted();
        superResolution = {
          applied: false,
          backend: 'none',
          scale: 1,
          inputWidth: width,
          inputHeight: height,
          outputWidth: width,
          outputHeight: height,
          darkEnhanced: false,
        };
        steps.push({
          id: 'super-res',
          label: '4× 超分辨率处理',
          status: 'warning',
          durationMs: Date.now() - srStart,
          detail: '超分回退至原图识别',
        });
      }
    }
    const ocrPaths = srPath ? [path, srPath] : [path];
    const offsets = new Map(ocrPaths.map((p) => [p, frame.offsetSeconds]));
    const crops = new Map(ocrPaths.map((p) => [p, crop]));
    const stageStart = Date.now();
    // Skip feeding the already 4x-upscaled JPEG into VideoToolbox SR to avoid redundant 16x re-upscaling.
    const read = await coordinator.stage('region-crop', ocrPaths, {
      crops,
      explicit: true,
      signal,
      selectPaths: srPath
        ? (plugin, defaultPaths) => (plugin.ref.id === 'builtin.plate.videotoolbox-sr' ? [path] : defaultPaths)
        : undefined,
    });
    const stageCandidates = plateCandidates(read.results, offsets, crops, options.defaultRegionPrefix);
    const stageNames = read.attempts.map(p => p.name).join('、') || '默认本机识别';
    const stageRawCount = collectRawObservations(read.results, crops).length;
    steps.push({
      id: 'region-crop',
      label: '局部多引擎识别',
      status: stageCandidates.length ? 'ok' : read.warnings.length ? 'warning' : 'empty',
      durationMs: Date.now() - stageStart,
      detail: `${stageNames} · ${
        stageCandidates.length
          ? `命中 ${new Set(stageCandidates.map(c => c.text)).size} 个车牌`
          : stageRawCount
            ? `读到 ${stageRawCount} 处字符`
            : '未读到字符'
      }`,
    });
    const localized = plateRegions(read.results, offsets, crops).filter(p => (p.detectionConfidence ?? 0) >= .28).slice(0, 6);
    const compactSelection = crop.width * crop.height <= .18 || (width <= 960 && height <= 720);
    const boxes = localized.length ? localized.map(p => p.bbox) : compactSelection ? [crop] : [];
    const refineStart = Date.now();
    const extra = await refine(boxes);
    const combinedGeometry = new Map([...crops, ...extra.geometry]);
    const rawObservations = collectRawObservations([...read.results, ...extra.results], combinedGeometry);
    const candidates = bind(stageCandidates.concat(extra.candidates));
    const hasPrimarySuccess = read.available || extra.available;
    const rawWarnings = [...read.warnings, ...extra.warnings];
    const warnings = hasPrimarySuccess
      ? rawWarnings.filter((warning) => !warning.includes('暂不可用'))
      : rawWarnings;
    if (boxes.length) {
      const refineNames = extra.attempts.map(p => p.name).join('、') || (options.auxiliary ? '定向补读' : '定向超分补读');
      steps.push({
        id: 'target-refine',
        label: '超分与定向精读',
        status: extra.candidates.length ? 'ok' : (extra.warnings.length && !hasPrimarySuccess) ? 'warning' : 'empty',
        durationMs: Date.now() - refineStart,
        detail: `${refineNames} · 精读 ${boxes.length} 处区域 · ${
          extra.candidates.length
            ? `新增 ${new Set(extra.candidates.map(c => c.text)).size} 个车牌`
            : extra.warnings.length && !hasPrimarySuccess
              ? extra.warnings[0]
              : '未新增完整车牌'
        }`,
      });
    }
    signal?.throwIfAborted();
    return {
      ...base,
      box: crop,
      cropDimensions: { width, height },
      superResolution,
      auxiliaryAvailable: extra.available,
      warnings,
      candidates,
      platePlugins: [...read.attempts, ...extra.attempts],
      rawObservations,
      steps,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export type PlateRegionResult = Awaited<
  ReturnType<typeof recognizePlateRegion>
>;
