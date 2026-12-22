import {cachedFileJson} from '../media/file-cache.ts';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import {promisify} from 'node:util';
import { parseMp4Timeline } from './mp4-timeline.ts';
const probe=promisify(execFile);
export interface FramePoint {
  frameIndex: number;
  offsetSeconds: number;
  ptsSeconds: number;
}
export interface FastMediaTimeline {
  frames: FramePoint[];
  keyframes: number[];
}
type FastCacheEntry = { supported: true; frames: FramePoint[]; keyframes: number[] } | { supported: false };
/** MP4 H.264/HEVC stores one access unit per sample. Presentation timestamps,
 * not packet/decode order, define frame positions (including B frames and VFR).
 * Incomplete, discarded or ambiguous sample tables use the decoded fallback. */
export function packetFrameTimeline(data:{format?:{format_name?:string};streams?:Array<{codec_name?:string;field_order?:string;start_time?:string;nb_frames?:string}>;packets?:Array<{pts_time?:string;flags?:string}>}):FramePoint[]|null {
  const stream=data.streams?.[0], packets=data.packets;
  if(!stream || stream.field_order!=='progressive' || !['h264','hevc'].includes(stream.codec_name??'') || !data.format?.format_name?.split(',').includes('mp4') || !packets?.length || Number(stream.nb_frames)!==packets.length)return null;
  const start=Number(stream.start_time??0);
  if(!Number.isFinite(start)||packets.some(packet=>!packet.pts_time || !Number.isFinite(Number(packet.pts_time)) || !/^[K_]+$/u.test(packet.flags??'')))return null;
  const times=packets.map(packet=>Number(packet.pts_time)).sort((a,b)=>a-b);
  if(Math.abs(times[0]-start)>.000001 || times.some((time,i)=>i>0&&time<=times[i-1]))return null;
  return times.map((ptsSeconds,frameIndex)=>({frameIndex,ptsSeconds,offsetSeconds:ptsSeconds-start}));
}
function sortedPacketKeyframes(data: Parameters<typeof packetFrameTimeline>[0], frames: FramePoint[] | null): number[] | null {
  if (!frames || !data.packets) return null;
  const keys = data.packets.filter((packet) => packet.flags?.includes('K'))
    .map((packet) => Number(packet.pts_time))
    .sort((a, b) => a - b);
  if (!keys.length || keys.some((time, index) => !Number.isFinite(time) || (index > 0 && time <= keys[index - 1]))) return null;
  return keys;
}
async function fastPacketTimeline(path: string, ffprobe = 'ffprobe', signal?: AbortSignal): Promise<FastMediaTimeline | null> {
  try {
    const {stdout}=await probe(ffprobe,['-v','error','-select_streams','v:0','-show_packets','-show_streams','-show_format','-show_entries','format=format_name:stream=codec_name,field_order,start_time,nb_frames:packet=pts_time,flags','-of','json',path],{encoding:'utf8',maxBuffer:32*1024*1024,timeout:120_000,signal,windowsHide:true});
    const parsed = JSON.parse(stdout) as Parameters<typeof packetFrameTimeline>[0];
    const frames = packetFrameTimeline(parsed);
    const keyframes = sortedPacketKeyframes(parsed, frames);
    return frames && keyframes ? { frames, keyframes } : null;
  }catch{
    signal?.throwIfAborted();
    return null;
  }
}
const fastCache = new Map<string, Promise<FastCacheEntry>>();
const decodedCache = new Map<string, Promise<FramePoint[]>>();
function cacheKey(path: string, info: Awaited<ReturnType<typeof stat>>, suffix = '') {
  return `${path}:${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}${suffix ? `:${suffix}` : ''}`;
}
function setBoundedCache<T>(map: Map<string, Promise<T>>, key: string, pending: Promise<T>, limit = 24) {
  if (map.size >= limit) map.delete(map.keys().next().value!);
  map.set(key, pending);
  void pending.catch(() => map.delete(key));
}
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}
export async function fastVideoMediaTimeline(path: string, options: { probe?: string; signal?: AbortSignal } = {}): Promise<FastMediaTimeline | null> {
  const { probe: ffprobe = 'ffprobe', signal } = options;
  signal?.throwIfAborted();
  const info = await stat(path);
  const key = cacheKey(path, info, ffprobe);
  let pending = fastCache.get(key);
  if (!pending) {
    pending = cachedFileJson(path, `media-timeline-fast-v4:${ffprobe}`, async (): Promise<FastCacheEntry> => {
      if (ffprobe === 'ffprobe') {
        const container = await parseMp4Timeline(path);
        if (container) return { supported: true, ...container };
      }
      const fast = await fastPacketTimeline(path, ffprobe);
      return fast ? { supported: true, ...fast } : { supported: false };
    });
    setBoundedCache(fastCache, key, pending);
  }
  const entry = await raceAbort(pending, signal);
  return entry.supported ? { frames: entry.frames, keyframes: entry.keyframes } : null;
}

