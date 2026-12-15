import { cachedFileJson } from '../media/file-cache.ts';
import { normalizeAbsolutePath } from '../storage/media-index.ts';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, type Stats } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';

const execFileAsync = promisify(execFile);

export const COPY_CHUNK_BYTES = 4 * 1024 * 1024;
export const WORKER_HASH_THRESHOLD_BYTES = 8 * 1024 * 1024;

const SOURCE_SHA256_REVISION = 'source-sha256-v1';
const SOURCE_COPY_INDEX_REVISION = 'source-copy-v1';
const MAX_COPY_INDEX_FILES = 256;

export interface FileIdentity {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export type SourcePreparationStrategy =
  | 'cow-clone'
  | 'reused-clone'
  | 'reused-copy'
  | 'stream-copy';

export interface PreparedSourceMaterial {
  sha256: string;
  strategy: SourcePreparationStrategy;
  sourceIdentity: FileIdentity;
  verifyPromise: Promise<void>;
}

export interface PrepareSourceOptions {
  disableClone?: boolean;
  disableCopyReuse?: boolean;
  disableHashCache?: boolean;
  expectedSourceIdentity?: FileIdentity;
  onVerifyCopy?: (destinationPath: string, expectedSha256: string) => Promise<string>;
}

interface VerifiedCopyRecord {
  sha256: string;
  copyPath: string;
  copyIdentity: FileIdentity;
}

const HASH_WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');

const hash = createHash('sha256');
const stream = createReadStream(workerData.filePath, { highWaterMark: workerData.chunkBytes });
stream.on('data', (chunk) => hash.update(chunk));
stream.once('error', (error) => {
  parentPort.postMessage({ error: error && error.message ? error.message : String(error) });
});
stream.once('end', () => {
  parentPort.postMessage({ digest: hash.digest('hex') });
});
`;

export function identityFromStat(info: Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>): FileIdentity {
  return {
    dev: Number(info.dev),
    ino: Number(info.ino),
    size: Number(info.size),
    mtimeMs: Number(info.mtimeMs),
    ctimeMs: Number(info.ctimeMs),
  };
}

export function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    Math.trunc(left.mtimeMs) === Math.trunc(right.mtimeMs) &&
    Math.trunc(left.ctimeMs) === Math.trunc(right.ctimeMs)
  );
}

function cacheDirectory(): string {
  return resolve(process.env.LOCAL_MEDIA_CACHE_DIR || '.data/cache/media');
}

function fileCacheKey(filePath: string, identity: FileIdentity, revision: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        filePath,
        identity.dev,
        identity.ino,
        identity.size,
        identity.mtimeMs,
        identity.ctimeMs,
        revision,
      ]),
    )
    .digest('hex');
}

async function pruneCacheFiles(directory: string, pattern: RegExp): Promise<void> {
  const names = (await readdir(directory)).filter((name) => pattern.test(name));
  if (names.length <= MAX_COPY_INDEX_FILES) return;
  const entries = await Promise.all(
    names.map(async (name) => ({ name, time: (await stat(join(directory, name))).mtimeMs })),
  );
  await Promise.all(
    entries
      .sort((a, b) => a.time - b.time)
      .slice(0, names.length - 192)
      .map((entry) => rm(join(directory, entry.name), { force: true })),
  );
}

async function writeAtomicCacheJson(
  directory: string,
  fileName: string,
  payload: unknown,
  prunePattern: RegExp,
): Promise<void> {
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = join(directory, fileName);
    const temp = join(directory, `${fileName}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(payload), { mode: 0o600 });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
    await pruneCacheFiles(directory, prunePattern);
  } catch {
    /* Cache writes are best-effort and must never block export. */
  }
}

export async function writeCachedSourceSha256(
  sourcePath: string,
  sourceStat: Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>,
  sha256: string,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) return;
  const key = fileCacheKey(sourcePath, identityFromStat(sourceStat), SOURCE_SHA256_REVISION);
  await writeAtomicCacheJson(cacheDirectory(), `${key}.json`, sha256, /^[a-f0-9]{64}\.json$/u);
}

