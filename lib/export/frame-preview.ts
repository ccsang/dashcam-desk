import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {exactFrame} from './exact-frame.ts';
import { lstat, realpath } from 'node:fs/promises';
import type { IndexedMediaFile } from '../storage/media-index.ts';
import { probeVideo } from '../media/ffprobe.ts';
import { parseVideoClockSegments, type VideoTimeline } from '../media/video-timeline.ts';

export async function verifyVideo(file: IndexedMediaFile): Promise<VideoTimeline & { durationSeconds: number }> {
  const info = await lstat(file.path);
  if (file.kind !== 'video' || !info.isFile() || info.isSymbolicLink() || await realpath(file.path) !== file.path || info.size !== file.size || Math.trunc(info.mtimeMs) !== Math.trunc(file.mtimeMs)) throw new Error('源视频已变化，请重新扫描。');
  const cached = file.metadata as { capturedAt?: string;version?:number;timestampSource?:string;durationMs?:number;clockSegments?:unknown } | null;
  if ((cached?.version!==undefined&&cached.version<3)||(/\.mov$/iu.test(file.name)&&!['overlay-ocr','manual'].includes(cached?.timestampSource??''))) throw new Error('视频起点尚未按水印核对，请重新扫描素材。');
  const durationMs = cached?.version === 3 && Number.isFinite(cached.durationMs) && cached.durationMs! > 0
    ? cached.durationMs : (await probeVideo(file.path)).durationMs;
  const startTime = cached?.capturedAt;
  if (!durationMs || !startTime || !Number.isFinite(Date.parse(startTime))) throw new Error('无法读取源视频时间和时长，请重新扫描。');
  const clockSegments = parseVideoClockSegments(cached?.clockSegments, durationMs / 1000);
  return { durationSeconds: durationMs / 1000, startTime, ...(clockSegments ? { clockSegments } : {}) };
}

async function verifyFrameOffset(file: IndexedMediaFile, offset: number) {
  const {durationSeconds} = await verifyVideo(file);
  if (!Number.isFinite(offset) || offset < 0 || offset >= durationSeconds) throw new Error('抽帧时间超出视频范围。');
}

export async function previewFrame(file: IndexedMediaFile, offset: number): Promise<Buffer> {
  await verifyFrameOffset(file, offset);
  return (await exactFrame(file.path,offset)).jpeg;
}

const run = promisify(execFile);

/** A temporary playback image. Evidence still uses the indexed exact frame. */
export async function playbackPreviewFrame(file: IndexedMediaFile, offset: number, signal?: AbortSignal): Promise<Buffer> {
  await verifyFrameOffset(file, offset);
  signal?.throwIfAborted();
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-ss', String(offset), '-threads', '2', '-i', file.path,
    '-map', '0:v:0', '-frames:v', '1', '-filter_threads', '1',
    '-vf', "scale=w='min(iw,960)':h='min(ih,540)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-q:v', '4', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024, timeout: 8_000, signal, windowsHide: true });
  if (!stdout.length) throw new Error('无法读取原片预览。');
  return stdout;
}
