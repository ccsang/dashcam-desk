import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import type { SubmissionAttachmentKind } from './types.ts';
import type { MediaIndex, SubmissionAttachmentStorage } from '../storage/media-index.ts';

/** A single credential image is intentionally bounded before it reaches disk. */
export const MAX_SUBMISSION_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_SUBMISSION_ATTACHMENTS_PER_REQUEST = 10;
export const MAX_SUBMISSION_IMAGE_PIXELS = 40_000_000;
export const submissionImageMimeTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type SubmissionImageMimeType = typeof submissionImageMimeTypes[number];

const STORAGE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const IMAGE_EXTENSION: Record<SubmissionImageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export class SubmissionAttachmentError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'SubmissionAttachmentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StoredSubmissionAttachmentFile {
  path: string;
  mimeType: SubmissionImageMimeType;
  sizeBytes: number;
  mtimeMs: number;
  contentHash: string;
}

export interface SubmissionAttachmentBodyInput {
  kind: SubmissionAttachmentKind;
  mimeType: SubmissionImageMimeType;
  body: Uint8Array | AsyncIterable<Uint8Array | string>;
}

export interface PersistedSubmissionAttachment {
  attachment: SubmissionAttachmentStorage;
  deduplicated: boolean;
}

function within(root: string, candidate: string): boolean {
  const rootPath = resolve(root);
  const candidatePath = resolve(candidate);
  const value = relative(rootPath, candidatePath);
  return value === '' || (value !== '..' && !value.startsWith(`..${sep}`) && !value.startsWith(sep));
}

function safeStorageId(value: string, label: string): string {
  if (typeof value !== 'string' || !STORAGE_ID_PATTERN.test(value)) {
    throw new SubmissionAttachmentError(400, `invalid_${label}`, `${label} is malformed.`);
  }
  return value;
}

function asImageMimeType(value: unknown): SubmissionImageMimeType {
  if (typeof value !== 'string' || !submissionImageMimeTypes.includes(value as SubmissionImageMimeType)) {
    throw new SubmissionAttachmentError(415, 'unsupported_image_type', '仅支持 JPEG、PNG 或 WebP 图片。');
  }
  return value as SubmissionImageMimeType;
}

function extensionFor(mimeType: SubmissionImageMimeType): string {
  return IMAGE_EXTENSION[mimeType];
}

/** Persistent root for credentials. It is kept beside the configured local index. */
export function submissionStorageRoot(index: MediaIndex): string {
  return resolve(dirname(index.databasePath), 'submissions');
}

async function ensureDirectory(path: string, root: string): Promise<void> {
  if (!within(root, path)) {
    throw new SubmissionAttachmentError(400, 'invalid_storage_path', '提交凭证存储路径无效。');
  }
  await mkdir(path, { recursive: true });
  const info = await lstat(path);
  const canonical = await realpath(path);
  if (!info.isDirectory() || info.isSymbolicLink() || resolve(canonical) !== resolve(path) || !within(root, canonical)) {
    throw new SubmissionAttachmentError(500, 'storage_unavailable', '提交凭证存储目录不可用。');
  }
}

async function ensureSubmissionDirectory(index: MediaIndex, caseId: string, submissionId: string): Promise<string> {
  const root = submissionStorageRoot(index);
  const caseSegment = safeStorageId(caseId, 'case_id');
  const submissionSegment = safeStorageId(submissionId, 'submission_id');
  await ensureDirectory(root, root);
  const caseDirectory = resolve(root, caseSegment);
  await ensureDirectory(caseDirectory, root);
  const submissionDirectory = resolve(caseDirectory, submissionSegment);
  await ensureDirectory(submissionDirectory, root);
  return submissionDirectory;
}

async function removeIfPresent(path: string | null): Promise<void> {
  if (!path) return;
  try { await unlink(path); } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : null;
    if (code !== 'ENOENT') throw error;
  }
}

