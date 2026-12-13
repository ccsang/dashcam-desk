import { createHash, randomUUID } from 'node:crypto';
import { ZipFile } from 'yazl';
import { pipeline } from 'node:stream/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, resolve, relative, sep } from 'node:path';
import type { MediaIndex } from '../storage/media-index.ts';
import type { SubmissionRecord } from './types.ts';
import { openSubmissionAttachment } from './submissions.ts';
import { activeExport, contentFingerprint } from './lifecycle-server.ts';
import { caseSummaryFromMetadata, renderCaseSummary } from '../export/case-summary.ts';
import { assertDesktopTestPath } from '../runtime/desktop-test.ts';

const EXPORT_FILES = [
  'upload.mp4',
  '01_before.jpg',
  '02_during.jpg',
  '03_after.jpg',
  'metadata.json',
  '举报信息.txt',
];
export interface CaseArchiveManifest {
  schemaVersion: 1;
  caseId: string;
  exportId: string;
  revision: number;
  exportedAt: string;
  archivedAt: string;
  submissions: SubmissionRecord[];
  files: Array<{
    path: string;
    byteSize: number;
    contentHash: string;
    /** A restored hand-off is derived from this archived metadata, never from the current draft. */
    restoredFrom?: { path: string; contentHash: string; method: 'export-metadata-v1' };
  }>;
}
export interface CaseArchiveStatus {
  status: 'none' | 'ready' | 'incomplete';
  directory: string | null;
  zipPath: string | null;
  byteSize: number;
  missing: string[];
  manifest: CaseArchiveManifest | null;
}
export class CaseArchiveError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}
function safeId(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    throw new CaseArchiveError(
      400,
      'invalid_archive_id',
      '案件或导出版本无效。',
    );
  return id;
}
/** Export IDs are human-readable directory basenames, including Chinese plates. */
function safeExportId(id: string): string {
  if (
    typeof id !== 'string' ||
    !id ||
    id.length > 256 ||
    id === '.' ||
    id === '..' ||
    /[\\/]/u.test(id) ||
    id
      .split('')
      .some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    basename(id) !== id
  ) {
    throw new CaseArchiveError(400, 'invalid_archive_id', '导出版本无效。');
  }
  return id;
}
function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !rel.startsWith(sep)
  );
}
export function caseArchiveStorageRoot(index: MediaIndex): string {
  return resolve(index.getPreference('archiveDirectory') ?? resolve(dirname(index.databasePath), 'archives'));
}
export function archiveLocationKey(caseId: string, exportId: string): string {
  return JSON.stringify([caseId, exportId]);
}
export function archiveLocations(index: MediaIndex): Record<string, string> {
  const value: unknown = JSON.parse(index.getPreference('archiveLocations') ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.values(value).some(item => typeof item !== 'string' || !item.startsWith(sep))) {
    throw new Error('归档位置记录无效。');
  }
  return value as Record<string, string>;
}
export function archiveLocation(index: MediaIndex, caseId: string, exportId: string): string {
  safeId(caseId);
  safeExportId(exportId);
  if (
    !index.getReview(caseId)?.exports.some((item) => item.caseId === exportId)
  ) {
    throw new CaseArchiveError(404, 'export_not_found', '导出版本不存在。');
  }
  return resolve(archiveLocations(index)[archiveLocationKey(caseId, exportId)] ?? caseArchiveStorageRoot(index), caseId, exportId);
}
const location = archiveLocation;
async function directory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  if (
    (await realpath(path)) !== resolve(path) ||
    !(await lstat(path)).isDirectory()
  ) {
    throw new CaseArchiveError(
      409,
      'unsafe_archive_path',
      '归档目录已移动或包含链接。',
    );
  }
}
async function trustedFile(root: string, path: string) {
  if (!inside(root, path)) throw new Error('文件路径越界。');
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (await realpath(path)) !== resolve(path)
  )
    throw new Error('文件已移动或包含链接。');
  return info;
}
async function digest(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal }))
    hash.update(chunk);
  return hash.digest('hex');
}
const empty = (): CaseArchiveStatus => ({
  status: 'none',
  directory: null,
  zipPath: null,
  byteSize: 0,
  missing: [],
  manifest: null,
});

