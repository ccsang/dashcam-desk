import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertDesktopTestPath } from '../runtime/desktop-test.ts';

import {
  MediaIndex,
  normalizeAbsolutePath,
  type IndexedMediaFile,
  type MediaChange,
  type MediaKind,
} from '../storage/media-index.ts';

interface SupportedMediaType {
  kind: MediaKind;
  mimeType: string;
}

const SUPPORTED_MEDIA = new Map<string, SupportedMediaType>([
  ['jpg', { kind: 'photo', mimeType: 'image/jpeg' }],
  ['jpeg', { kind: 'photo', mimeType: 'image/jpeg' }],
  ['png', { kind: 'photo', mimeType: 'image/png' }],
  ['mp4', { kind: 'video', mimeType: 'video/mp4' }],
  ['mov', { kind: 'video', mimeType: 'video/quicktime' }],
]);

const DEFAULT_EXCLUDED_DIRECTORIES = new Set(['output', 'cases']);

export interface ScannedMediaFile extends IndexedMediaFile {
  change: MediaChange;
}

export interface MediaScanCounts {
  discovered: number;
  photos: number;
  videos: number;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  skippedSymlinks: number;
  skippedDirectories: number;
  skippedUnsupported: number;
}

export interface MediaScanResult {
  root: string;
  scanId: string;
  files: ScannedMediaFile[];
  counts: MediaScanCounts;
  warnings: string[];
}

export interface MediaScannerOptions {
  signal?: AbortSignal;
  excludedDirectoryNames?: Iterable<string>;
  maxWarnings?: number;
  onFile?: (file: ScannedMediaFile) => void | Promise<void>;
}

