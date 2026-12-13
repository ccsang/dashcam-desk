import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { VisionResult } from '../recognition/event-analyzer.ts';
import { cachedOcr, type OcrCacheStats } from '../recognition/ocr-cache.ts';
import type { PluginContext } from './contracts.ts';

export const runLocalTool = promisify(execFile);
export type LegacyOcr = (paths: string[], engine: string, script: string, binary: string,
  onStats?: (stats: OcrCacheStats) => void) => Promise<VisionResult[]>;
export function scopedOcrKey(context: PluginContext): string {
  return `${context.ref.id}:${context.ref.version}:${context.ref.contentHash}:${context.configHash}`;
}
export async function recognizeScript(paths: string[], engine: string, script: string, binary: string,
  onStats?: (stats: OcrCacheStats) => void, {signal, cacheKey, batchSize}: {signal?: AbortSignal; cacheKey?: string; batchSize?: number} = {}) {
  const revision = createHash('sha256').update(await readFile(script)).update(binary).digest('hex');
  return cachedOcr<VisionResult>(paths, `${engine}:v1:${revision}${cacheKey ? `:${cacheKey}` : ''}`,
    resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'), async missing => {
      const {stdout} = await runLocalTool(binary, [script, ...missing], {signal, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000});
      return JSON.parse(stdout) as VisionResult[];
    }, onStats, {batchSize});
}
