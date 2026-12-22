import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';

export interface FfmpegCapabilities {
  videotoolboxHwaccel: boolean;
  h264Videotoolbox: boolean;
  hevcVideotoolbox: boolean;
  scaleVt: boolean;
}

const DISABLED_CAPABILITIES: FfmpegCapabilities = {
  videotoolboxHwaccel: false,
  h264Videotoolbox: false,
  hevcVideotoolbox: false,
  scaleVt: false,
};

const MAX_CACHE_ENTRIES = 16;
const capabilityCache = new Map<string, Promise<FfmpegCapabilities>>();

function runProbe(ffmpeg: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      ffmpeg,
      [...args],
      { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve('');
          return;
        }
        resolve(stdout);
      },
    );
  });
}

async function resolveCacheKey(ffmpeg: string): Promise<string> {
  if (ffmpeg.includes('/') || ffmpeg.includes('\\')) {
    try {
      const info = await stat(ffmpeg);
      return `${ffmpeg}:${info.ino}:${info.size}:${info.mtimeMs}`;
    } catch {
      return ffmpeg;
    }
  }
  return `${ffmpeg}:${process.env.PATH ?? ''}`;
}

async function detectCapabilities(ffmpeg: string): Promise<FfmpegCapabilities> {
  const [hwaccels, encoders, filters] = await Promise.all([
    runProbe(ffmpeg, ['-hide_banner', '-hwaccels']),
    runProbe(ffmpeg, ['-hide_banner', '-encoders']),
    runProbe(ffmpeg, ['-hide_banner', '-filters']),
  ]);
  return {
    videotoolboxHwaccel: /^\s*videotoolbox\s*$/mu.test(hwaccels),
    h264Videotoolbox: /\bh264_videotoolbox\b/u.test(encoders),
    hevcVideotoolbox: /\bhevc_videotoolbox\b/u.test(encoders),
    scaleVt: /\bscale_vt\b/u.test(filters),
  };
}

/** Probe Apple VideoToolbox capabilities once per FFmpeg binary and cache the result. */
export async function probeFfmpegCapabilities(ffmpeg: string): Promise<FfmpegCapabilities> {
  if (process.platform !== 'darwin') {
    return DISABLED_CAPABILITIES;
  }
  const key = await resolveCacheKey(ffmpeg);
  let pending = capabilityCache.get(key);
  if (!pending) {
    pending = detectCapabilities(ffmpeg);
    if (capabilityCache.size >= MAX_CACHE_ENTRIES) {
      capabilityCache.delete(capabilityCache.keys().next().value!);
    }
    capabilityCache.set(key, pending);
    void pending.catch(() => {
      capabilityCache.delete(key);
    });
  }
  return pending;
}
