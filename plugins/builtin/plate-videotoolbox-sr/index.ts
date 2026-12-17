import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, mkdir, readFile, stat } from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { dirname, resolve } from 'node:path';
import type { VisionResult } from '../../../lib/recognition/event-analyzer.ts';
import { cachedOcr } from '../../../lib/recognition/ocr-cache.ts';
import type { PlateRecognizer, PluginContext, PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { runLocalTool, scopedOcrKey } from '../../../lib/plugins/plate-script.ts';

export interface HostEnvInfo {
  platform: string;
  arch: string;
  release: string;
}

const MIN_DARWIN_MAJOR_MACOS_26 = 25;
const CLANG_BINARY = '/usr/bin/clang';
const HELPER_SOURCE = () => resolve('scripts/vt-sr-ocr.m');
const COMPILE_FLAGS = [
  '-O2',
  '-fobjc-arc',
  '-mmacosx-version-min=14.0',
  '-framework', 'Foundation',
  '-framework', 'AppKit',
  '-framework', 'CoreImage',
  '-framework', 'CoreMedia',
  '-framework', 'CoreVideo',
  '-framework', 'ImageIO',
  '-framework', 'VideoToolbox',
  '-framework', 'Vision',
];

let pendingCompile: Promise<string> | null = null;

export function parseMajorVersion(release: string): number {
  const match = /^\s*(\d+)/u.exec(release);
  return match ? Number(match[1]) : 0;
}

/**
 * VideoToolbox Low-Latency Super Resolution (2x / 1.5x) requires macOS 26+ on Apple Silicon.
 * Darwin 24 = macOS 15, Darwin 25 = macOS 26, Darwin 27 = macOS 27.
 */
export function isVideoToolboxSuperResHostSupported(env?: Partial<HostEnvInfo>): boolean {
  const platform = env?.platform ?? process.platform;
  const arch = env?.arch ?? process.arch;
  const release = env?.release ?? osRelease();
  return platform === 'darwin' && arch === 'arm64' && parseMajorVersion(release) >= MIN_DARWIN_MAJOR_MACOS_26;
}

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

export async function resolveVideoToolboxHelperBinary(): Promise<string> {
  const candidates = [
    process.env.ACCIDANT_VT_SR_HELPER?.trim(),
    resolve('runtime/vt-sr-ocr'),
    resolve('.data/runtime/darwin-arm64/vt-sr-ocr'),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (await isExecutableFile(candidate)) return candidate;
  }

  // Dev fallback: compile scripts/vt-sr-ocr.m into local cache keyed by source hash.
  const sourcePath = HELPER_SOURCE();
  const sourceBytes = await readFile(sourcePath);
  const hash = createHash('sha256').update(sourceBytes).digest('hex').slice(0, 12);
  const cacheDir = resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr', '..');
  const compiledPath = resolve(cacheDir, `vt-sr-ocr-${hash}`);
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

function readScaleOption(context?: PluginContext): 'auto' | '2' | '1.5' {
  const raw = context?.config.scaleFactor;
  if (raw === '2' || raw === '1.5') return raw;
  return 'auto';
}

export function videoToolboxSuperResRecognizer(context?: PluginContext): PlateRecognizer {
  const scale = readScaleOption(context);
  return {
    async recognize({ frames, signal, onStats }) {
      const paths = frames.map((frame) => frame.tempPath);
      if (paths.length === 0) return { results: [] };
      const binary = await resolveVideoToolboxHelperBinary();
      const revision = createHash('sha256').update(await readFile(binary)).update(scale).digest('hex');
      const cacheKey = context ? scopedOcrKey(context) : '';
      const results = await cachedOcr<VisionResult>(
        paths,
        `videotoolbox-sr:v1:${revision}${cacheKey ? `:${cacheKey}` : ''}`,
        resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'),
        async (missing) => {
          const { stdout } = await runLocalTool(binary, ['--scale', scale, ...missing], {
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
      return {
        results: results.map((result) => ({ ...result, engine: 'videotoolbox-sr' })),
      };
    },
  };
}

export const videoToolboxSuperResPlugin: PluginDefinition = {
  manifest: {
    id: 'builtin.plate.videotoolbox-sr',
    name: 'VideoToolbox 超分补读',
    description: '利用 macOS 26+ Apple Silicon 低延迟 2× 神经超分增强模糊局部车牌后再识别，不修改原始证据。',
    version: '1.0.0',
    hostApi: '^1.0',
    runtime: 'trusted-local',
    platforms: ['darwin'],
    provides: ['plate.recognizer@1'],
    stages: ['region-crop', 'target-refine'],
    supportsRangeScan: false,
    consumesImage: true,
    defaultPriority: 4,
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scaleFactor: {
          type: 'string',
          title: '超分倍率（自动优先 2×）',
          enum: ['auto', '2', '1.5'],
          default: 'auto',
        },
      },
    },
  },
  apply(context) {
    return { extensions: { 'plate.recognizer@1': videoToolboxSuperResRecognizer(context) } };
  },
  async healthCheck() {
    if (!isVideoToolboxSuperResHostSupported()) {
      return { ok: false, message: '仅支持 macOS 26+ Apple Silicon 设备。' };
    }
    try {
      const binary = await resolveVideoToolboxHelperBinary();
      const { stdout } = await runLocalTool(binary, ['--check'], {
        timeout: 15_000,
        maxBuffer: 8192,
        encoding: 'utf8',
      });
      const parsed = JSON.parse(stdout) as { supported?: boolean; scales?: number[] };
      if (parsed.supported) {
        const scales = Array.isArray(parsed.scales) && parsed.scales.length
          ? parsed.scales.map((s) => `${s}×`).join(' / ')
          : '2×';
        return {
          ok: true,
          message: `Apple Silicon VideoToolbox 低延迟超分就绪（支持 ${scales}）。`,
          versionTag: 'videotoolbox-ll-sr',
        };
      }
      return { ok: false, message: '当前设备未启用 VideoToolbox 低延迟超分能力。' };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? `VideoToolbox 超分组件检查失败：${error.message}` : 'VideoToolbox 超分组件不可用。',
      };
    }
  },
};
