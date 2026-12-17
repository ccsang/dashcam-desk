import { open } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { cachedFileJson } from './file-cache.ts';
import { readJpegExif, readPngExif, type JpegExifMetadata } from './exif.ts';
import type { GpsTrackPoint } from './gps-dat.ts';
import { parseMp4EmbeddedGpsTrack, parseMp4Metadata } from './mp4-metadata.ts';
import type { GeoPoint } from './types.ts';

const MAX_BUILTIN_IMAGE_BYTES = 4 * 1024 * 1024;

function runExternalExiftool(args: readonly string[], timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(
      process.env.EXIFTOOL_PATH || 'exiftool',
      [...args],
      { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`ExifTool 不可用或读取失败：${stderr.trim() || error.message}`));
          return;
        }
        resolve(stdout);
      },
    ),
  );
}

function recordFromExifMetadata(
  meta: JpegExifMetadata,
  tags: readonly string[],
): Record<string, unknown> {
  const full: Record<string, unknown> = {
    DateTimeOriginal: meta.dateTimeOriginal ?? undefined,
    CreateDate: meta.createDate ?? undefined,
    GPSLatitude: meta.gps?.latitude ?? undefined,
    GPSLongitude: meta.gps?.longitude ?? undefined,
    GPSAltitude: meta.gps?.altitudeMeters ?? undefined,
    GPSLatitudeRef: meta.gpsLatitudeRef ?? undefined,
    GPSLongitudeRef: meta.gpsLongitudeRef ?? undefined,
    GPSDateStamp: meta.gpsDateStamp ?? undefined,
    GPSTimeStamp: meta.gpsTimeStamp ?? undefined,
  };
  if (tags.length === 0) return full;
  const selected: Record<string, unknown> = {};
  for (const tag of tags) {
    if (full[tag] !== undefined) selected[tag] = full[tag];
  }
  return selected;
}

async function detectAndReadBuiltinExif(
  path: string,
  tags: readonly string[],
): Promise<Record<string, unknown> | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (!info.isFile() || info.size < 4) return null;
    const probe = Buffer.allocUnsafe(Math.min(16, info.size));
    const { bytesRead } = await handle.read(probe, 0, probe.length, 0);
    if (bytesRead < 4) return null;

    const isJpeg = probe[0] === 0xff && probe[1] === 0xd8;
    const isPng =
      bytesRead >= 8 &&
      probe[0] === 0x89 &&
      probe[1] === 0x50 &&
      probe[2] === 0x4e &&
      probe[3] === 0x47;
    if (isJpeg || isPng) {
      const length = Math.min(info.size, MAX_BUILTIN_IMAGE_BYTES);
      const buffer = Buffer.allocUnsafe(length);
      let filled = 0;
      while (filled < length) {
        const read = await handle.read(buffer, filled, length - filled, filled);
        if (read.bytesRead <= 0) break;
        filled += read.bytesRead;
      }
      const slice = buffer.subarray(0, filled);
      const meta = isJpeg ? readJpegExif(slice) : readPngExif(slice);
      return recordFromExifMetadata(meta, tags);
    }

    const isIsoBmff = bytesRead >= 8 && probe.toString('latin1', 4, 8) === 'ftyp';
    if (isIsoBmff) {
      await handle.close().catch(() => {});
      handle = undefined;
      const meta = await parseMp4Metadata(path);
      if (!meta) return {};
      const full: Record<string, unknown> = {
        CreateDate: meta.rawCreationTime ?? undefined,
        GPSLatitude: meta.gps?.latitude ?? undefined,
        GPSLongitude: meta.gps?.longitude ?? undefined,
        GPSAltitude: meta.gps?.altitudeMeters ?? undefined,
      };
      if (tags.length === 0) return full;
      const selected: Record<string, unknown> = {};
      for (const tag of tags) {
        if (full[tag] !== undefined) selected[tag] = full[tag];
      }
      return selected;
    }

    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function exiftoolJson(path: string, tags: string[]): Promise<Record<string, unknown>> {
  if (!process.env.EXIFTOOL_PATH) {
    const builtin = await detectAndReadBuiltinExif(path, tags);
    if (builtin !== null) return builtin;
  }
  const stdout = await runExternalExiftool(['-j', '-n', ...tags.map((tag) => `-${tag}`), path]);
  const data = JSON.parse(stdout);
  if (!Array.isArray(data) || !data[0] || data[0].Error) {
    throw new Error('ExifTool 未返回有效元数据。');
  }
  return data[0];
}

