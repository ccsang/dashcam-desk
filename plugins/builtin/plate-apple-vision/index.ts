import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { VisionResult } from '../../../lib/recognition/event-analyzer.ts';
import { cachedOcr } from '../../../lib/recognition/ocr-cache.ts';
import { emptyConfig, type PluginContext, type PluginDefinition, type PlateRecognizer } from '../../../lib/plugins/contracts.ts';
import { recognizeScript, runLocalTool, scopedOcrKey, type LegacyOcr } from '../../../lib/plugins/plate-script.ts';

const CLANG_BINARY = '/usr/bin/clang';
const COMPILE_FLAGS = [
  '-O2',
  '-fobjc-arc',
  '-mmacosx-version-min=13.0',
  '-framework', 'Foundation',
  '-framework', 'CoreGraphics',
  '-framework', 'ImageIO',
  '-framework', 'Vision',
];
const swift = '/usr/bin/swift';
const script = () => resolve('scripts/vision-text-json.swift');

let pendingCompile: Promise<string> | null = null;

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveVisionOcrSourcePath(): Promise<string> {
  const candidates = [
    process.env.ACCIDANT_APP_ROOT?.trim()
      ? join(process.env.ACCIDANT_APP_ROOT.trim(), 'scripts', 'vision-ocr.m')
      : undefined,
    resolve('scripts/vision-ocr.m'),
    fileURLToPath(new URL('../../../scripts/vision-ocr.m', import.meta.url)),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      /* Continue checking candidate paths. */
    }
  }
  throw new Error('找不到 scripts/vision-ocr.m 源码。');
}

export async function resolveVisionOcrHelperBinary(): Promise<string> {
  const appRoot = process.env.ACCIDANT_APP_ROOT?.trim();
  const candidates = [
    process.env.ACCIDANT_VISION_OCR_HELPER?.trim(),
    appRoot ? join(appRoot, 'runtime/vision-ocr') : undefined,
    resolve('runtime/vision-ocr'),
    resolve(`.data/runtime/darwin-${process.arch}/vision-ocr`),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (await isExecutableFile(candidate)) return candidate;
  }

  // Dev/test fallback: compile scripts/vision-ocr.m into local cache keyed by source hash and arch.
  const sourcePath = await resolveVisionOcrSourcePath();
  const sourceBytes = await readFile(sourcePath);
  const hash = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 12);
  const cacheDir = resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr', '..');
  const compiledPath = resolve(cacheDir, `vision-ocr-${hash}-${process.arch}`);
  if (await isExecutableFile(compiledPath)) return compiledPath;

  if (!pendingCompile) {
    pendingCompile = (async () => {
      await mkdir(dirname(compiledPath), { recursive: true });
      await runLocalTool(CLANG_BINARY, [...COMPILE_FLAGS, sourcePath, '-o', compiledPath], {
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      await chmod(compiledPath, 0o755);
      return compiledPath;
    })().finally(() => {
      pendingCompile = null;
    });
  }
  return pendingCompile;
}

export function visionRecognizer(context?: PluginContext, recognize?: LegacyOcr): PlateRecognizer {
  return {async recognize({frames, signal, onStats}) {
    const paths = frames.map(frame => frame.tempPath);
    if (recognize) {
      const results = await recognize(paths, 'vision', script(), swift, onStats);
      return {results: results.map(result => ({...result, engine: 'vision'}))};
    }
    if (paths.length === 0) return {results: []};

    let binary: string | null = null;
    try {
      binary = await resolveVisionOcrHelperBinary();
    } catch {
      binary = null;
    }

    if (binary) {
      const targetBinary = binary;
      const revision = createHash('sha256').update(await readFile(targetBinary)).digest('hex');
      const cacheKey = context ? scopedOcrKey(context) : '';
      const results = await cachedOcr<VisionResult>(
        paths,
        `vision:native-v1:${revision}${cacheKey ? `:${cacheKey}` : ''}`,
        resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'),
        async (missing) => {
          const {stdout} = await runLocalTool(targetBinary, missing, {
            signal,
            windowsHide: true,
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024,
            timeout: 120_000,
          });
          return JSON.parse(stdout) as VisionResult[];
        },
        onStats,
      );
      return {results: results.map(result => ({...result, engine: 'vision'}))};
    }

    const results = await recognizeScript(paths, 'vision', script(), swift, onStats, {
      signal,
      cacheKey: context && scopedOcrKey(context),
    });
    return {results: results.map(result => ({...result, engine: 'vision'}))};
  }};
}
export const appleVisionPlugin: PluginDefinition = {
  manifest: {id: 'builtin.plate.apple-vision', name: 'Apple Vision', version: '1.0.0', hostApi: '^1.0', runtime: 'trusted-local', platforms: ['darwin'],
    provides: ['plate.recognizer@1'], stages: ['scene-ocr', 'region-crop'], supportsRangeScan: true, consumesImage: true,
    defaultPriority: 1, configSchema: emptyConfig},
  apply(context) {return {extensions: {'plate.recognizer@1': visionRecognizer(context)}};},
  async healthCheck() {
    try {
      const binary = await resolveVisionOcrHelperBinary();
      await runLocalTool(binary, ['--check'], {timeout: 10_000, maxBuffer: 4096, encoding: 'utf8'});
      return {ok: true, message: 'Apple Vision 可用。', versionTag: 'apple-vision'};
    } catch {
      try {
        await access(script());
        await runLocalTool(swift, ['-e', 'import Vision\nprint("vision-ready")'], {timeout: 15_000, maxBuffer: 4096});
        return {ok: true, message: 'Apple Vision 可用。', versionTag: 'apple-vision'};
      } catch {
        return {ok: false, message: 'Apple Vision 或本机 Swift 运行环境不可用。'};
      }
    }
  },
};