export async function readVerifiedSourceCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
): Promise<VerifiedCopyRecord | null> {
  const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_COPY_INDEX_REVISION);
  const target = join(cacheDirectory(), `source-copy-${key}.json`);
  try {
    const parsed = JSON.parse(await readFile(target, 'utf8')) as Partial<VerifiedCopyRecord> | null;
    if (
      !parsed ||
      typeof parsed.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(parsed.sha256) ||
      typeof parsed.copyPath !== 'string' ||
      !parsed.copyIdentity ||
      typeof parsed.copyIdentity.dev !== 'number' ||
      typeof parsed.copyIdentity.ino !== 'number' ||
      typeof parsed.copyIdentity.size !== 'number' ||
      typeof parsed.copyIdentity.mtimeMs !== 'number' ||
      typeof parsed.copyIdentity.ctimeMs !== 'number'
    ) {
      return null;
    }
    return {
      sha256: parsed.sha256,
      copyPath: parsed.copyPath,
      copyIdentity: parsed.copyIdentity,
    };
  } catch {
    return null;
  }
}

export async function recordVerifiedSourceCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
  sha256: string,
  copyPath: string,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) return;
  try {
    const normalizedCopyPath = normalizeAbsolutePath(copyPath);
    const [copyStat, canonical] = await Promise.all([
      lstat(normalizedCopyPath),
      realpath(normalizedCopyPath),
    ]);
    if (!copyStat.isFile() || copyStat.isSymbolicLink()) return;
    if (normalizeAbsolutePath(canonical) !== normalizedCopyPath) return;
    const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_COPY_INDEX_REVISION);
    await writeAtomicCacheJson(
      cacheDirectory(),
      `source-copy-${key}.json`,
      {
        sha256,
        copyPath: normalizedCopyPath,
        copyIdentity: identityFromStat(copyStat),
      } satisfies VerifiedCopyRecord,
      /^source-copy-[a-f0-9]{64}\.json$/u,
    );
  } catch {
    /* Verified copy index updates are best-effort. */
  }
}

async function sha256Stream(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const stream = createReadStream(filePath, { highWaterMark: COPY_CHUNK_BYTES });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', rejectPromise);
    stream.once('end', resolvePromise);
  });
  return hash.digest('hex');
}

function sha256InWorker(filePath: string): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const worker = new Worker(HASH_WORKER_CODE, {
      eval: true,
      workerData: { filePath, chunkBytes: COPY_CHUNK_BYTES },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      void worker.terminate().catch(() => {});
      fn();
    };
    worker.once('message', (msg: { digest?: string; error?: string }) => {
      if (msg.error) finish(() => rejectPromise(new Error(msg.error)));
      else if (typeof msg.digest === 'string') finish(() => resolvePromise(msg.digest!));
      else finish(() => rejectPromise(new Error('SHA-256 worker returned empty result.')));
    });
    worker.once('error', (error) => finish(() => rejectPromise(error)));
    worker.once('exit', (code) => {
      if (!settled) finish(() => rejectPromise(new Error(`SHA-256 worker exited unexpectedly (${code}).`)));
    });
  });
}

export async function sha256File(
  filePath: string,
  options: { sizeBytes?: number; forceWorker?: boolean } = {},
): Promise<string> {
  let sizeBytes = options.sizeBytes;
  if (sizeBytes === undefined && !options.forceWorker) {
    try {
      sizeBytes = (await stat(filePath)).size;
    } catch {
      sizeBytes = undefined;
    }
  }
  const useWorker =
    options.forceWorker === true ||
    (sizeBytes !== undefined && sizeBytes >= WORKER_HASH_THRESHOLD_BYTES);
  if (!useWorker) return sha256Stream(filePath);
  try {
    return await sha256InWorker(filePath);
  } catch {
    return sha256Stream(filePath);
  }
}

export async function tryCloneFile(
  sourcePath: string,
  destinationPath: string,
  sourceStat?: Stats,
  destDirStat?: Stats,
): Promise<boolean> {
  try {
    const srcStat = sourceStat ?? (await lstat(sourcePath));
    if (!srcStat.isFile() || srcStat.isSymbolicLink()) return false;
    const dstDir = destDirStat ?? (await stat(dirname(destinationPath)));
    if (srcStat.dev !== dstDir.dev) return false;
    const srcIdentity = identityFromStat(srcStat);

    if (process.platform === 'darwin') {
      await execFileAsync('/bin/cp', ['-c', '--', sourcePath, destinationPath], {
        windowsHide: true,
      });
    } else {
      await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE_FORCE);
    }

    const [dstStat, srcAfter] = await Promise.all([
      lstat(destinationPath),
      lstat(sourcePath),
    ]);
    if (
      !dstStat.isFile() ||
      dstStat.isSymbolicLink() ||
      dstStat.size !== srcStat.size ||
      !sameFileIdentity(srcIdentity, identityFromStat(srcAfter))
    ) {
      await rm(destinationPath, { force: true }).catch(() => {});
      return false;
    }
    return true;
  } catch {
    await rm(destinationPath, { force: true }).catch(() => {});
    return false;
  }
}

