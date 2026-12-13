import { execFile } from 'node:child_process';
import { parseMp4Metadata } from './mp4-metadata.ts';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface FfprobeMetadata {
  readonly durationMs: number | null;
  readonly createdAt: Date | null;
  readonly rawCreationTime: string | null;
  readonly warnings: readonly string[];
}

export interface FfprobeCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export interface FfprobeRunOptions {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

export type FfprobeRunner = (
  binaryPath: string,
  args: readonly string[],
  options: FfprobeRunOptions,
) => Promise<FfprobeCommandResult>;

export interface ProbeVideoOptions {
  readonly binaryPath?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** Primarily useful for deterministic tests or a packaged ffprobe bridge. */
  readonly runner?: FfprobeRunner;
}

interface FfprobeJson {
  readonly format?: {
    readonly duration?: unknown;
    readonly tags?: Readonly<Record<string, unknown>>;
  };
  readonly streams?: readonly {
    readonly tags?: Readonly<Record<string, unknown>>;
  }[];
}

const defaultRunner: FfprobeRunner = (binaryPath, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      binaryPath,
      [...args],
      {
        encoding: 'utf8',
        timeout: options.timeoutMs,
        maxBuffer: options.maxOutputBytes,
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim();
          reject(new Error(detail || error.message, { cause: error }));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });

function finiteDurationMs(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const seconds = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const milliseconds = seconds * 1000;
  return Number.isSafeInteger(Math.round(milliseconds))
    ? Math.round(milliseconds)
    : null;
}

function stringTag(
  tags: Readonly<Record<string, unknown>> | undefined,
  name: string,
): string | null {
  if (!tags) return null;
  const direct = tags[name];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();

  const caseInsensitiveKey = Object.keys(tags).find(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
  const value = caseInsensitiveKey ? tags[caseInsensitiveKey] : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function creationTime(data: FfprobeJson): string | null {
  const formatValue = stringTag(data.format?.tags, 'creation_time');
  if (formatValue) return formatValue;

  for (const stream of data.streams ?? []) {
    const streamValue = stringTag(stream.tags, 'creation_time');
    if (streamValue) return streamValue;
  }
  return null;
}

function parseCreationTime(value: string | null): Date | null {
  if (!value) return null;
  const epochMs = Date.parse(value);
  return Number.isFinite(epochMs) ? new Date(epochMs) : null;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(Math.trunc(value), maximum));
}

/**
 * Probe one video through an argument-vector execFile call (never a shell).
 * Failures are returned as warnings so a corrupt file cannot abort a scan.
 */
export async function probeVideo(
  filePath: string,
  options: ProbeVideoOptions = {},
): Promise<FfprobeMetadata> {
  const timeoutMs = boundedInteger(
    options.timeoutMs,
    DEFAULT_TIMEOUT_MS,
    1,
    120_000,
  );
  const maxOutputBytes = boundedInteger(
    options.maxOutputBytes,
    DEFAULT_MAX_OUTPUT_BYTES,
    1024,
    16 * 1024 * 1024,
  );
  if (!filePath) {
    return {
      durationMs: null,
      createdAt: null,
      rawCreationTime: null,
      warnings: ['Video path is empty'],
    };
  }

  if (!options.runner && (!options.binaryPath || options.binaryPath === 'ffprobe')) {
    const mp4 = await parseMp4Metadata(filePath);
    if (mp4 && mp4.durationMs !== null) {
      return {
        durationMs: mp4.durationMs,
        createdAt: mp4.createdAt,
        rawCreationTime: mp4.rawCreationTime,
        warnings: [],
      };
    }
  }

  const args = [
    '-v',
    'error',
    '-of',
    'json',
    '-show_entries',
    'format=duration:format_tags=creation_time:stream_tags=creation_time',
    '-i',
    filePath,
  ] as const;

  try {
    const result = await (options.runner ?? defaultRunner)(
      options.binaryPath ?? 'ffprobe',
      args,
      {
        timeoutMs,
        maxOutputBytes,
      },
    );
    const parsed = JSON.parse(result.stdout) as FfprobeJson;
    const rawCreationTime = creationTime(parsed);
    const createdAt = parseCreationTime(rawCreationTime);
    const durationMs = finiteDurationMs(parsed.format?.duration);
    const warnings: string[] = [];
    if (parsed.format?.duration !== undefined && durationMs === null) {
      warnings.push('ffprobe returned an invalid duration');
    }
    if (rawCreationTime && !createdAt)
      warnings.push('ffprobe returned an invalid creation time');

    return { durationMs, createdAt, rawCreationTime, warnings };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      durationMs: null,
      createdAt: null,
      rawCreationTime: null,
      warnings: [`ffprobe failed: ${message}`],
    };
  }
}

export const readVideoMetadata = probeVideo;
