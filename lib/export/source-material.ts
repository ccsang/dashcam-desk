import { normalizeAbsolutePath } from '../storage/media-index.ts';
import { execFile } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { type BigIntStats, constants, createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  link,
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

export const SOURCE_SHA256_REVISION = 'source-sha256-v2';
export const SOURCE_COPY_INDEX_REVISION = 'source-copy-v2';
const MAX_CACHE_ENTRIES = 256;
const MAC_KEY_FILE_NAME = '.cache-mac.key';

export interface FileIdentity {
  dev: string;
  ino: string;
  size: string;
  mtimeNs: string;
  ctimeNs: string;
}

export type SourcePreparationStrategy =
  | 'cow-clone'
  | 'reused-clone'
  | 'reused-hardlink'
  | 'reused-copy'
  | 'stream-copy';

export interface PreparedSourceMaterial {
  sha256: string;
  strategy: SourcePreparationStrategy;
  sourceIdentity: FileIdentity;
  copyIdentity?: FileIdentity;
  verify: () => Promise<void>;
}

export interface PrepareSourceOptions {
  disableClone?: boolean;
  disableHardlink?: boolean;
  disableCopyReuse?: boolean;
  disableHashCache?: boolean;
  expectedSourceIdentity?: FileIdentity;
  probeCloneSupport?: (sourcePath: string, destinationDir: string) => Promise<boolean>;
  onAfterCopy?: (destinationPath: string, sourceIdentity: FileIdentity) => Promise<void> | void;
  onVerifyCopy?: (destinationPath: string, expectedSha256: string) => Promise<string>;
}

interface SourceSha256CacheRecord {
  revision: typeof SOURCE_SHA256_REVISION;
  sourcePath: string;
  sourceIdentity: FileIdentity;
  sha256: string;
  mac?: string;
}

interface VerifiedCopyRecord {
  revision: typeof SOURCE_COPY_INDEX_REVISION;
  sourcePath: string;
  sourceIdentity: FileIdentity;
  sha256: string;
  copyPath: string;
  copyIdentity: FileIdentity;
  mac?: string;
}

const HASH_WORKER_CODE = `
const { parentPort } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const fs = require('node:fs');

let reusableBuf = null;
parentPort.on('message', (msg) => {
  let fd;
  try {
    if (!reusableBuf || reusableBuf.length !== msg.chunkBytes) {
      reusableBuf = Buffer.allocUnsafe(msg.chunkBytes);
    }
    fd = fs.openSync(msg.filePath, 'r');
    const hash = createHash('sha256');
    while (true) {
      const bytesRead = fs.readSync(fd, reusableBuf, 0, reusableBuf.length, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === reusableBuf.length ? reusableBuf : reusableBuf.subarray(0, bytesRead));
    }
    const digest = hash.digest('hex');
    fs.closeSync(fd);
    fd = undefined;
    parentPort.postMessage({ id: msg.id, digest });
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    parentPort.postMessage({ id: msg.id, error: error && error.message ? error.message : String(error) });
  }
});
`;

export function identityFromStat(
  info: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'>,
): FileIdentity {
  return {
    dev: info.dev.toString(),
    ino: info.ino.toString(),
    size: info.size.toString(),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
  };
}

export function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function isValidFileIdentity(value: unknown): value is FileIdentity {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.dev === 'string' &&
    typeof candidate.ino === 'string' &&
    typeof candidate.size === 'string' &&
    typeof candidate.mtimeNs === 'string' &&
    typeof candidate.ctimeNs === 'string' &&
    /^\d+$/u.test(candidate.dev) &&
    /^\d+$/u.test(candidate.ino) &&
    /^\d+$/u.test(candidate.size) &&
    /^-?\d+$/u.test(candidate.mtimeNs) &&
    /^-?\d+$/u.test(candidate.ctimeNs)
  );
}

export async function readSourceIdentity(sourcePath: string): Promise<FileIdentity> {
  const info = await lstat(sourcePath, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Indexed source is not a regular file.');
  }
  return identityFromStat(info);
}

function cacheDirectory(): string {
  return resolve(process.env.LOCAL_MEDIA_CACHE_DIR || '.data/cache/media');
}

const macKeyPromises = new Map<string, Promise<Buffer>>();