async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  length: number,
): Promise<void> {
  let written = 0;
  while (written < length) {
    const step = await handle.write(buffer, written, length - written);
    if (step.bytesWritten <= 0) {
      throw new Error('写入原片副本失败，磁盘未接收全部数据。');
    }
    written += step.bytesWritten;
  }
}

/** 4 MiB double-buffered copy with concurrent single-pass source SHA-256. */
export async function streamCopyAndHash(
  sourcePath: string,
  destinationPath: string,
): Promise<{ sourceSha256: string; bytesCopied: number }> {
  const sourceHash = createHash('sha256');
  let bytesCopied = 0;
  const src = await open(sourcePath, 'r');
  try {
    const dst = await open(destinationPath, 'w');
    try {
      let activeBuf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      let standbyBuf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      let current = await src.read(activeBuf, 0, COPY_CHUNK_BYTES, null);
      while (current.bytesRead > 0) {
        const bytesRead = current.bytesRead;
        const slice = bytesRead === activeBuf.length ? activeBuf : activeBuf.subarray(0, bytesRead);
        bytesCopied += bytesRead;
        const nextReadPromise = src.read(standbyBuf, 0, COPY_CHUNK_BYTES, null);
        const writePromise = writeAll(dst, slice, bytesRead);
        sourceHash.update(slice);
        const [nextRead] = await Promise.all([nextReadPromise, writePromise]);
        current = nextRead;
        const swap = activeBuf;
        activeBuf = standbyBuf;
        standbyBuf = swap;
      }
    } finally {
      await dst.close();
    }
  } finally {
    await src.close();
  }
  return { sourceSha256: sourceHash.digest('hex'), bytesCopied };
}

async function assertSourceUnchanged(
  sourcePath: string,
  expectedIdentity: FileIdentity,
): Promise<void> {
  const after = await lstat(sourcePath);
  if (!after.isFile() || after.isSymbolicLink()) {
    throw new Error('Indexed source is not a regular file.');
  }
  if (!sameFileIdentity(expectedIdentity, identityFromStat(after))) {
    throw new Error('Source changed after scanning; scan again before export.');
  }
}

async function resolveUsableVerifiedCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
  destDirDev: number,
): Promise<VerifiedCopyRecord | null> {
  const record = await readVerifiedSourceCopy(sourcePath, sourceIdentity);
  if (!record) return null;
  try {
    const normalizedPath = normalizeAbsolutePath(record.copyPath);
    const [copyStat, canonical] = await Promise.all([
      lstat(normalizedPath),
      realpath(normalizedPath),
    ]);
    if (!copyStat.isFile() || copyStat.isSymbolicLink()) return null;
    if (normalizeAbsolutePath(canonical) !== normalizedPath) return null;
    if (copyStat.dev !== destDirDev) return null;
    if (!sameFileIdentity(identityFromStat(copyStat), record.copyIdentity)) return null;
    return { ...record, copyPath: normalizedPath };
  } catch {
    return null;
  }
}

export async function canPrepareSourceFast(
  sourcePath: string,
  destinationDir: string,
): Promise<boolean> {
  try {
    const [srcStat, dstDirStat] = await Promise.all([
      lstat(sourcePath),
      stat(destinationDir),
    ]);
    if (!srcStat.isFile() || srcStat.isSymbolicLink()) return false;
    if (srcStat.dev === dstDirStat.dev) return true;
    const reusable = await resolveUsableVerifiedCopy(
      sourcePath,
      identityFromStat(srcStat),
      Number(dstDirStat.dev),
    );
    return reusable !== null;
  } catch {
    return false;
  }
}