function abortError(): Error {
  const error = new Error('Media scan was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function portableRelativePath(rootPath: string, filePath: string): string {
  return relative(rootPath, filePath).split(sep).join('/').normalize('NFC');
}

function describeFsError(
  action: string,
  filePath: string,
  error: unknown,
): string {
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  const code =
    typeof rawCode === 'string' || typeof rawCode === 'number'
      ? String(rawCode)
      : '';
  return `${action} ${filePath}${code ? ` (${code})` : ''}`;
}

/**
 * Recursively discovers supported media without ever opening source files for
 * writing. Directory and stat work is deliberately sequential to keep pressure
 * low when users point the app at an SD card or an external dashcam volume.
 */
export async function scanMediaDirectory(
  index: MediaIndex,
  selectedRoot: string,
  options: MediaScannerOptions = {},
): Promise<MediaScanResult> {
  throwIfAborted(options.signal);
  const requestedRoot = normalizeAbsolutePath(selectedRoot);
  await assertDesktopTestPath(requestedRoot);
  const requestedRootStat = await lstat(requestedRoot);
  if (requestedRootStat.isSymbolicLink()) {
    throw new Error('Symbolic-link scan roots are not allowed.');
  }
  if (!requestedRootStat.isDirectory()) {
    throw new Error('Selected scan root is not a directory.');
  }

  // realpath removes harmless `..` segments and gives every physical root one
  // stable index key. The lstat above makes sure this does not admit a root link.
  const root = normalizeAbsolutePath(await realpath(requestedRoot));
  const scanId = index.beginScan(root, randomUUID());
  const excludedDirectoryNames = new Set(
    [...(options.excludedDirectoryNames ?? DEFAULT_EXCLUDED_DIRECTORIES)].map(
      (name) => name.toLocaleLowerCase('en-US'),
    ),
  );
  const maxWarnings = Math.max(0, Math.trunc(options.maxWarnings ?? 100));
  const warnings: string[] = [];
  let suppressedWarnings = 0;
  const files: ScannedMediaFile[] = [];
  const counts: MediaScanCounts = {
    discovered: 0,
    photos: 0,
    videos: 0,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    removed: 0,
    skippedSymlinks: 0,
    skippedDirectories: 0,
    skippedUnsupported: 0,
  };

  const warn = (message: string): void => {
    if (warnings.length < maxWarnings) warnings.push(message);
    else suppressedWarnings += 1;
  };

  try {
    const pendingDirectories = [root];
    while (pendingDirectories.length > 0) {
      throwIfAborted(options.signal);
      const directoryPath = pendingDirectories.pop();
      if (!directoryPath) break;

      let directory;
      try {
        directory = await opendir(directoryPath);
      } catch (error) {
        warn(describeFsError('Could not read directory', directoryPath, error));
        continue;
      }

      try {
        for await (const entry of directory) {
          throwIfAborted(options.signal);
          const entryPath = join(directoryPath, entry.name);
          let entryStat;
          try {
            // lstat is required even when Dirent has a type: it both handles
            // filesystems with unknown dirent types and guarantees link skipping.
            entryStat = await lstat(entryPath);
          } catch (error) {
            warn(describeFsError('Could not inspect', entryPath, error));
            continue;
          }

          if (entryStat.isSymbolicLink()) {
            counts.skippedSymlinks += 1;
            continue;
          }

          if (entryStat.isDirectory()) {
            const lowerName = entry.name.toLocaleLowerCase('en-US');
            if (
              entry.name.startsWith('.') ||
              excludedDirectoryNames.has(lowerName)
            ) {
              counts.skippedDirectories += 1;
              continue;
            }
            pendingDirectories.push(entryPath);
            continue;
          }

          if (!entryStat.isFile()) continue;
          // macOS AppleDouble resource forks are metadata, never image/video evidence.
          if (entry.name.startsWith('._')) { counts.skippedUnsupported += 1; continue; }
          const extension = extname(entry.name)
            .slice(1)
            .toLocaleLowerCase('en-US');
          const mediaType = SUPPORTED_MEDIA.get(extension);
          if (!mediaType) {
            counts.skippedUnsupported += 1;
            continue;
          }

          const result = index.upsertMediaFile({
            path: entryPath,
            rootPath: root,
            relativePath: portableRelativePath(root, entryPath),
            name: basename(entryPath),
            extension,
            kind: mediaType.kind,
            mimeType: mediaType.mimeType,
            size: entryStat.size,
            mtimeMs: entryStat.mtimeMs,
            scanId,
          });
          const scannedFile: ScannedMediaFile = {
            ...result.file,
            change: result.change,
          };
          files.push(scannedFile);
          counts.discovered += 1;
          counts[mediaType.kind === 'photo' ? 'photos' : 'videos'] += 1;
          counts[result.change] += 1;
          await options.onFile?.(scannedFile);
        }
      } catch (error) {
        if ((error as { name?: unknown })?.name === 'AbortError') throw error;
        warn(
          describeFsError('Could not finish directory', directoryPath, error),
        );
      }
    }

    if (suppressedWarnings > 0) {
      warnings.push(
        `${suppressedWarnings} additional scan warnings were suppressed.`,
      );
    }
    counts.removed = index.finishScan({
      scanId,
      rootPath: root,
      status: warnings.length === 0 ? 'complete' : 'partial',
      discovered: counts.discovered,
      inserted: counts.inserted,
      updated: counts.updated,
      unchanged: counts.unchanged,
      warnings,
      // Never discard previously indexed entries after an incomplete traversal.
      pruneMissing: warnings.length === 0,
    });

    return { root, scanId, files, counts, warnings };
  } catch (error) {
    index.failScan(root, scanId, error);
    throw error;
  }
}

/** Coalesces concurrent requests for the same normalized root. */
export class MediaScanner {
  private readonly activeScans = new Map<string, Promise<MediaScanResult>>();

  private readonly index: MediaIndex;

  constructor(index: MediaIndex) {this.index = index;}

  scan(
    rootPath: string,
    options: MediaScannerOptions = {},
  ): Promise<MediaScanResult> {
    const key = normalizeAbsolutePath(rootPath);
    const active = this.activeScans.get(key);
    if (active) return active;

    const scan = scanMediaDirectory(this.index, key, options).finally(() => {
      if (this.activeScans.get(key) === scan) this.activeScans.delete(key);
    });
    this.activeScans.set(key, scan);
    return scan;
  }
}

export function isSupportedMediaFile(fileName: string): boolean {
  return SUPPORTED_MEDIA.has(
    extname(fileName).slice(1).toLocaleLowerCase('en-US'),
  );
}