async function readValidatedMacHex(keyPath: string): Promise<Buffer | null> {
  try {
    const hex = (await readFile(keyPath, 'utf8')).trim();
    if (/^[a-f0-9]{64}$/u.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  } catch {
    /* Key file absent or unreadable. */
  }
  return null;
}

async function getCacheMacKey(directory: string): Promise<Buffer> {
  const existing = macKeyPromises.get(directory);
  if (existing) return existing;
  const load = (async () => {
    const keyPath = join(directory, MAC_KEY_FILE_NAME);
    const present = await readValidatedMacHex(keyPath);
    if (present) return present;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const fresh = randomBytes(32);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(keyPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      await handle.writeFile(`${fresh.toString('hex')}\n`, 'utf8');
      return fresh;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const winner = await readValidatedMacHex(keyPath);
        if (winner) return winner;
      }
      throw error;
    } finally {
      await handle?.close().catch(() => {});
    }
  })();
  macKeyPromises.set(directory, load);
  void load.catch(() => macKeyPromises.delete(directory));
  return load;
}

function macInputForSha256(record: Omit<SourceSha256CacheRecord, 'mac'>): string {
  return JSON.stringify([
    record.revision,
    record.sourcePath,
    record.sourceIdentity.dev,
    record.sourceIdentity.ino,
    record.sourceIdentity.size,
    record.sourceIdentity.mtimeNs,
    record.sourceIdentity.ctimeNs,
    record.sha256,
  ]);
}

function macInputForVerifiedCopy(record: Omit<VerifiedCopyRecord, 'mac'>): string {
  return JSON.stringify([
    record.revision,
    record.sourcePath,
    record.sourceIdentity.dev,
    record.sourceIdentity.ino,
    record.sourceIdentity.size,
    record.sourceIdentity.mtimeNs,
    record.sourceIdentity.ctimeNs,
    record.sha256,
    record.copyPath,
    record.copyIdentity.dev,
    record.copyIdentity.ino,
    record.copyIdentity.size,
    record.copyIdentity.mtimeNs,
    record.copyIdentity.ctimeNs,
  ]);
}

function signMac(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('hex');
}

function verifyMac(key: Buffer, payload: string, mac: unknown): boolean {
  if (typeof mac !== 'string' || !/^[a-f0-9]{64}$/u.test(mac)) return false;
  const expected = createHmac('sha256', key).update(payload).digest();
  const actual = Buffer.from(mac, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function fileCacheKey(filePath: string, identity: FileIdentity, revision: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        filePath,
        identity.dev,
        identity.ino,
        identity.size,
        identity.mtimeNs,
        identity.ctimeNs,
        revision,
      ]),
    )
    .digest('hex');
}

async function pruneCacheFiles(directory: string, pattern: RegExp): Promise<void> {
  const names = (await readdir(directory)).filter((name) => pattern.test(name));
  if (names.length <= MAX_CACHE_ENTRIES) return;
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

export async function readCachedSourceSha256(
  sourcePath: string,
  sourceIdentity: FileIdentity,
): Promise<string | null> {
  const dir = cacheDirectory();
  const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_SHA256_REVISION);
  const target = join(dir, `source-sha256-${key}.json`);
  try {
    const parsed = JSON.parse(await readFile(target, 'utf8')) as Partial<SourceSha256CacheRecord> | null;
    if (
      !parsed ||
      parsed.revision !== SOURCE_SHA256_REVISION ||
      parsed.sourcePath !== sourcePath ||
      !isValidFileIdentity(parsed.sourceIdentity) ||
      !sameFileIdentity(parsed.sourceIdentity, sourceIdentity) ||
      typeof parsed.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(parsed.sha256)
    ) {
      return null;
    }
    const macKey = await getCacheMacKey(dir);
    const unsigned: Omit<SourceSha256CacheRecord, 'mac'> = {
      revision: parsed.revision,
      sourcePath: parsed.sourcePath,
      sourceIdentity: parsed.sourceIdentity,
      sha256: parsed.sha256,
    };
    if (!verifyMac(macKey, macInputForSha256(unsigned), parsed.mac)) {
      return null;
    }
    return parsed.sha256;
  } catch {
    return null;
  }
}

export async function writeCachedSourceSha256(
  sourcePath: string,
  sourceIdentity: FileIdentity,
  sha256: string,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) return;
  const dir = cacheDirectory();
  const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_SHA256_REVISION);
  try {
    const macKey = await getCacheMacKey(dir);
    const unsigned: Omit<SourceSha256CacheRecord, 'mac'> = {
      revision: SOURCE_SHA256_REVISION,
      sourcePath,
      sourceIdentity,
      sha256,
    };
    await writeAtomicCacheJson(
      dir,
      `source-sha256-${key}.json`,
      { ...unsigned, mac: signMac(macKey, macInputForSha256(unsigned)) } satisfies SourceSha256CacheRecord,
      /^source-sha256-[a-f0-9]{64}\.json$/u,
    );
  } catch {
    /* Cache writes are best-effort. */
  }
}