export function gpsFromExiftool(data: Record<string, unknown>): GeoPoint | null {
  const latitude = data.GPSLatitude;
  const longitude = data.GPSLongitude;
  if (
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180
  )
    return null;
  return {
    latitude,
    longitude,
    ...(typeof data.GPSAltitude === 'number' ? { altitudeMeters: data.GPSAltitude } : {}),
  };
}

/** Embedded GPS is read only for matched event clips, never to analyze all footage. */
export async function readEmbeddedGpsTrack(path: string): Promise<GpsTrackPoint[]> {
  if (!process.env.EXIFTOOL_PATH) {
    const builtin = await cachedFileJson(path, 'gps-track-v3:builtin', () =>
      parseMp4EmbeddedGpsTrack(path),
    ).catch(() => [] as GpsTrackPoint[]);
    if (builtin.length > 0) {
      return builtin.map((pt) => ({
        ...pt,
        capturedAt: pt.capturedAt instanceof Date ? pt.capturedAt : new Date(pt.capturedAt),
      }));
    }
    return [];
  }

  const raw = await cachedFileJson(
    path,
    `gps-track-v1:${process.env.EXIFTOOL_PATH || 'exiftool'}`,
    () =>
      runExternalExiftool([
        '-ee',
        '-n',
        '-q',
        '-q',
        '-p',
        '$GPSDateTime|$GPSLatitude|$GPSLongitude',
        path,
      ]),
  ).catch(() => '');
  return raw
    .split(/\r?\n/)
    .flatMap((line) => {
      const [date, lat, lon] = line.trim().split('|');
      if (!date || !lat || !lon) return [];
      const iso = date.replace(/^(\d{4}):(\d{2}):(\d{2}) /, '$1-$2-$3T');
      const capturedAt = new Date(/[Zz]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
      const gps = gpsFromExiftool({ GPSLatitude: Number(lat), GPSLongitude: Number(lon) });
      return gps && Number.isFinite(capturedAt.getTime())
        ? [{ capturedAt, gps, rawMotionValue: null }]
        : [];
    })
    .sort((left, right) => left.capturedAt.getTime() - right.capturedAt.getTime());
}

/** Read the written file through an independent tool, comparing every required field. */
export async function verifyEvidenceExif(
  path: string,
  expectedDate: string,
  gps?: GeoPoint,
): Promise<Record<string, unknown>> {
  const data = await exiftoolJson(path, [
    'DateTimeOriginal',
    'CreateDate',
    ...(gps ? [
      'GPSLatitude',
      'GPSLongitude',
      'GPSLatitudeRef',
      'GPSLongitudeRef',
      'GPSDateStamp',
      'GPSTimeStamp',
    ] : []),
  ]);
  if (data.DateTimeOriginal !== expectedDate || data.CreateDate !== expectedDate) {
    throw new Error('ExifTool 回读与最终确认的时间不一致，案件包未生成。');
  }
  if (gps) {
    const actual = gpsFromExiftool(data);
    if (
      !actual ||
      Math.abs(actual.latitude - gps.latitude) > 1e-6 ||
      Math.abs(actual.longitude - gps.longitude) > 1e-6 ||
      data.GPSLatitudeRef !== (gps.latitude < 0 ? 'S' : 'N') ||
      data.GPSLongitudeRef !== (gps.longitude < 0 ? 'W' : 'E')
    )
      throw new Error('ExifTool 回读与最终确认的时间/GPS 不一致，案件包未生成。');
  }
  return data;
}
