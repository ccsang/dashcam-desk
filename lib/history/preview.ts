import { archivedExportFile } from './archive.ts';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { MediaIndex } from '../storage/media-index.ts';

/** Hard byte bound for every history image, including cached thumbnails. */
export const MAX_HISTORY_PREVIEW_BYTES = 24 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png']);

export interface HistoryPreviewFile {
  path: string;
  mimeType: string;
  sizeBytes: number;
  mtimeMs: number;
}

function mimeType(path: string): string {
  return extname(path).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
}

async function trustedImage(path: string): Promise<HistoryPreviewFile> {
  if (!IMAGE_EXTENSIONS.has(extname(path).toLowerCase())) throw new Error('预览文件类型无效。');
  const [info, canonical] = await Promise.all([lstat(path), realpath(path)]);
  if (!info.isFile() || info.isSymbolicLink() || canonical !== path) throw new Error('预览文件不可读取。');
  if (info.size > MAX_HISTORY_PREVIEW_BYTES) throw new Error('预览文件过大。');
  return {path, mimeType:mimeType(path), sizeBytes:info.size, mtimeMs:info.mtimeMs};
}

async function trustedJson(path: string): Promise<unknown> {
  const [info, canonical] = await Promise.all([lstat(path), realpath(path)]);
  if (!info.isFile() || info.isSymbolicLink() || canonical !== path) throw new Error('导出元数据不可读取。');
  if (info.size > 8 * 1024 * 1024) throw new Error('导出元数据过大。');
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    throw new Error('导出元数据格式无效。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('导出元数据格式无效。');
  return value;
}

/** Verify a durable preview path without following symlinks. */
export async function openHistoryPreview(
  index: MediaIndex,
  caseId: string,
  previewKey: string,
): Promise<HistoryPreviewFile> {
  const row = index.getHistoryCase(caseId);
  if (!row) throw new Error('案件历史记录不存在。');
  if (previewKey === 'photo') {
    const photo = index.getMediaById(row.eventId);
    if (!photo || photo.kind !== 'photo') throw new Error('事件照片不可用。');
    if (index.fingerprint(photo) !== row.sourceFingerprint) throw new Error('事件照片已变化。');
    return trustedImage(photo.path);
  }
  const cached = row.previews.find(item => item.previewKey === previewKey);
  if (cached) {
    if (cached.sourceFingerprint) {
      const photo = index.getMediaById(row.eventId);
      if (photo && index.fingerprint(photo) !== cached.sourceFingerprint) throw new Error('预览来源已变化。');
    }
    return trustedImage(cached.path);
  }
  // Legacy rows may have no explicit cache entry. Keep the old thumbnail alias
  // useful while the source photo is online, but prefer the durable cache above
  // whenever one exists.
  if (previewKey === 'thumbnail') {
    const photo = index.getMediaById(row.eventId);
    if (!photo || photo.kind !== 'photo') throw new Error('事件照片不可用。');
    if (row.sourceFingerprint && index.fingerprint(photo) !== row.sourceFingerprint) throw new Error('事件照片已变化。');
    return trustedImage(photo.path);
  }
  throw new Error('预览记录不存在。');
}

export async function openHistoryPreviewOrVideoFrame(
  index: MediaIndex,
  caseId: string,
  previewKey: string,
  captureFrame: (video: import('../storage/media-index.ts').IndexedMediaFile, offsetSeconds: number) => Promise<Buffer>,
): Promise<HistoryPreviewFile> {
  try {
    return await openHistoryPreview(index, caseId, previewKey);
  } catch (error) {
    if (previewKey !== 'thumbnail' && previewKey !== 'photo') throw error;
    const row = index.getHistoryCase(caseId);
    const media = row ? index.getMediaById(row.eventId) : null;
    if (!row || !media || media.kind !== 'video') throw error;
    if (row.sourceFingerprint && index.fingerprint(media) !== row.sourceFingerprint) {
      throw new Error('事件视频已变化。');
    }
    const meta = media.metadata as { durationMs?: unknown } | null;
    const durationSeconds = typeof meta?.durationMs === 'number' && Number.isFinite(meta.durationMs)
      ? meta.durationMs / 1000
      : undefined;
    const summaryOffset = typeof row.summary.anchorOffsetSeconds === 'number' && Number.isFinite(row.summary.anchorOffsetSeconds)
      ? row.summary.anchorOffsetSeconds
      : undefined;
    const offset = summaryOffset ?? (durationSeconds && durationSeconds > 0 ? Math.min(15, Number((durationSeconds / 2).toFixed(2))) : 0);
    const jpeg = await captureFrame(media, offset);
    const cached = index.cacheVideoPreview(caseId, media, jpeg);
    if (!cached) throw new Error('无法生成视频预览图。');
    return cached;
  }
}

export async function openExportEvidence(
  index: MediaIndex,
  caseId: string,
  exportId: string,
  role: 'before' | 'during' | 'after',
): Promise<HistoryPreviewFile> {
  const row = index.getHistoryCase(caseId);
  const exported = row?.exports.find(item => item.caseId === exportId);
  if (!row || !exported || !exported.casePath) throw new Error('导出记录不存在。');
  if (!index.hasKnownExportPath(exported.casePath)) throw new Error('导出文件夹未在本地记录。');
  const number = role === 'before' ? '01' : role === 'during' ? '02' : '03';
  try { return await trustedImage(join(exported.casePath, `${number}_${role}.jpg`)); }
  catch (error) {
    if((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return trustedImage(await archivedExportFile(index,caseId,exportId,`${number}_${role}.jpg`));
  }
}

/** Read metadata.json from a completed export recorded by the local index. */
export async function openExportMetadata(
  index: MediaIndex,
  caseId: string,
  exportId: string,
): Promise<unknown> {
  const row = index.getHistoryCase(caseId);
  const exported = row?.exports.find(item => item.caseId === exportId);
  if (!row || !exported || !exported.casePath) throw new Error('导出记录不存在。');
  if (!index.hasKnownExportPath(exported.casePath)) throw new Error('导出文件夹未在本地记录。');
  try { return await trustedJson(join(exported.casePath, 'metadata.json')); }
  catch(error) {
    if((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return trustedJson(await archivedExportFile(index,caseId,exportId,'metadata.json'));
  }
}

export function previewStream(file: HistoryPreviewFile) {
  return createReadStream(file.path);
}