function buildVerifyPromise(
  destinationPath: string,
  expectedSha256: string,
  sourcePath: string,
  sourceStat: Stats,
  sizeBytes: number,
  options: PrepareSourceOptions,
): Promise<void> {
  const verifyPromise = (async () => {
    const actualSha256 = options.onVerifyCopy
      ? await options.onVerifyCopy(destinationPath, expectedSha256)
      : await sha256File(destinationPath, { sizeBytes });
    if (actualSha256 !== expectedSha256) {
      throw new Error('原片复制校验失败，请重新导出。');
    }
    if (!options.disableHashCache) {
      await writeCachedSourceSha256(sourcePath, sourceStat, expectedSha256);
    }
  })();
  // Avoid Node unhandledRejection if a parallel stage rejects before verifyPromise is awaited.
  verifyPromise.catch(() => {});
  return verifyPromise;
}

export async function prepareSourceMaterial(
  sourcePath: string,
  destinationPath: string,
  options: PrepareSourceOptions = {},
): Promise<PreparedSourceMaterial> {
  const [srcStat, dstDirStat] = await Promise.all([
    lstat(sourcePath),
    stat(dirname(destinationPath)),
  ]);
  if (!srcStat.isFile() || srcStat.isSymbolicLink()) {
    throw new Error('Indexed source is not a regular file.');
  }
  const sourceIdentity = identityFromStat(srcStat);
  if (
    options.expectedSourceIdentity &&
    !sameFileIdentity(options.expectedSourceIdentity, sourceIdentity)
  ) {
    throw new Error('Source changed after scanning; scan again before export.');
  }

  // 1. Same-volume CoW clone: zero physical data write + single-pass or cached SHA-256.
  if (!options.disableClone && srcStat.dev === dstDirStat.dev) {
    const cloned = await tryCloneFile(sourcePath, destinationPath, srcStat, dstDirStat);
    if (cloned) {
      const computeHash = () => sha256File(destinationPath, { sizeBytes: srcStat.size });
      const hash = options.disableHashCache
        ? await computeHash()
        : await cachedFileJson(sourcePath, SOURCE_SHA256_REVISION, computeHash);
      await assertSourceUnchanged(sourcePath, sourceIdentity);
      return {
        sha256: hash,
        strategy: 'cow-clone',
        sourceIdentity,
        verifyPromise: Promise.resolve(),
      };
    }
  }

  // 2. Same-volume previously verified copy reuse (critical for cross-volume external SD sources).
  if (!options.disableCopyReuse) {
    const reusable = await resolveUsableVerifiedCopy(
      sourcePath,
      sourceIdentity,
      Number(dstDirStat.dev),
    );
    if (reusable) {
      if (!options.disableClone) {
        const copyStat = await lstat(reusable.copyPath);
        const cloned = await tryCloneFile(reusable.copyPath, destinationPath, copyStat, dstDirStat);
        if (cloned) {
          await assertSourceUnchanged(sourcePath, sourceIdentity);
          return {
            sha256: reusable.sha256,
            strategy: 'reused-clone',
            sourceIdentity,
            verifyPromise: Promise.resolve(),
          };
        }
      }
      const { sourceSha256 } = await streamCopyAndHash(reusable.copyPath, destinationPath);
      if (sourceSha256 === reusable.sha256) {
        await assertSourceUnchanged(sourcePath, sourceIdentity);
        const verifyPromise = buildVerifyPromise(
          destinationPath,
          reusable.sha256,
          sourcePath,
          srcStat,
          srcStat.size,
          options,
        );
        return {
          sha256: reusable.sha256,
          strategy: 'reused-copy',
          sourceIdentity,
          verifyPromise,
        };
      }
      await rm(destinationPath, { force: true }).catch(() => {});
    }
  }

  // 3. Universal fallback: 4 MiB double-buffered copy + asynchronous read-back verification.
  const { sourceSha256 } = await streamCopyAndHash(sourcePath, destinationPath);
  await assertSourceUnchanged(sourcePath, sourceIdentity);
  const verifyPromise = buildVerifyPromise(
    destinationPath,
    sourceSha256,
    sourcePath,
    srcStat,
    srcStat.size,
    options,
  );
  return {
    sha256: sourceSha256,
    strategy: 'stream-copy',
    sourceIdentity,
    verifyPromise,
  };
}