async function writeBody(
  body: Uint8Array | AsyncIterable<Uint8Array | string>,
  path: string,
): Promise<{ byteSize: number; contentHash: string }> {
  const hash = createHash('sha256');
  let byteSize = 0;
  const handle = await open(path, 'wx', 0o600);
  try {
    const chunks = body instanceof Uint8Array
      ? (async function* singleChunk() { yield body; })()
      : body;
    for await (const chunk of chunks) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      byteSize += bytes.byteLength;
      if (byteSize > MAX_SUBMISSION_ATTACHMENT_BYTES) {
        throw new SubmissionAttachmentError(413, 'attachment_too_large', '提交凭证图片不能超过 10MB。');
      }
      hash.update(bytes);
      let offset = 0;
      while (offset < bytes.byteLength) {
        const result = await handle.write(bytes, offset);
        offset += result.bytesWritten;
      }
    }
    if (byteSize === 0) {
      throw new SubmissionAttachmentError(400, 'empty_attachment', '提交凭证图片不能为空。');
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { byteSize, contentHash: hash.digest('hex') };
}

/** Fast content-type guard; full validation is delegated to FFmpeg below. */
function imageMagicMatches(bytes: Uint8Array, mimeType: SubmissionImageMimeType): boolean {
  if (mimeType === 'image/jpeg') return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return bytes.byteLength >= signature.length && signature.every((value, index) => bytes[index] === value);
  }
  return bytes.byteLength >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP';
}

async function validateImage(path: string, mimeType: SubmissionImageMimeType): Promise<void> {
  const bytes = await readFile(path);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SUBMISSION_ATTACHMENT_BYTES ||
      !imageMagicMatches(bytes, mimeType)) {
    throw new SubmissionAttachmentError(415, 'invalid_image', '图片内容无法验证为有效图片。');
  }
  await new Promise<void>((resolveDecode, rejectDecode) => {
    execFile(
      'ffmpeg',
      [
        '-v', 'error', '-xerror', '-max_pixels', String(MAX_SUBMISSION_IMAGE_PIXELS),
        '-i', path, '-frames:v', '1', '-f', 'null', '-',
      ],
      { encoding: 'utf8', timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true },
      error => {
        if (!error) {
          resolveDecode();
          return;
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          rejectDecode(new SubmissionAttachmentError(503, 'image_decoder_unavailable', '本地图片解码器不可用，请先安装 ffmpeg。'));
          return;
        }
        rejectDecode(new SubmissionAttachmentError(415, 'invalid_image', '图片内容无法解码。'));
      },
    );
  });
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolveHash, rejectHash) => {
    const stream = createReadStream(path);
    stream.on('data', chunk => hash.update(chunk));
    stream.once('error', rejectHash);
    stream.once('end', resolveHash);
  });
  return hash.digest('hex');
}

async function trustedStoredFile(
  index: MediaIndex,
  row: SubmissionAttachmentStorage,
): Promise<StoredSubmissionAttachmentFile> {
  const root = submissionStorageRoot(index);
  const path = resolve(row.localPath);
  if (!within(root, path) || path === resolve(root)) {
    throw new SubmissionAttachmentError(404, 'attachment_not_found', '提交凭证图片不存在。');
  }
  const [info, canonical] = await Promise.all([lstat(path), realpath(path)]);
  if (!info.isFile() || info.isSymbolicLink() || resolve(canonical) !== path || !within(root, canonical) ||
      info.size !== row.byteSize || info.size <= 0 || info.size > MAX_SUBMISSION_ATTACHMENT_BYTES) {
    throw new SubmissionAttachmentError(409, 'attachment_changed', '提交凭证图片已移动或变化。');
  }
  const contentHash = await hashFile(path);
  if (!HASH_PATTERN.test(row.contentHash) || contentHash !== row.contentHash) {
    throw new SubmissionAttachmentError(409, 'attachment_changed', '提交凭证图片已变化。');
  }
  return {
    path,
    mimeType: row.mimeType,
    sizeBytes: info.size,
    mtimeMs: info.mtimeMs,
    contentHash,
  };
}

/**
 * Stream and atomically persist one attachment after validating its decoded
 * image bytes. A duplicate content hash in the same submission reuses the
 * existing row and leaves no second file behind.
 */