export async function readVerifiedSourceCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
): Promise<VerifiedCopyRecord | null> {
  const dir = cacheDirectory();
  const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_COPY_INDEX_REVISION);
  const target = join(dir, `source-copy-${key}.json`);
  try {
    const parsed = JSON.parse(await readFile(target, 'utf8')) as Partial<VerifiedCopyRecord> | null;
    if (
      !parsed ||
      parsed.revision !== SOURCE_COPY_INDEX_REVISION ||
      parsed.sourcePath !== sourcePath ||
      !isValidFileIdentity(parsed.sourceIdentity) ||
      !sameFileIdentity(parsed.sourceIdentity, sourceIdentity) ||
      typeof parsed.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/u.test(parsed.sha256) ||
      typeof parsed.copyPath !== 'string' ||
      !isValidFileIdentity(parsed.copyIdentity) ||
      parsed.copyIdentity.size !== sourceIdentity.size
    ) {
      return null;
    }
    const macKey = await getCacheMacKey(dir);
    const unsigned: Omit<VerifiedCopyRecord, 'mac'> = {
      revision: parsed.revision,
      sourcePath: parsed.sourcePath,
      sourceIdentity: parsed.sourceIdentity,
      sha256: parsed.sha256,
      copyPath: parsed.copyPath,
      copyIdentity: parsed.copyIdentity,
    };
    if (!verifyMac(macKey, macInputForVerifiedCopy(unsigned), parsed.mac)) {
      return null;
    }
    return { ...unsigned, mac: parsed.mac };
  } catch {
    return null;
  }
}

export async function recordVerifiedSourceCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
  sha256: string,
  copyPath: string,
  expectedCopyIdentity?: FileIdentity,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) return;
  try {
    const normalizedCopyPath = normalizeAbsolutePath(copyPath);
    const [copyStat, canonical] = await Promise.all([
      lstat(normalizedCopyPath, { bigint: true }),
      realpath(normalizedCopyPath),
    ]);
    if (!copyStat.isFile() || copyStat.isSymbolicLink()) return;
    if (normalizeAbsolutePath(canonical) !== normalizedCopyPath) return;
    const copyIdentity = identityFromStat(copyStat);
    if (copyIdentity.size !== sourceIdentity.size) return;
    if (expectedCopyIdentity && !sameFileIdentity(copyIdentity, expectedCopyIdentity)) {
      return;
    }
    const dir = cacheDirectory();
    const macKey = await getCacheMacKey(dir);
    const key = fileCacheKey(sourcePath, sourceIdentity, SOURCE_COPY_INDEX_REVISION);
    const unsigned: Omit<VerifiedCopyRecord, 'mac'> = {
      revision: SOURCE_COPY_INDEX_REVISION,
      sourcePath,
      sourceIdentity,
      sha256,
      copyPath: normalizedCopyPath,
      copyIdentity,
    };
    await writeAtomicCacheJson(
      dir,
      `source-copy-${key}.json`,
      { ...unsigned, mac: signMac(macKey, macInputForVerifiedCopy(unsigned)) } satisfies VerifiedCopyRecord,
      /^source-copy-[a-f0-9]{64}\.json$/u,
    );
  } catch {
    /* Verified copy index updates are best-effort. */
  }
}

async function sha256Stream(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const stream = createReadStream(filePath, {
      highWaterMark: COPY_CHUNK_BYTES,
      autoClose: true,
    });
    let ended = false;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      resolvePromise();
    };
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', fail);
    stream.once('end', () => {
      ended = true;
    });
    stream.once('close', () => {
      if (ended) succeed();
      else fail(new Error('文件流在读取完成前意外关闭。'));
    });
  });
  return hash.digest('hex');
}

const MAX_HASH_WORKERS = 2;
interface HashWorkerSlot {
  worker: Worker;
  busy: boolean;
}
interface HashWorkerJob {
  id: number;
  filePath: string;
  chunkBytes: number;
  resolve: (digest: string) => void;
  reject: (error: Error) => void;
}
const hashWorkerPool: HashWorkerSlot[] = [];
const hashWorkerQueue: HashWorkerJob[] = [];
let nextHashJobId = 1;