/** Reads only managed files; the original card/export directory may be offline. */
export async function getCaseArchive(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  signal?: AbortSignal,
): Promise<CaseArchiveStatus> {
  signal?.throwIfAborted();
  const base = location(index, caseId, exportId);
  const pointer = resolve(base, 'current.json');
  try {
    await lstat(pointer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
    throw error;
  }
  await trustedFile(base, pointer);
  const current = JSON.parse(await readFile(pointer, 'utf8')) as {
    generation: string;
    zipHash?: string;
  };
  const folder = resolve(base, safeId(current.generation));
  const manifestPath = resolve(folder, 'manifest.json');
  await trustedFile(base, manifestPath);
  const manifest = JSON.parse(
    await readFile(manifestPath, 'utf8'),
  ) as CaseArchiveManifest;
  if (
    manifest.schemaVersion !== 1 ||
    manifest.caseId !== caseId ||
    manifest.exportId !== exportId ||
    !Array.isArray(manifest.files)
  ) {
    throw new CaseArchiveError(
      409,
      'invalid_archive_manifest',
      '归档版本清单无效。',
    );
  }
  const missing: string[] = [];
  let byteSize = 0;
  for (const file of manifest.files) {
    try {
      const path = resolve(folder, file.path);
      const info = await trustedFile(folder, path);
      if (
        info.size !== file.byteSize ||
        (await digest(path, signal)) !== file.contentHash
      )
        throw new Error('changed');
      byteSize += info.size;
    } catch {
      signal?.throwIfAborted();
      missing.push(file.path);
    }
  }
  const zipPath = current.zipHash ? resolve(folder, '创作素材.zip') : null;
  if (zipPath)
    try {
      await trustedFile(folder, zipPath);
      if ((await digest(zipPath, signal)) !== current.zipHash)
        throw new Error('changed');
    } catch {
      signal?.throwIfAborted();
      missing.push('创作素材.zip');
    }
  return {
    status: missing.length ? 'incomplete' : 'ready',
    directory: folder,
    zipPath: missing.length ? null : zipPath,
    byteSize,
    missing,
    manifest,
  };
}

export interface ArchiveOptions {
  materialOnly?: boolean;
  signal?: AbortSignal;
}
const pending = new Map<
  string,
  { task: Promise<CaseArchiveStatus>; materialOnly: boolean }
>();
/** Serializes duplicate clicks; completed generations remain immutable. */
export function archiveCaseExport(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  options: ArchiveOptions = {},
): Promise<CaseArchiveStatus> {
  options.signal?.throwIfAborted();
  const base = location(index, caseId, exportId);
  if (deleting.has(base))
    throw new CaseArchiveError(
      409,
      'archive_busy',
      '正在删除归档材料，请稍后重试。',
    );
  const running = pending.get(base);
  if (running)
    return running.materialOnly === Boolean(options.materialOnly)
      ? running.task
      : running.task.then(() =>
          archiveCaseExport(index, caseId, exportId, options),
        );
  const task = buildArchive(index, caseId, exportId, base, options).finally(
    () => {
      pending.delete(base);
    },
  );
  pending.set(base, { task, materialOnly: Boolean(options.materialOnly) });
  return task;
}
async function buildArchive(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  base: string,
  options: ArchiveOptions,
): Promise<CaseArchiveStatus> {
  const exported = index
    .getReview(caseId)!
    .exports.find((item) => item.caseId === exportId)!;
  const previous = await getCaseArchive(
    index,
    caseId,
    exportId,
    options.signal,
  );
  if (
    previous.status === 'ready' &&
    JSON.stringify(previous.manifest?.submissions) ===
      JSON.stringify(index.listSubmissionRecords(caseId, exportId))
  ) {
    if (options.materialOnly && previous.zipPath) {
      // The complete media archive was verified first. ZIP is a reproducible duplicate.
      const pointer = resolve(base, 'current.json');
      const current = JSON.parse(await readFile(pointer, 'utf8')) as {
        generation: string;
        zipHash?: string;
      };
      const temporary = resolve(base, `current-${randomUUID()}.tmp`);
      try {
        options.signal?.throwIfAborted();
        await writeFile(
          temporary,
          JSON.stringify({ generation: current.generation }),
          { flag: 'wx', mode: 0o600 },
        );
        await rename(temporary, pointer);
        await rm(previous.zipPath);
      } finally {
        await rm(temporary, { force: true });
      }
      return { ...previous, zipPath: null };
    }
    if (!options.materialOnly && !previous.zipPath) {
      const zipPath = resolve(previous.directory!, '创作素材.zip');
      const temporaryZip = resolve(base, `tmp-${randomUUID()}.zip`);
      const pointer = resolve(base, 'current.json');
      const current = JSON.parse(await readFile(pointer, 'utf8')) as {
        generation: string;
      };
      const temporaryPointer = resolve(base, `current-${randomUUID()}.tmp`);
      try {
        await writeArchiveZip(
          previous.directory!,
          previous.manifest!,
          temporaryZip,
        );
        await rename(temporaryZip, zipPath);
        await writeFile(
          temporaryPointer,
          JSON.stringify({ ...current, zipHash: await digest(zipPath) }),
          { flag: 'wx', mode: 0o600 },
        );
        await rename(temporaryPointer, pointer);
        return getCaseArchive(index, caseId, exportId);
      } finally {
        await rm(temporaryZip, { force: true });
        await rm(temporaryPointer, { force: true });
      }
    }
    return previous;
  }
  await directory(base);
  const generation = randomUUID();
  const staging = resolve(base, `tmp-${generation}`);
  const temporaryZip = resolve(base, `tmp-${generation}.zip`);
  await directory(staging);
  const manifest: CaseArchiveManifest = {
    schemaVersion: 1,
    caseId,
    exportId,
    revision: exported.revision,
    exportedAt: exported.exportedAt,
    archivedAt: new Date().toISOString(),
    submissions: index.listSubmissionRecords(caseId, exportId),
    files: [],
  };
  const missing: string[] = [];
  const versionPrefix = `versions/${exportId}`;
  type RestoreSource = NonNullable<CaseArchiveManifest['files'][number]['restoredFrom']>;
  async function restoreLegacyReport(target: string): Promise<RestoreSource> {
    const source = manifest.files.find((file) => file.path === `${versionPrefix}/metadata.json`);
    const upload = manifest.files.find((file) => file.path === `${versionPrefix}/upload.mp4`);
    if (!source || !upload) throw Error('缺少对应导出清单或视频，无法恢复举报信息。');
    const path = resolve(staging, source.path);
    await trustedFile(staging, path);
    const bytes = await readFile(path);
    if (createHash('sha256').update(bytes).digest('hex') !== source.contentHash)
      throw Error('导出清单已变化，未恢复举报信息。');
    const metadata = JSON.parse(bytes.toString('utf8'));
    const snapshot = caseSummaryFromMetadata(metadata);
    if (
      metadata?.schemaVersion !== 1 || metadata.caseId !== exportId ||
      metadata.event?.confirmation?.humanConfirmed !== true ||
      metadata.event?.confirmation?.evidenceFramesConfirmed !== true ||
      !snapshot || !Number.isFinite(Date.parse(snapshot.eventTime)) ||
      !snapshot.plate?.trim() || !snapshot.road?.trim() ||
      !(snapshot.violation ?? snapshot.violationType)?.trim() ||
      snapshot.upload.file !== 'upload.mp4' ||
      metadata.upload?.sha256 !== upload.contentHash ||
      (snapshot.upload.actualSizeBytes !== undefined && snapshot.upload.actualSizeBytes !== upload.byteSize)
    ) throw Error('原导出清单与材料不匹配或缺少已确认资料，无法恢复举报信息。');
    await writeFile(
      target,
      renderCaseSummary(snapshot) + '\n资料来源：根据历史导出清单恢复。\n',
      { flag: 'wx', mode: 0o600 },
    );
    return { path: source.path, contentHash: source.contentHash, method: 'export-metadata-v1' };
  }
  async function save(
    name: string,
    source: () => Promise<string>,
    root: string,
    expectedHash?: string,
    restore?: (target: string) => Promise<RestoreSource>,
  ) {
    const target = resolve(staging, name);
    if (!inside(staging, target))
      throw new CaseArchiveError(400, 'unsafe_archive_path', '归档路径无效。');
    await directory(dirname(target));
    try {
      // Prefer previously frozen bytes, so a moved or changed external export never rewrites history.
      const frozen = previous.manifest?.files.find(
        (file) => file.path === name,
      );
      let restoredFrom = frozen?.restoredFrom;
      if (frozen && previous.directory) {
        const path = resolve(previous.directory, name);
        await trustedFile(previous.directory, path);
        if ((await digest(path, options.signal)) !== frozen.contentHash)
          throw new Error('归档文件已变化。');
        await copyFile(
          path,
          target,
          constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
        );
      } else {
        const path = await source();
        try {
          await trustedFile(root, path);
        } catch (error) {
          if (!restore || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          restoredFrom = await restore(target);
        }
        if (!restoredFrom) await copyFile(
          path,
          target,
          constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL,
        );
      }
      const info = await lstat(target);
      const contentHash = await digest(target, options.signal);
      if (expectedHash && contentHash !== expectedHash)
        throw new Error('文件内容已变化。');
      manifest.files.push({ path: name, byteSize: info.size, contentHash, ...(restoredFrom ? { restoredFrom } : {}) });
    } catch {
      options.signal?.throwIfAborted();
      missing.push(name);
    }
  }
  try {
    for (const name of EXPORT_FILES) {
      await save(
        `${versionPrefix}/${name}`,
        async () => resolve(exported.casePath, name),
        exported.casePath,
        name === 'upload.mp4' ? exported.uploadSha256 : undefined,
        name === '举报信息.txt' ? restoreLegacyReport : undefined,
      );
    }
    for (const submission of manifest.submissions) {
      safeId(submission.submissionId);
      for (const attachment of submission.attachments) {
        safeId(attachment.attachmentId);
        const extension =
          attachment.mimeType === 'image/jpeg'
            ? 'jpg'
            : attachment.mimeType === 'image/webp'
              ? 'webp'
              : 'png';
        await save(
          `${versionPrefix}/submissions/${submission.submissionId}/${attachment.attachmentId}.${extension}`,
          async () =>
            (
              await openSubmissionAttachment(
                index,
                caseId,
                submission.submissionId,
                attachment.attachmentId,
              )
            ).file.path,
          dirname(index.databasePath),
          attachment.contentHash,
        );
      }
    }
    if (missing.length)
      return { ...empty(), status: 'incomplete', missing, manifest };
    await writeFile(
      resolve(staging, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      { flag: 'wx', mode: 0o600 },
    );
    let zipHash: string | undefined;
    if (!options.materialOnly) {
      await writeArchiveZip(staging, manifest, temporaryZip);
      await rename(temporaryZip, resolve(staging, '创作素材.zip'));
      zipHash = await digest(resolve(staging, '创作素材.zip'));
    }
    options.signal?.throwIfAborted();
    await rename(staging, resolve(base, generation));
    const pointer = resolve(base, `current-${generation}.tmp`);
    await writeFile(pointer, JSON.stringify({ generation, zipHash }), {
      flag: 'wx',
      mode: 0o600,
    });
    await rename(pointer, resolve(base, 'current.json'));
    return getCaseArchive(index, caseId, exportId, options.signal);
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(temporaryZip, { force: true });
  }
}
async function writeArchiveZip(
  folder: string,
  manifest: CaseArchiveManifest,
  target: string,
) {
  const zip = new ZipFile();
  const controller = new AbortController();
  zip.on('error', (error) => controller.abort(error));
  const written = pipeline(
    zip.outputStream,
    createWriteStream(target, { flags: 'wx', mode: 0o600 }),
    { signal: controller.signal },
  );
  zip.addFile(resolve(folder, 'manifest.json'), 'manifest.json');
  for (const file of manifest.files)
    zip.addFile(resolve(folder, file.path), file.path, {
      compress: /\.(json|txt)$/u.test(file.path),
    });
  zip.end();
  await written;
}
export async function openCaseArchive(
  index: MediaIndex,
  caseId: string,
  exportId: string,
) {
  let archive = await getCaseArchive(index, caseId, exportId);
  if (archive.status === 'ready' && !archive.zipPath)
    archive = await archiveCaseExport(index, caseId, exportId);
  if (archive.status !== 'ready' || !archive.zipPath)
    throw new CaseArchiveError(
      409,
      'archive_incomplete',
      '请先归档完整素材；缺失文件不能打包下载。',
    );
  const info = await lstat(archive.zipPath);
  return { path: archive.zipPath, sizeBytes: info.size, mtimeMs: info.mtimeMs };
}

/** Resolve one verified archived asset without hashing the entire ZIP for each player range. */
export async function archivedExportFile(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  name: string,
): Promise<string> {
  if (!EXPORT_FILES.includes(name)) throw new Error('不支持的归档文件。');
  const base = location(index, caseId, exportId);
  const pointer = resolve(base, 'current.json');
  await trustedFile(base, pointer);
  const current = JSON.parse(await readFile(pointer, 'utf8')) as {
    generation: string;
  };
  const folder = resolve(base, safeId(current.generation));
  const manifestPath = resolve(folder, 'manifest.json');
  await trustedFile(folder, manifestPath);
  const manifest = JSON.parse(
    await readFile(manifestPath, 'utf8'),
  ) as CaseArchiveManifest;
  if (
    manifest.schemaVersion !== 1 ||
    manifest.caseId !== caseId ||
    manifest.exportId !== exportId
  )
    throw new Error('归档版本不匹配。');
  const relativePath = `versions/${exportId}/${name}`;
  const entry = manifest.files.find((file) => file.path === relativePath);
  if (!entry) throw new Error('归档文件不存在。');
  const path = resolve(folder, relativePath);
  const info = await trustedFile(folder, path);
  if (
    info.size !== entry.byteSize ||
    (await digest(path)) !== entry.contentHash
  )
    throw new Error('归档文件校验失败。');
  return path;
}

export interface ExportCleanupResult {
  deletedBytes: number;
  deletedFiles: number;
  retained: string[];
}
const cleanupPending = new Map<string, Promise<ExportCleanupResult>>();
/** Only delete immutable, verified generated copies. Never recursively remove an export folder. */
interface CleanupOptions {
  allowRejected?: boolean;
  manualConfirmed?: boolean;
  expectedFingerprint?: string;
  signal?: AbortSignal;
}
export function cleanupArchivedExport(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  options: CleanupOptions = {},
): Promise<ExportCleanupResult> {
  const base = location(index, caseId, exportId);
  if (deleting.has(base))
    throw new CaseArchiveError(
      409,
      'archive_busy',
      '正在删除归档材料，请稍后重试。',
    );
  const key =
    base +
    ':' +
    Boolean(options.allowRejected) +
    ':' +
    Boolean(options.manualConfirmed) +
    ':' +
    (options.expectedFingerprint ?? '');
  const current = cleanupPending.get(key);
  if (current) return current;
  const task = cleanArchivedExport(index, caseId, exportId, options).finally(
    () => cleanupPending.delete(key),
  );
  cleanupPending.set(key, task);
  return task;
}
async function cleanArchivedExport(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  options: CleanupOptions,
): Promise<ExportCleanupResult> {
  const eligible = () => {
    options.signal?.throwIfAborted();
    const row = index.getHistoryCase(caseId),
      state = row?.workflowState;
    if (
      !(
        options.manualConfirmed === true && Boolean(options.expectedFingerprint)
      ) &&
      state !== 'approved' &&
      !(state === 'rejected' && options.allowRejected === true)
    )
      throw new CaseArchiveError(
        409,
        'approval_required',
        '仅审核通过或确认归档的未通过案件可以清理导出副本。',
      );
    if (
      options.expectedFingerprint &&
      (!row?.review ||
        activeExport(row.review.draft, row.exports)?.caseId !== exportId ||
        contentFingerprint(row.review.draft) !== options.expectedFingerprint)
    )
      throw new CaseArchiveError(
        409,
        'archive_version_changed',
        '案件版本已变化，未继续清理。',
      );
    if (
      index
        .listAutomaticSubmissions()
        .some(
          (job) =>
            job.caseId === caseId &&
            !['succeeded', 'cancelled', 'failed', 'expired'].includes(job.state),
        )
    )
      throw new CaseArchiveError(
        409,
        'submission_running',
        '请等待该案件的提交或同步任务结束。',
      );
  };
  eligible();
  const archive = await getCaseArchive(index, caseId, exportId, options.signal);
  if (archive.status !== 'ready' || !archive.manifest || !archive.directory)
    throw new CaseArchiveError(
      409,
      'archive_required',
      '请先保存完整创作素材，再清理导出副本。',
    );
  const exported = index
    .getReview(caseId)!
    .exports.find((item) => item.caseId === exportId)!;
  const root = resolve(exported.casePath);
  await assertDesktopTestPath(root);
  try {
    if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory())
      throw Error('unsafe');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { deletedBytes: 0, deletedFiles: 0, retained: [] };
    throw new CaseArchiveError(
      409,
      'unsafe_export_path',
      '导出目录已移动或包含链接，未清理。',
    );
  }
  const metadata = JSON.parse(
    await readFile(
      await archivedExportFile(index, caseId, exportId, 'metadata.json'),
      'utf8',
    ),
  ) as {
    caseId?: string;
    source?: {
      files?: Array<{ file: string; sha256: string; sizeBytes: number }>;
    };
  };
  if (metadata.caseId !== exportId)
    throw new CaseArchiveError(
      409,
      'export_identity_mismatch',
      '导出清单与案件不匹配，未清理。',
    );
  const candidates = archive.manifest.files
    .filter(
      (file) =>
        file.path.startsWith(`versions/${exportId}/`) &&
        EXPORT_FILES.includes(basename(file.path)),
    )
    .map((file) => ({ name: basename(file.path), hash: file.contentHash }));
  const sources = metadata.source?.files ?? [];
  for (const source of sources) {
    if (
      /^original(?:_\d+)?\.(?:mp4|mov)$/iu.test(source.file) &&
      /^[a-f0-9]{64}$/u.test(source.sha256)
    )
      candidates.push({ name: source.file, hash: source.sha256 });
  }
  if (
    sources.length &&
    sources.every(
      (source) =>
        /^original(?:_\d+)?\.(?:mp4|mov)$/iu.test(source.file) &&
        /^[a-f0-9]{64}$/u.test(source.sha256),
    )
  ) {
    const text = sources
      .map((source) => `${source.sha256}  ${source.file}\n`)
      .join('');
    candidates.push({
      name: 'source.sha256',
      hash: createHash('sha256').update(text).digest('hex'),
    });
  }
  const result: ExportCleanupResult = {
    deletedBytes: 0,
    deletedFiles: 0,
    retained: [],
  };
  for (const item of candidates) {
    const path = resolve(root, item.name);
    // An imported file is never disposable, even if placed inside an export directory.
    if (index.getMediaByPath(path)) {
      result.retained.push(item.name);
      continue;
    }
    try {
      const before = await trustedFile(root, path);
      if ((await digest(path, options.signal)) !== item.hash) {
        result.retained.push(item.name);
        continue;
      }
      const after = await trustedFile(root, path);
      if (
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      ) {
        result.retained.push(item.name);
        continue;
      }
      eligible();
      await rm(path);
      result.deletedBytes += before.size;
      result.deletedFiles++;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof CaseArchiveError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        result.retained.push(item.name);
    }
  }
  try {
    await rmdir(root);
  } catch {
    /* Unknown or edited files belong to the user and remain in place. */
  }
  return result;
}

/** The existing Open Folder action follows a cleaned export to its archive. */
export async function resolveExportDirectory(
  index: MediaIndex,
  path: string,
): Promise<string> {
  const ids = index.knownExportAtPath(path);
  if (!ids)
    throw new CaseArchiveError(
      404,
      'export_not_found',
      '只能打开已记录的导出文件夹。',
    );
  const root = resolve(path);
  try {
    if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory())
      throw new CaseArchiveError(
        409,
        'unsafe_export_path',
        '导出目录已移动或包含链接。',
      );
    await trustedFile(root, resolve(root, 'upload.mp4'));
    return root;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const archive = await getCaseArchive(index, ids.eventId, ids.exportId);
  if (archive.status !== 'ready' || !archive.directory)
    throw new CaseArchiveError(
      404,
      'export_not_found',
      '导出与归档文件不可用。',
    );
  return resolve(archive.directory, 'versions', ids.exportId);
}

const deleting = new Map<string, Promise<{ deletedBytes: number }>>();
/** Cheap UI metadata: never hash or stream videos while rendering a page. */
export async function archiveSummary(
  index: MediaIndex,
  caseId: string,
  exportId: string,
) {
  const base = location(index, caseId, exportId),
    pointer = resolve(base, 'current.json');
  try {
    await trustedFile(base, pointer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { exists: false, byteSize: 0 };
    throw error;
  }
  const current = JSON.parse(await readFile(pointer, 'utf8'));
  const folder = resolve(base, safeId(current.generation)),
    manifestPath = resolve(folder, 'manifest.json');
  await trustedFile(base, manifestPath);
  const manifest = JSON.parse(
    await readFile(manifestPath, 'utf8'),
  ) as CaseArchiveManifest;
  if (
    manifest.caseId !== caseId ||
    manifest.exportId !== exportId ||
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.files)
  )
    throw new CaseArchiveError(
      409,
      'invalid_archive_manifest',
      '归档清单无效。',
    );
  return {
    exists: true,
    byteSize: manifest.files.reduce((sum, file) => sum + file.byteSize, 0),
    archivedAt: manifest.archivedAt,
  };
}
/** Only a confirmed user operation may remove the managed archive. Keeps history and receipts. */
export function deleteCaseArchive(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  confirmed: boolean,
): Promise<{ deletedBytes: number }> {
  if (confirmed !== true)
    return Promise.reject(
      new CaseArchiveError(
        400,
        'confirmation_required',
        '请确认删除归档材料。',
      ),
    );
  const base = location(index, caseId, exportId);
  if (
    pending.has(base) ||
    archiveOperations.has(base) ||
    index
      .listManualArchiveJobs()
      .some(
        (job) =>
          job.caseId === caseId &&
          job.exportId === exportId &&
          ['queued', 'archiving'].includes(job.archive.state),
      ) ||
    [...cleanupPending.keys()].some((key) => key.startsWith(base + ':')) ||
    index
      .listAutomaticSubmissions()
      .some(
        (job) =>
          job.caseId === caseId &&
          job.exportId === exportId &&
          (['queued', 'archiving'].includes(job.archive?.state ?? '') ||
            [
              'queued',
              'preparing',
              'uploading',
              'submitting',
              'syncing',
              'auth_required',
              'uncertain',
            ].includes(job.state)),
      )
  )
    return Promise.reject(
      new CaseArchiveError(
        409,
        'archive_busy',
        '正在归档或清理，请完成后再删除。',
      ),
    );
  const running = deleting.get(base);
  if (running) return running;
  const task = removeArchive().finally(() => deleting.delete(base));
  deleting.set(base, task);
  return task;
  async function removeArchive() {
    let entries: string[];
    try {
      if ((await realpath(base)) !== base || !(await lstat(base)).isDirectory())
        throw new CaseArchiveError(
          409,
          'unsafe_archive_path',
          '归档目录包含链接。',
        );
      entries = await readdir(base);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { deletedBytes: 0 };
      throw error;
    }
    const folders: string[] = [];
    let deletedBytes = 0;
    async function inspect(path: string): Promise<void> {
      const info = await lstat(path);
      if (info.isSymbolicLink() || (await realpath(path)) !== path)
        throw new CaseArchiveError(
          409,
          'unsafe_archive_path',
          '归档包含链接，未删除任何材料。',
        );
      if (info.isDirectory()) {
        for (const name of await readdir(path))
          await inspect(resolve(path, name));
      } else if (info.isFile()) deletedBytes += info.size;
      else
        throw new CaseArchiveError(
          409,
          'unsafe_archive_path',
          '归档中存在无法删除的文件。',
        );
    }
    // Preflight every generation before changing any file, including superseded generations.
    for (const name of entries) {
      if (name === 'current.json') {
        await trustedFile(base, resolve(base, name));
        continue;
      }
      if (!/^[a-f0-9-]{36}$/u.test(name))
        throw new CaseArchiveError(
          409,
          'unknown_archive_file',
          '归档目录有额外文件，请先移出后重试。',
        );
      const folder = resolve(base, name),
        manifestPath = resolve(folder, 'manifest.json');
      await trustedFile(base, manifestPath);
      const manifest = JSON.parse(
        await readFile(manifestPath, 'utf8'),
      ) as CaseArchiveManifest;
      if (
        manifest.schemaVersion !== 1 ||
        manifest.caseId !== caseId ||
        manifest.exportId !== exportId
      )
        throw new CaseArchiveError(
          409,
          'invalid_archive_manifest',
          '归档清单不匹配，未删除材料。',
        );
      await inspect(folder);
      folders.push(folder);
    }
    await rm(resolve(base, 'current.json'), { force: true });
    for (const folder of folders) await rm(folder, { recursive: true });
    for (const job of index.listAutomaticSubmissions())
      if (job.caseId === caseId && job.exportId === exportId && job.archive)
        index.saveAutomaticSubmission({
          ...job,
          updatedAt: new Date().toISOString(),
          archive: {
            ...job.archive,
            state: 'deleted',
            message: '归档材料已删除，案件与回执保留',
          },
        });
    index.saveManualArchiveJobs(
      index
        .listManualArchiveJobs()
        .filter((job) => job.caseId === caseId && job.exportId === exportId)
        .map((job) => ({
          ...job,
          updatedAt: new Date().toISOString(),
          archive: {
            ...job.archive,
            state: 'deleted',
            message: '归档材料已删除，案件与回执保留',
          },
        })),
    );
    const locations = archiveLocations(index);
    const key = archiveLocationKey(caseId, exportId);
    if (Object.hasOwn(locations, key)) {
      delete locations[key];
      index.setPreference('archiveLocations', JSON.stringify(locations));
    }
    return { deletedBytes };
  }
}

const archiveOperations = new Map<string, Promise<unknown>>();
export function hasActiveArchiveOperations(): boolean {
  return pending.size > 0 || cleanupPending.size > 0 || deleting.size > 0 || archiveOperations.size > 0;
}
/** Serializes automatic and manual freeze + cleanup as one operation per export version. */
export function withArchiveOperation<T>(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  work: () => Promise<T>,
): Promise<T> {
  const base = location(index, caseId, exportId);
  if (deleting.has(base))
    throw new CaseArchiveError(
      409,
      'archive_busy',
      '正在删除归档材料，请稍后重试。',
    );
  const previous = archiveOperations.get(base) ?? Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(work)
    .finally(() => {
      if (archiveOperations.get(base) === task) archiveOperations.delete(base);
    });
  archiveOperations.set(base, task);
  return task;
}