export async function persistSubmissionAttachment(
  index: MediaIndex,
  caseId: string,
  submissionId: string,
  input: SubmissionAttachmentBodyInput,
): Promise<PersistedSubmissionAttachment> {
  safeStorageId(caseId, 'case_id');
  safeStorageId(submissionId, 'submission_id');
  const submission = index.getSubmissionRecord(caseId, submissionId);
  if (!submission) throw new SubmissionAttachmentError(404, 'submission_not_found', '提交记录不存在。');
  const mimeType = asImageMimeType(input.mimeType);
  const directory = await ensureSubmissionDirectory(index, caseId, submissionId);
  const attachmentId = randomUUID().replaceAll('-', '');
  const extension = extensionFor(mimeType);
  const temporaryPath = resolve(directory, `.${attachmentId}.${extension}.tmp`);
  const finalPath = resolve(directory, `${attachmentId}.${extension}`);
  if (!within(submissionStorageRoot(index), temporaryPath) || !within(submissionStorageRoot(index), finalPath)) {
    throw new SubmissionAttachmentError(500, 'storage_unavailable', '提交凭证存储路径无效。');
  }
  let temporary: string | null = temporaryPath;
  let persisted = false;
  try {
    const written = await writeBody(input.body, temporaryPath);
    await validateImage(temporaryPath, mimeType);
    const existing = index.findSubmissionAttachmentByHash(submissionId, written.contentHash);
    if (existing) {
      await removeIfPresent(temporary);
      temporary = null;
      return { attachment: existing, deduplicated: true };
    }
    try {
      await lstat(finalPath);
      throw new SubmissionAttachmentError(409, 'attachment_conflict', '提交凭证附件名称已存在。');
    } catch (error) {
      if (error instanceof SubmissionAttachmentError) throw error;
      if (!error || typeof error !== 'object' || !('code' in error) || (error as { code?: unknown }).code !== 'ENOENT') throw error;
    }
    await rename(temporaryPath, finalPath);
    temporary = null;
    const result = index.insertSubmissionAttachment({
      attachmentId,
      submissionId,
      kind: input.kind,
      localPath: finalPath,
      mimeType,
      byteSize: written.byteSize,
      contentHash: written.contentHash,
    });
    if (result.deduplicated) {
      await removeIfPresent(finalPath);
      return { attachment: result.attachment, deduplicated: true };
    }
    persisted = true;
    return result;
  } finally {
    await removeIfPresent(temporary);
    if (!persisted && temporary === null) await removeIfPresent(finalPath);
  }
}

export async function openSubmissionAttachment(
  index: MediaIndex,
  caseId: string,
  submissionId: string,
  attachmentId: string,
): Promise<{ attachment: SubmissionAttachmentStorage; file: StoredSubmissionAttachmentFile }> {
  safeStorageId(caseId, 'case_id');
  safeStorageId(submissionId, 'submission_id');
  safeStorageId(attachmentId, 'attachment_id');
  const attachment = index.getSubmissionAttachment(caseId, submissionId, attachmentId);
  if (!attachment) throw new SubmissionAttachmentError(404, 'attachment_not_found', '提交凭证图片不存在。');
  const file = await trustedStoredFile(index, attachment);
  return { attachment, file };
}

export function decodeBase64Image(value: unknown, mimeType: unknown): { data: Buffer; mimeType: SubmissionImageMimeType } {
  if (typeof value !== 'string' || !value.trim()) {
    throw new SubmissionAttachmentError(400, 'image_data_required', '请提供图片数据。');
  }
  let encoded = value.trim();
  let detectedMime: SubmissionImageMimeType | null = null;
  const dataUrl = /^data:(image\/(?:jpeg|png|webp));base64,([\s\S]*)$/iu.exec(encoded);
  if (dataUrl) {
    detectedMime = asImageMimeType(dataUrl[1].toLowerCase());
    encoded = dataUrl[2];
  }
  encoded = encoded.replace(/[\r\n\t ]/gu, '');
  if (encoded.length > Math.ceil(MAX_SUBMISSION_ATTACHMENT_BYTES * 4 / 3) + 8 ||
      encoded.length % 4 === 1 ||
      !/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
    throw new SubmissionAttachmentError(400, 'invalid_image_data', '图片数据格式无效。');
  }
  const data = Buffer.from(encoded, 'base64');
  if (!data.byteLength || data.byteLength > MAX_SUBMISSION_ATTACHMENT_BYTES) {
    throw new SubmissionAttachmentError(413, 'attachment_too_large', '提交凭证图片不能超过 10MB。');
  }
  const requestedMime = asImageMimeType(mimeType ?? detectedMime ?? 'image/png');
  if (detectedMime && requestedMime !== detectedMime) {
    throw new SubmissionAttachmentError(415, 'image_type_mismatch', '图片类型与声明的 MIME 类型不一致。');
  }
  return { data, mimeType: requestedMime };
}