function dispatchHashJobs(): void {
  while (hashWorkerQueue.length > 0) {
    let slot = hashWorkerPool.find((candidate) => !candidate.busy);
    if (!slot && hashWorkerPool.length < MAX_HASH_WORKERS) {
      const worker = new Worker(HASH_WORKER_CODE, { eval: true });
      worker.unref();
      slot = { worker, busy: false };
      hashWorkerPool.push(slot);
    }
    if (!slot) return;
    const job = hashWorkerQueue.shift()!;
    slot.busy = true;
    slot.worker.ref();
    const activeSlot = slot;
    let settled = false;
    const cleanupListeners = () => {
      activeSlot.worker.off('message', onMessage);
      activeSlot.worker.off('error', onError);
      activeSlot.worker.off('exit', onExit);
    };
    const finish = (ok: boolean, value: string | Error, dropWorker = false) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (dropWorker) {
        const idx = hashWorkerPool.indexOf(activeSlot);
        if (idx >= 0) hashWorkerPool.splice(idx, 1);
        void activeSlot.worker.terminate().catch(() => {});
      } else {
        activeSlot.busy = false;
        activeSlot.worker.unref();
      }
      if (ok) job.resolve(value as string);
      else job.reject(value as Error);
      dispatchHashJobs();
    };
    const onMessage = (msg: { id?: number; digest?: string; error?: string }) => {
      if (msg.id !== job.id) return;
      if (msg.error) finish(false, new Error(msg.error));
      else if (typeof msg.digest === 'string') finish(true, msg.digest);
      else finish(false, new Error('SHA-256 worker returned empty result.'));
    };
    const onError = (error: Error) => finish(false, error, true);
    const onExit = (code: number) => finish(false, new Error(`SHA-256 worker exited unexpectedly (${code}).`), true);
    activeSlot.worker.on('message', onMessage);
    activeSlot.worker.once('error', onError);
    activeSlot.worker.once('exit', onExit);
    activeSlot.worker.postMessage({ id: job.id, filePath: job.filePath, chunkBytes: job.chunkBytes });
  }
}

function sha256InWorker(filePath: string): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    hashWorkerQueue.push({
      id: nextHashJobId++,
      filePath,
      chunkBytes: COPY_CHUNK_BYTES,
      resolve: resolvePromise,
      reject: rejectPromise,
    });
    dispatchHashJobs();
  });
}

export async function sha256File(
  filePath: string,
  options: { sizeBytes?: number; forceWorker?: boolean; strictWorker?: boolean } = {},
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
  } catch (error) {
    if (options.strictWorker) throw error;
    return sha256Stream(filePath);
  }
}

const apfsSupportByDev = new Map<string, Promise<boolean>>();

function isApfsVolume(dirPath: string, devKey: string): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false);
  const existing = apfsSupportByDev.get(devKey);
  if (existing) return existing;
  const check = execFileAsync('df', ['-T', 'apfs', dirPath], { windowsHide: true })
    .then(() => true)
    .catch(() => false);
  apfsSupportByDev.set(devKey, check);
  return check;
}

async function supportsVerifiedCowClone(
  sourcePath: string,
  destinationDir: string,
  srcDev: bigint,
  dstDev: bigint,
  probeCloneSupport?: (sourcePath: string, destinationDir: string) => Promise<boolean>,
): Promise<boolean> {
  if (srcDev !== dstDev) return false;
  if (probeCloneSupport) return probeCloneSupport(sourcePath, destinationDir);
  if (process.platform === 'darwin') {
    return isApfsVolume(destinationDir, dstDev.toString());
  }
  return process.platform !== 'win32';
}

