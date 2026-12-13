import {cachedFileJson} from '../media/file-cache.ts';
import { execFile } from 'node:child_process';
import { fastVideoMediaTimeline, packetFrameTimeline } from './exact-frame.ts';

type PacketIndex = Parameters<typeof packetFrameTimeline>[0];

/** Only use packet flags for the MP4 sample tables already accepted as
 * unambiguous presentation timelines. Everything else uses decoded frames. */
export function packetKeyframes(data: PacketIndex): number[] | null {
  const timeline = packetFrameTimeline(data);
  if (!timeline || !data.packets) return null;
  const keys = data.packets.filter(packet => packet.flags?.includes('K'))
    .map(packet => Number(packet.pts_time))
    .sort((a, b) => a - b);
  if (!keys.length || keys.some((time, index) => !Number.isFinite(time) || (index > 0 && time <= keys[index - 1]))) return null;
  return keys;
}

export async function videoKeyframes(
  path: string,
  ffmpegProbe = 'ffprobe',
  signal?: AbortSignal,
): Promise<number[]> {
  signal?.throwIfAborted();
  const shared = await fastVideoMediaTimeline(path, { probe: ffmpegProbe, signal });
  if (shared?.keyframes.length) return shared.keyframes;
  return cachedFileJson(path,`keyframes-v2:${ffmpegProbe}`,async()=>{
  const raw = await new Promise<string>((resolve, reject) =>
    execFile(
      ffmpegProbe,
      [
        '-v',
        'error',
        '-skip_frame',
        'nokey',
        '-select_streams',
        'v:0',
        '-show_frames',
        '-show_entries',
        'frame=best_effort_timestamp_time',
        '-of',
        'json',
        path,
      ],
      { maxBuffer: 8 * 1024 * 1024, timeout: 120000, signal, windowsHide: true },
      (err, out) => (err ? reject(err) : resolve(out)),
    ),
  );
  return (
    JSON.parse(raw).frames as Array<{ best_effort_timestamp_time?: string }>
  )
    .map((f) => Number(f.best_effort_timestamp_time))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  });
}
