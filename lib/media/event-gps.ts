import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { Awaitable, SourceDevice } from '../plugins/contracts.ts';
import { legacySource } from '../plugins/legacy.ts';
import { sourceFile } from '../plugins/source-policy.ts';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gpsAtTime, type GpsTrackPoint } from './gps-dat.ts';
import { readEmbeddedGpsTrack } from './exiftool.ts';
import type { EvidenceGpsSamples } from '../review/gps.ts';

async function dailyPaths(photoPath: string, root: string, at: Date, timeZone: string, device?: SourceDevice) {
  if (!device) {
    // Established imports can select a nested Photo folder below the card's root.
    const roots = new Set([root]);
    let directory = dirname(photoPath);
    for (let depth = 0; depth < 3 && directory !== dirname(directory); depth++) {
      roots.add(directory);
      directory = dirname(directory);
    }
    const all = await Promise.all([...roots].map(async folder => (await legacySource.sidecars!(
      {name: basename(photoPath), relativePath: basename(photoPath)}, at, timeZone)).map(({relativePath}) => ({root: folder, file: join(folder, relativePath)}))));
    return all.flat();
  }
  const entries = await device.sidecars?.(sourceFile({path: photoPath, rootPath: root, name: basename(photoPath)}), at, timeZone) ?? [];
  return entries.slice(0, 32).flatMap(({relativePath}) => {
    const file = resolve(root, relativePath);
    return !isAbsolute(relativePath) && file.startsWith(resolve(root) + sep) ? [{root, file}] : [];
  });
}

async function readTrackFile(root: string, file: string, parse: (text: string, timeZone: string) => Awaitable<GpsTrackPoint[]>, timeZone: string) {
  const rel = relative(root, file);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return [];
  const [realRoot, realFile] = await Promise.all([realpath(root), realpath(file)]);
  if (realFile !== resolve(realRoot, rel) || !realFile.startsWith(realRoot + sep)) return [];
  const handle = await open(realFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 16 * 1024 * 1024) return [];
    const buffer = Buffer.alloc(info.size);
    const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
    return await parse(buffer.subarray(0, bytesRead).toString('utf8'), timeZone);
  } finally {await handle.close();}
}

export async function recorderGpsTrack(
  photoPath: string,
  root: string,
  at: Date,
  options: { timeZone?: string; tracks?: Map<string, Promise<GpsTrackPoint[]>>; device?: SourceDevice } = {},
) {
  const timeZone = options.timeZone ?? 'Asia/Shanghai';
  const device = options.device ?? legacySource;
  if (!device.parseTrack) return [];
  const files = await dailyPaths(photoPath, root, at, timeZone, options.device);
  const points = new Map<number, GpsTrackPoint>();
  for (const {root, file} of files) {
    let task = options.tracks?.get(file);
    if (!task) {
      task = readTrackFile(root, file, (text, zone) => device.parseTrack!(text, zone), timeZone).catch(() => []);
      options.tracks?.set(file, task);
    }
    for (const point of await task) {
      if (!points.has(point.capturedAt.getTime())) points.set(point.capturedAt.getTime(), point);
    }
  }
  return [...points.values()].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
}

export async function recorderGpsAtTime(photoPath: string, root: string, at: Date,
  options?: Parameters<typeof recorderGpsTrack>[3]) {
  // Keep short-gap and near-sample limits for a track with missing points.
  return gpsAtTime(await recorderGpsTrack(photoPath, root, at, options), at);
}

export async function sampleEvidenceGps(
  photoPath: string, root: string, videoPath: string, at: Date,
  { timeZone, readTrack = readEmbeddedGpsTrack, device }: {
    timeZone?: string; readTrack?: typeof readEmbeddedGpsTrack; device?: SourceDevice;
  } = {},
): Promise<EvidenceGpsSamples> {
  const [daily, track] = await Promise.all([
    recorderGpsAtTime(photoPath, root, at, { timeZone, device }),
    readTrack(videoPath),
  ]);
  return { daily, embedded: gpsAtTime(track, at) };
}