export async function tryCloneFile(
  sourcePath: string,
  destinationPath: string,
  sourceStat?: BigIntStats,
  destDirStat?: BigIntStats,
  options: {
    expectedSourceIdentity?: FileIdentity;
    probeCloneSupport?: (sourcePath: string, destinationDir: string) => Promise<boolean>;
  } = {},
): Promise<FileIdentity | null> {
  try {
    const srcStat = sourceStat ?? (await lstat(sourcePath, { bigint: true }));
    if (!srcStat.isFile() || srcStat.isSymbolicLink()) return null;
    const dstDirPath = dirname(destinationPath);
    const dstDir = destDirStat ?? (await stat(dstDirPath, { bigint: true }));
    const srcIdentity = options.expectedSourceIdentity ?? identityFromStat(srcStat);
    if (
      options.expectedSourceIdentity &&
      !sameFileIdentity(identityFromStat(srcStat), options.expectedSourceIdentity)
    ) {
      return null;
    }

    const canCow = await supportsVerifiedCowClone(
      sourcePath,
      dstDirPath,
      srcStat.dev,
      dstDir.dev,
      options.probeCloneSupport,
    );
    if (!canCow) return null;

    if (process.platform === 'darwin') {
      await execFileAsync('/bin/cp', ['-c', '--', sourcePath, destinationPath], {
        windowsHide: true,
      });
    } else {
      await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE_FORCE);
    }

    const [dstStat, srcAfter] = await Promise.all([
      lstat(destinationPath, { bigint: true }),
      lstat(sourcePath, { bigint: true }),
    ]);
    if (
      !dstStat.isFile() ||
      dstStat.isSymbolicLink() ||
      dstStat.size !== BigInt(srcIdentity.size) ||
      !sameFileIdentity(srcIdentity, identityFromStat(srcAfter))
    ) {
      await rm(destinationPath, { force: true }).catch(() => {});
      return null;
    }
    return identityFromStat(dstStat);
  } catch {
    await rm(destinationPath, { force: true }).catch(() => {});
    return null;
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
): Promise<{ sourceSha256: string; bytesCopied: bigint }> {
  const sourceHash = createHash('sha256');
  let bytesCopied = BigInt(0);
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
        bytesCopied += BigInt(bytesRead);
        const nextReadPromise = src.read(standbyBuf, 0, COPY_CHUNK_BYTES, null);
        const writePromise = writeAll(dst, slice, bytesRead);
        sourceHash.update(slice);
        const results = await Promise.allSettled([nextReadPromise, writePromise]);
        const failed = results.find((result) => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        current = (results[0] as PromiseFulfilledResult<typeof current>).value;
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
  const after = await lstat(sourcePath, { bigint: true });
  if (!after.isFile() || after.isSymbolicLink()) {
    throw new Error('Indexed source is not a regular file.');
  }
  if (!sameFileIdentity(expectedIdentity, identityFromStat(after))) {
    throw new Error('Source changed after scanning; scan again before export.');
  }
}

async function assertCopiedLength(
  destinationPath: string,
  bytesCopied: bigint,
  expectedSize: bigint,
): Promise<FileIdentity> {
  const dstStat = await lstat(destinationPath, { bigint: true });
  if (
    !dstStat.isFile() ||
    dstStat.isSymbolicLink() ||
    bytesCopied !== expectedSize ||
    dstStat.size !== expectedSize
  ) {
    await rm(destinationPath, { force: true }).catch(() => {});
    throw new Error('原片复制长度校验失败，请重新导出。');
  }
  return identityFromStat(dstStat);
}

async function tryHardlinkVerifiedCopy(
  verifiedCopyPath: string,
  destinationPath: string,
  expectedCopyIdentity: FileIdentity,
): Promise<FileIdentity | null> {
  try {
    const beforeStat = await lstat(verifiedCopyPath, { bigint: true });
    if (!beforeStat.isFile() || beforeStat.isSymbolicLink()) return null;
    if (!sameFileIdentity(identityFromStat(beforeStat), expectedCopyIdentity)) return null;
    await link(verifiedCopyPath, destinationPath);
    if (process.platform !== 'win32') {
      await chmod(destinationPath, 0o444).catch(() => {});
    }
    const [dstStat, srcAfter] = await Promise.all([
      lstat(destinationPath, { bigint: true }),
      lstat(verifiedCopyPath, { bigint: true }),
    ]);
    if (
      !dstStat.isFile() ||
      dstStat.isSymbolicLink() ||
      dstStat.dev !== beforeStat.dev ||
      dstStat.ino !== beforeStat.ino ||
      dstStat.size !== beforeStat.size ||
      dstStat.mtimeNs !== beforeStat.mtimeNs ||
      srcAfter.ino !== beforeStat.ino ||
      srcAfter.size !== beforeStat.size ||
      srcAfter.mtimeNs !== beforeStat.mtimeNs
    ) {
      await rm(destinationPath, { force: true }).catch(() => {});
      return null;
    }
    return identityFromStat(dstStat);
  } catch {
    await rm(destinationPath, { force: true }).catch(() => {});
    return null;
  }
}

function sameImmutableInode(left: FileIdentity, right: FileIdentity): boolean {
  // Note: hardlink creation/chmod updates ctimeNs on POSIX while dev/ino/size/mtimeNs remain invariant.
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs
  );
}

async function resolveUsableVerifiedCopy(
  sourcePath: string,
  sourceIdentity: FileIdentity,
  destDirDev: bigint,
): Promise<VerifiedCopyRecord | null> {
  const record = await readVerifiedSourceCopy(sourcePath, sourceIdentity);
  if (!record) return null;
  const trustedSourceHash = await readCachedSourceSha256(sourcePath, sourceIdentity);
  if (trustedSourceHash !== record.sha256) return null;
  try {
    const normalizedPath = normalizeAbsolutePath(record.copyPath);
    const [copyStat, canonical] = await Promise.all([
      lstat(normalizedPath, { bigint: true }),
      realpath(normalizedPath),
    ]);
    if (!copyStat.isFile() || copyStat.isSymbolicLink()) return null;
    if (normalizeAbsolutePath(canonical) !== normalizedPath) return null;
    if (copyStat.dev !== destDirDev) return null;
    const currentCopyIdentity = identityFromStat(copyStat);
    if (!sameImmutableInode(currentCopyIdentity, record.copyIdentity)) return null;
    return { ...record, copyPath: normalizedPath, copyIdentity: currentCopyIdentity };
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
      lstat(sourcePath, { bigint: true }),
      stat(destinationDir, { bigint: true }),
    ]);
    if (!srcStat.isFile() || srcStat.isSymbolicLink()) return false;
    if (await supportsVerifiedCowClone(sourcePath, destinationDir, srcStat.dev, dstDirStat.dev)) {
      return true;
    }
    const reusable = await resolveUsableVerifiedCopy(
      sourcePath,
      identityFromStat(srcStat),
      dstDirStat.dev,
    );
    return reusable !== null;
  } catch {
    return false;
  }
}

