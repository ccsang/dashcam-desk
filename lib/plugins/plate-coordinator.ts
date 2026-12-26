import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { VisionResult } from '../recognition/event-analyzer.ts';
import type { NormalizedBox } from '../recognition/ocr-geometry.ts';
import { cachedOcr, type OcrCacheStats } from '../recognition/ocr-cache.ts';
import type { HostImageRef, PlateStage, PluginRef } from './contracts.ts';
import type { ActivePlugin } from './reconciler.ts';

export interface PlateInput {
  scene?: string[];
  full?: string[];
  crops?: ReadonlyMap<string, NormalizedBox>;
  explicit?: boolean;
  signal?: AbortSignal;
  selectPaths?: (plugin: ActivePlugin<'plate.recognizer@1'>, defaultPaths: string[]) => string[];
  onStats?(stage: 'vision' | 'plate', stats: OcrCacheStats): void;
}
const maxJpeg = 2 * 1024 * 1024;
function image(path: string, cropBox?: NormalizedBox): HostImageRef {
  return {frameId: randomUUID(), tempPath: path, cropBox, ...(cropBox ? {getJpegBytes: async () => {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxJpeg || info.nlink !== 1) return Buffer.alloc(0);
      const bytes = Buffer.alloc(info.size);
      const read = await file.read(bytes, 0, bytes.length, 0);
      return bytes.subarray(0, read.bytesRead);
    } finally {await file.close();}
  }} : {})};
}

export class PlateRecognitionCoordinator {
  private readonly entries: ActivePlugin<'plate.recognizer@1'>[];
  constructor(entries: ActivePlugin<'plate.recognizer@1'>[]) {this.entries = entries;}
  private async invoke(plugin: ActivePlugin<'plate.recognizer@1'>, stage: PlateStage, paths: string[], options: PlateInput,
    targetBoxes?: NormalizedBox[]) {
    const frames = paths.map(path => image(path, options.explicit ? options.crops?.get(path) : undefined));
    const run = (frames: HostImageRef[]) => plugin.capability.recognize({stage, frames, targetBoxes, signal: options.signal,
      onStats: stats => options.onStats?.(stage === 'scene-ocr' ? 'vision' : 'plate', stats)});
    if (plugin.manifest.runtime !== 'quickjs-wasm') return run(frames);
    // The cache keys byte-identical crops separately across package and config revisions.
    const key = `${plugin.ref.id}:${plugin.ref.version}:${plugin.ref.contentHash}:${plugin.configHash}:${stage}`;
    const deadline = AbortSignal.any([AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])]);
    const results = await cachedOcr<VisionResult>(paths, key, resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'),
      async missing => {
        deadline.throwIfAborted();
        const {results, partialErrors} = await plugin.capability.recognize({stage, signal: deadline,
          frames: frames.filter(frame => missing.includes(frame.tempPath))});
        const byPath = new Map(results.map(row => [row.path, row]));
        return missing.map(path => byPath.get(path) ?? {path, observations: [], ...(partialErrors?.length ? {error: 'crop_unavailable'} : {})});
      }, undefined, {batchSize: 1});
    return {results};
  }
  private async run(tasks: Array<{plugin: ActivePlugin<'plate.recognizer@1'>; stage: PlateStage; paths: string[]; targetBoxes?: NormalizedBox[]}>, options: PlateInput) {
    const outcomes = await Promise.all(tasks.map(async ({plugin, stage, paths, targetBoxes}) => {
      const error = `${plugin.ref.name} 暂不可用。`;
      try {
        options.signal?.throwIfAborted();
        if (paths.length === 0) return {results: [], warning: error, ok: false, ref: plugin.ref};
        const response = await this.invoke(plugin, stage, paths, options, targetBoxes);
        const returned = new Set(response.results.filter(row => !row.error).map(row => row.path));
        const results = response.results.map(result => ({...result, pluginId: plugin.ref.id}));
        const complete = paths.every(path => returned.has(path)) && !response.partialErrors?.length && !results.some(row => row.error);
        return {results, ok: returned.size > 0, ref: plugin.ref, warning: complete ? undefined :
          returned.size ? `${plugin.ref.name} 部分画面识别失败，已保留成功读数。` : error};
      } catch {
        options.signal?.throwIfAborted();
        return {results: [], warning: error, ok: false, ref: plugin.ref};
      }
    }));
    const reached = outcomes.filter(outcome => outcome.ok);
    return {results: outcomes.flatMap(outcome => outcome.results), warnings: [...new Set(outcomes.flatMap(outcome => outcome.warning ? [outcome.warning] : []))],
      attempts: [...new Map(outcomes.map(outcome => [outcome.ref.id, outcome.ref])).values()], available: reached.length > 0,
      complete: outcomes.length > 0 && outcomes.every(outcome => outcome.ok && !outcome.warning)};
  }
  sampled(options: PlateInput, range = false) {
    const tasks = this.entries.filter(entry => !range || entry.manifest.supportsRangeScan).flatMap(plugin => {
      const external = plugin.manifest.runtime === 'quickjs-wasm';
      return (['scene-ocr', 'full-frame'] as const).flatMap(stage => {
        if (!plugin.manifest.stages?.includes(stage)) return [];
        if (external && !options.explicit) return [];
        const paths = external ? [...(options.crops?.keys() ?? [])] : stage === 'scene-ocr' ? options.scene ?? [] : options.full ?? [];
        return [{plugin, stage, paths}];
      });
    });
    return this.run(tasks, options);
  }
  stage(stage: PlateStage, paths: string[], options: PlateInput, trustedTarget?: {path: string; boxes: NormalizedBox[]}) {
    const tasks = this.entries.filter(entry => entry.manifest.stages?.includes(stage) &&
      (entry.manifest.runtime !== 'quickjs-wasm' || options.explicit)).map(plugin => {
      const usesTargetBoxes = Boolean(trustedTarget && plugin.manifest.runtime !== 'quickjs-wasm' && plugin.manifest.acceptsTargetBoxes);
      const basePaths = usesTargetBoxes && trustedTarget ? [trustedTarget.path] : paths;
      return {
        plugin,
        stage,
        paths: !usesTargetBoxes && options.selectPaths ? options.selectPaths(plugin, basePaths) : basePaths,
        targetBoxes: usesTargetBoxes && trustedTarget ? trustedTarget.boxes : undefined,
      };
    });
    return this.run(tasks, options);
  }
  pluginsFor(stage: PlateStage): PluginRef[] {
    return this.entries.filter(entry => entry.manifest.stages?.includes(stage)).map(entry => entry.ref);
  }
}