async function timeline(path: string, signal?: AbortSignal): Promise<FramePoint[]> {
  signal?.throwIfAborted();
  const fast = await fastVideoMediaTimeline(path, { signal });
  if (fast) return fast.frames;
  const info = await stat(path);
  const key = cacheKey(path, info);
  let pending = decodedCache.get(key);
  if (!pending) {
    pending = cachedFileJson(path, 'frame-timeline-v3', async () => {
      const raw = await new Promise<string>((resolve, reject) =>
        execFile(
          'ffprobe',
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_frames',
            '-show_streams',
            '-show_entries',
            'stream=start_time:frame=best_effort_timestamp_time',
            '-of',
            'json',
            path,
          ],
          { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000, windowsHide: true },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        ),
      );
      const data = JSON.parse(raw) as {
        streams: Array<{ start_time?: string }>;
        frames: Array<{ best_effort_timestamp_time?: string }>;
      };
      const start = Number(data.streams[0]?.start_time ?? 0);
      const frames = data.frames.map((frame, frameIndex) => ({
        frameIndex,
        ptsSeconds: Number(frame.best_effort_timestamp_time),
        offsetSeconds: Number(frame.best_effort_timestamp_time) - start,
      }));
      if (
        !frames.length ||
        frames.some((frame) => !Number.isFinite(frame.offsetSeconds))
      )
        throw new Error('无法验证原片帧时间戳。');
      return frames;
    });
    setBoundedCache(decodedCache, key, pending);
  }
  return raceAbort(pending, signal);
}

/** Return the source video's actual presentation offsets in seconds. */
export async function videoFrameOffsets(path: string, signal?: AbortSignal): Promise<number[]> {
  return (await timeline(path, signal)).map((frame) => frame.offsetSeconds);
}

/** Only call after independently proving source and copy have identical bytes. */
export async function reuseByteIdenticalTimeline(source:string,copy:string) {
  const [sourceInfo, copyInfo] = await Promise.all([stat(source), stat(copy)]);
  const sourceFast = fastCache.get(cacheKey(source, sourceInfo, 'ffprobe'));
  if (sourceFast) setBoundedCache(fastCache, cacheKey(copy, copyInfo, 'ffprobe'), sourceFast);
  const sourceDecoded = decodedCache.get(cacheKey(source, sourceInfo));
  if (sourceDecoded) setBoundedCache(decodedCache, cacheKey(copy, copyInfo), sourceDecoded);
  const sourceFramePrefix = JSON.stringify([source, sourceInfo.ino, sourceInfo.size, sourceInfo.mtimeMs, sourceInfo.ctimeMs]).slice(0, -1) + ',';
  const copyFramePrefix = JSON.stringify([copy, copyInfo.ino, copyInfo.size, copyInfo.mtimeMs, copyInfo.ctimeMs]).slice(0, -1) + ',';
  for (const [entryKey, entryValue] of [...decodedFrames.entries()]) {
    if (entryKey.startsWith(sourceFramePrefix)) {
      const mirroredKey = copyFramePrefix + entryKey.slice(sourceFramePrefix.length);
      if (!decodedFrames.has(mirroredKey)) {
        if (decodedFrames.size >= 48) decodedFrames.delete(decodedFrames.keys().next().value!);
        decodedFrames.set(mirroredKey, entryValue);
        void entryValue.catch(() => decodedFrames.delete(mirroredKey));
      }
    }
  }
}