async function runStreamCopyAndVerify(
  sourcePath: string,
  destinationPath: string,
  sourceIdentity: FileIdentity,
  expectedSizeBytes: bigint,
  options: PrepareSourceOptions,
): Promise<{ sha256: string; copyIdentity: FileIdentity }> {
  const { sourceSha256, bytesCopied } = await streamCopyAndHash(sourcePath, destinationPath);
  const copyIdentity = await assertCopiedLength(
    destinationPath,
    bytesCopied,
    expectedSizeBytes,
  );
  if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
  await assertSourceUnchanged(sourcePath, sourceIdentity);
  const sizeNum = Number(expectedSizeBytes);
  const actualSha256 = options.onVerifyCopy
    ? await options.onVerifyCopy(destinationPath, sourceSha256)
    : await sha256File(destinationPath, { sizeBytes: sizeNum });
  if (actualSha256 !== sourceSha256) {
    throw new Error('原片复制校验失败，请重新导出。');
  }
  const verifiedCopyIdentity = await readSourceIdentity(destinationPath);
  if (!sameFileIdentity(copyIdentity, verifiedCopyIdentity)) {
    throw new Error('原片复制校验失败，请重新导出。');
  }
  await assertSourceUnchanged(sourcePath, sourceIdentity);
  if (!options.disableHashCache) {
    await writeCachedSourceSha256(sourcePath, sourceIdentity, sourceSha256);
  }
  return { sha256: sourceSha256, copyIdentity: verifiedCopyIdentity };
}

export async function prepareSourceMaterial(
  sourcePath: string,
  destinationPath: string,
  options: PrepareSourceOptions = {},
): Promise<PreparedSourceMaterial> {
  const [srcStat, dstDirStat] = await Promise.all([
    lstat(sourcePath, { bigint: true }),
    stat(dirname(destinationPath), { bigint: true }),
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
  const expectedSizeNumber = Number(srcStat.size);

  // 1. Verified CoW clone on confirmed same-volume APFS/CoW filesystem.
  if (!options.disableClone && srcStat.dev === dstDirStat.dev) {
    const clonedIdentity = await tryCloneFile(sourcePath, destinationPath, srcStat, dstDirStat, {
      expectedSourceIdentity: sourceIdentity,
      probeCloneSupport: options.probeCloneSupport,
    });
    if (clonedIdentity) {
      if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
      await assertSourceUnchanged(sourcePath, sourceIdentity);
      const result: PreparedSourceMaterial = {
        sha256: '',
        strategy: 'cow-clone',
        sourceIdentity,
        copyIdentity: clonedIdentity,
        verify: async () => {
          if (options.onVerifyCopy) {
            // When a custom verifier hook is supplied, verify both source and destination independently
            // and await both readers before propagating errors so no reader outlives cleanup.
            const hashes = [
              options.onVerifyCopy(destinationPath, ''),
              sha256File(sourcePath, { sizeBytes: expectedSizeNumber }),
            ] as const;
            for (const h of hashes) h.catch(() => {});
            const [dstDigest, srcDigest] = await Promise.all(hashes).catch(async (error) => {
              await Promise.allSettled(hashes);
              throw error;
            });
            if (dstDigest !== srcDigest) {
              await rm(destinationPath, { force: true }).catch(() => {});
              throw new Error('原片复制校验失败，请重新导出。');
            }
            await assertSourceUnchanged(sourcePath, sourceIdentity);
            const finalCopyIdentity = await readSourceIdentity(destinationPath);
            if (!sameFileIdentity(clonedIdentity, finalCopyIdentity)) {
              await rm(destinationPath, { force: true }).catch(() => {});
              throw new Error('原片复制校验失败，请重新导出。');
            }
            result.sha256 = dstDigest;
            result.copyIdentity = finalCopyIdentity;
            if (!options.disableHashCache) {
              await writeCachedSourceSha256(sourcePath, sourceIdentity, dstDigest);
            }
            return;
          }

          // Production APFS/CoW fast path: clone shares physical extents atomically.
          // Reuse HMAC-authenticated SHA-256 cache when present; otherwise hash destination once
          // and confirm source & destination identities remain unchanged.
          const cachedDigest = options.disableHashCache
            ? null
            : await readCachedSourceSha256(sourcePath, sourceIdentity);
          const digest =
            cachedDigest ?? (await sha256File(destinationPath, { sizeBytes: expectedSizeNumber }));
          await assertSourceUnchanged(sourcePath, sourceIdentity);
          const finalCopyIdentity = await readSourceIdentity(destinationPath);
          if (!sameFileIdentity(clonedIdentity, finalCopyIdentity)) {
            await rm(destinationPath, { force: true }).catch(() => {});
            throw new Error('原片复制校验失败，请重新导出。');
          }
          result.sha256 = digest;
          result.copyIdentity = finalCopyIdentity;
          if (!cachedDigest && !options.disableHashCache) {
            await writeCachedSourceSha256(sourcePath, sourceIdentity, digest);
          }
        },
      };
      return result;
    }
  }

  // 2. Same-volume previously verified copy reuse (HMAC-authenticated copy record + local verify).
  if (!options.disableCopyReuse) {
    const reusable = await resolveUsableVerifiedCopy(
      sourcePath,
      sourceIdentity,
      dstDirStat.dev,
    );
    if (reusable) {
      try {
        if (!options.disableClone) {
          const copyStat = await lstat(reusable.copyPath, { bigint: true });
          const clonedIdentity = await tryCloneFile(
            reusable.copyPath,
            destinationPath,
            copyStat,
            dstDirStat,
            {
              expectedSourceIdentity: reusable.copyIdentity,
              probeCloneSupport: options.probeCloneSupport,
            },
          );
          if (clonedIdentity) {
            if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
            await assertSourceUnchanged(sourcePath, sourceIdentity);
            const result: PreparedSourceMaterial = {
              sha256: reusable.sha256,
              strategy: 'reused-clone',
              sourceIdentity,
              copyIdentity: clonedIdentity,
              verify: async () => {
                try {
                  if (options.onVerifyCopy) {
                    const dstDigest = await options.onVerifyCopy(destinationPath, reusable.sha256);
                    if (dstDigest !== reusable.sha256) {
                      throw new Error('已验证副本摘要不一致。');
                    }
                  }
                  const finalCopyIdentity = await readSourceIdentity(destinationPath);
                  if (!sameFileIdentity(clonedIdentity, finalCopyIdentity)) {
                    throw new Error('已验证副本身份不一致。');
                  }
                  await assertSourceUnchanged(sourcePath, sourceIdentity);
                  result.copyIdentity = finalCopyIdentity;
                } catch (error) {
                  if (error instanceof Error && error.message.startsWith('Source changed')) {
                    throw error;
                  }
                  await rm(destinationPath, { force: true }).catch(() => {});
                  await assertSourceUnchanged(sourcePath, sourceIdentity);
                  const fresh = await runStreamCopyAndVerify(
                    sourcePath,
                    destinationPath,
                    sourceIdentity,
                    srcStat.size,
                    options,
                  );
                  result.strategy = 'stream-copy';
                  result.sha256 = fresh.sha256;
                  result.copyIdentity = fresh.copyIdentity;
                }
              },
            };
            return result;
          }
        }
        // Zero-copy same-volume hardlink for immutable verified originals (essential for HFS+ / NTFS / ext4 external drives).
        if (!options.disableHardlink) {
          const linkedIdentity = await tryHardlinkVerifiedCopy(
            reusable.copyPath,
            destinationPath,
            reusable.copyIdentity,
          );
          if (linkedIdentity) {
            if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
            await assertSourceUnchanged(sourcePath, sourceIdentity);
            const result: PreparedSourceMaterial = {
              sha256: reusable.sha256,
              strategy: 'reused-hardlink',
              sourceIdentity,
              copyIdentity: linkedIdentity,
              verify: async () => {
                try {
                  if (options.onVerifyCopy) {
                    const dstDigest = await options.onVerifyCopy(destinationPath, reusable.sha256);
                    if (dstDigest !== reusable.sha256) {
                      throw new Error('已验证硬链接副本摘要不一致。');
                    }
                  }
                  const finalCopyIdentity = await readSourceIdentity(destinationPath);
                  if (!sameImmutableInode(linkedIdentity, finalCopyIdentity)) {
                    throw new Error('已验证硬链接副本身份不一致。');
                  }
                  await assertSourceUnchanged(sourcePath, sourceIdentity);
                  result.copyIdentity = finalCopyIdentity;
                } catch (error) {
                  if (error instanceof Error && error.message.startsWith('Source changed')) {
                    throw error;
                  }
                  await rm(destinationPath, { force: true }).catch(() => {});
                  await assertSourceUnchanged(sourcePath, sourceIdentity);
                  const fresh = await runStreamCopyAndVerify(
                    sourcePath,
                    destinationPath,
                    sourceIdentity,
                    srcStat.size,
                    options,
                  );
                  result.strategy = 'stream-copy';
                  result.sha256 = fresh.sha256;
                  result.copyIdentity = fresh.copyIdentity;
                }
              },
            };
            return result;
          }
        }
        // Only fall back to same-volume full byte copy when explicitly requested (e.g. tests with disableHardlink)
        // because reading+writing+verifying on the same mechanical external drive is slower than copying directly from source.
        if (!options.disableHardlink) {
          throw new Error('skip-slow-same-volume-recopy');
        }
        const { sourceSha256, bytesCopied } = await streamCopyAndHash(
          reusable.copyPath,
          destinationPath,
        );
        const copiedIdentity = await assertCopiedLength(
          destinationPath,
          bytesCopied,
          srcStat.size,
        );
        if (sourceSha256 === reusable.sha256) {
          if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
          await assertSourceUnchanged(sourcePath, sourceIdentity);
          const result: PreparedSourceMaterial = {
            sha256: reusable.sha256,
            strategy: 'reused-copy',
            sourceIdentity,
            copyIdentity: copiedIdentity,
            verify: async () => {
              try {
                const actualSha256 = options.onVerifyCopy
                  ? await options.onVerifyCopy(destinationPath, reusable.sha256)
                  : await sha256File(destinationPath, { sizeBytes: expectedSizeNumber });
                if (actualSha256 !== reusable.sha256) {
                  throw new Error('已验证副本校验不一致。');
                }
                const finalCopyIdentity = await readSourceIdentity(destinationPath);
                if (!sameFileIdentity(copiedIdentity, finalCopyIdentity)) {
                  throw new Error('已验证副本身份不一致。');
                }
                await assertSourceUnchanged(sourcePath, sourceIdentity);
                result.copyIdentity = finalCopyIdentity;
              } catch (error) {
                if (error instanceof Error && error.message.startsWith('Source changed')) {
                  throw error;
                }
                await rm(destinationPath, { force: true }).catch(() => {});
                await assertSourceUnchanged(sourcePath, sourceIdentity);
                const fresh = await runStreamCopyAndVerify(
                  sourcePath,
                  destinationPath,
                  sourceIdentity,
                  srcStat.size,
                  options,
                );
                result.strategy = 'stream-copy';
                result.sha256 = fresh.sha256;
                result.copyIdentity = fresh.copyIdentity;
              }
            },
          };
          return result;
        }
      } catch (error) {
        await rm(destinationPath, { force: true }).catch(() => {});
        if (error instanceof Error && error.message.startsWith('Source changed')) {
          throw error;
        }
        await assertSourceUnchanged(sourcePath, sourceIdentity);
      }
      await rm(destinationPath, { force: true }).catch(() => {});
    }
  }

  // 3. Universal fallback: deferred verify after 4 MiB double-buffered copy.
  const { sourceSha256, bytesCopied } = await streamCopyAndHash(sourcePath, destinationPath);
  const copiedIdentity = await assertCopiedLength(destinationPath, bytesCopied, srcStat.size);
  if (options.onAfterCopy) await options.onAfterCopy(destinationPath, sourceIdentity);
  await assertSourceUnchanged(sourcePath, sourceIdentity);
  const result: PreparedSourceMaterial = {
    sha256: sourceSha256,
    strategy: 'stream-copy',
    sourceIdentity,
    copyIdentity: copiedIdentity,
    verify: async () => {
      const actualSha256 = options.onVerifyCopy
        ? await options.onVerifyCopy(destinationPath, sourceSha256)
        : await sha256File(destinationPath, { sizeBytes: expectedSizeNumber });
      if (actualSha256 !== sourceSha256) {
        throw new Error('原片复制校验失败，请重新导出。');
      }
      const finalCopyIdentity = await readSourceIdentity(destinationPath);
      if (!sameFileIdentity(copiedIdentity, finalCopyIdentity)) {
        throw new Error('原片复制校验失败，请重新导出。');
      }
      await assertSourceUnchanged(sourcePath, sourceIdentity);
      result.copyIdentity = finalCopyIdentity;
      if (!options.disableHashCache) {
        await writeCachedSourceSha256(sourcePath, sourceIdentity, sourceSha256);
      }
    },
  };
  return result;
}