export async function hasConstantFrameRate(path:string,rate:number) {
  const frames=await timeline(path);
  return frames.length>1&&frames.every((frame,index)=>index===0||Math.abs(frame.offsetSeconds-frames[index-1].offsetSeconds-1/rate)<0.00001);
}

export async function resolveExactFramePoint(
  path: string,
  requestedSeconds: number,
  signal?: AbortSignal,
): Promise<FramePoint> {
  if (!Number.isFinite(requestedSeconds) || requestedSeconds < 0)
    throw new Error('帧请求时间无效。');
  const frames = await timeline(path, signal);
  signal?.throwIfAborted();
  const frame = frames.find(
    (item) => item.offsetSeconds + 0.000001 >= requestedSeconds,
  );
  if (!frame) throw new Error('请求时间之后没有可读取的帧，请选择更早时刻。');
  return frame;
}

export async function exactCfrReferencePoints(
  path: string,
  rate: number,
  startOffsetSeconds: number,
  outputFrameIndices: readonly number[],
  signal?: AbortSignal,
): Promise<Map<number, FramePoint> | null> {
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(startOffsetSeconds) || startOffsetSeconds < 0) {
    return null;
  }
  const frames = await timeline(path, signal);
  signal?.throwIfAborted();
  if (
    frames.length <= 1 ||
    Math.abs(frames[0].offsetSeconds) >= 0.00001 ||
    !frames.every((frame, index) => index === 0 || Math.abs(frame.offsetSeconds - frames[index - 1].offsetSeconds - 1 / rate) < 0.00001) ||
    Math.abs(startOffsetSeconds * rate - Math.round(startOffsetSeconds * rate)) >= 0.001
  ) {
    return null;
  }
  const baseIndex = Math.round(startOffsetSeconds * rate);
  const result = new Map<number, FramePoint>();
  for (const idx of outputFrameIndices) {
    if (!Number.isInteger(idx) || idx < 0 || baseIndex + idx >= frames.length) {
      return null;
    }
    result.set(idx, frames[baseIndex + idx]);
  }
  return result;
}

async function decodeExactFrame(
  path: string,
  requestedSeconds: number,
  ffmpeg = 'ffmpeg',
  signal?: AbortSignal,
) {
  const frame = await resolveExactFramePoint(path, requestedSeconds, signal);
  const jpeg = await new Promise<Buffer>((resolve, reject) =>
    execFile(
      ffmpeg,
      [
        '-v',
        'error',
        '-ss',
        String(Math.max(0, frame.offsetSeconds - 0.000001)),
        '-i',
        path,
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-q:v',
        '2',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 120_000, signal, windowsHide: true },
      (error, stdout) =>
        error || !stdout.length
          ? reject(error ?? new Error('原片帧解码失败。'))
          : resolve(stdout),
    ),
  );
  return { ...frame, requestedSeconds, jpeg };
}

const decodedFrames = new Map<string,Promise<Awaited<ReturnType<typeof decodeExactFrame>>>>();
export async function exactFrame(path:string, requestedSeconds:number, ffmpeg='ffmpeg', signal?:AbortSignal) {
  signal?.throwIfAborted();
  if(signal)return decodeExactFrame(path,requestedSeconds,ffmpeg,signal);
  const info=await stat(path);
  const key=JSON.stringify([path,info.ino,info.size,info.mtimeMs,info.ctimeMs,requestedSeconds,ffmpeg]);
  let result=decodedFrames.get(key);
  if(!result){
    result=decodeExactFrame(path,requestedSeconds,ffmpeg);
    if(decodedFrames.size>=24)decodedFrames.delete(decodedFrames.keys().next().value!);
    decodedFrames.set(key,result);void result.catch(()=>decodedFrames.delete(key));
  }
  return result;
}
