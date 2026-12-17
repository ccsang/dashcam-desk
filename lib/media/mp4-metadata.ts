import { open } from 'node:fs/promises';
import { parseExifDateTime } from './date.ts';
import type { GpsTrackPoint } from './gps-dat.ts';
import type { GeoPoint } from './types.ts';

interface BoxSlice {
  type: string;
  contentStart: number;
  end: number;
}

export interface Mp4VideoStreamMetadata {
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  readonly frameRate: number;
  readonly bitrate: number | null;
}

export interface Mp4AudioStreamMetadata {
  readonly codec: string;
  readonly bitrate: number | null;
}

export interface Mp4FileMetadata {
  readonly durationSeconds: number | null;
  readonly durationMs: number | null;
  readonly createdAt: Date | null;
  readonly rawCreationTime: string | null;
  readonly gps: GeoPoint | null;
  readonly video: Mp4VideoStreamMetadata | null;
  readonly audio: Mp4AudioStreamMetadata | null;
}

const MAC_EPOCH_OFFSET_SECONDS = 2_082_844_800;
const MIN_VALID_UNIX_SECONDS = 315_532_800; // 1980-01-01T00:00:00Z
const MAX_VALID_UNIX_SECONDS = 4_102_444_800; // 2100-01-01T00:00:00Z
const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MAX_TOP_LEVEL_SCAN_BOXES = 512;
const MAX_FREE_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_METADATA_TRACK_BYTES = 8 * 1024 * 1024;

function childBoxes(buffer: Buffer, start: number, end: number): BoxSlice[] {
  const result: BoxSlice[] = [];
  let cursor = start;
  while (cursor + 8 <= end) {
    let size = buffer.readUInt32BE(cursor);
    const type = buffer.toString('latin1', cursor + 4, cursor + 8);
    let headerSize = 8;
    if (size === 1) {
      if (cursor + 16 > end) break;
      const big = buffer.readBigUInt64BE(cursor + 8);
      if (big > BigInt(end - cursor)) break;
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = end - cursor;
    }
    if (!Number.isSafeInteger(size) || size < headerSize || cursor + size > end) break;
    result.push({ type, contentStart: cursor + headerSize, end: cursor + size });
    cursor += size;
  }
  return result;
}

function macSecondsToIso(macSeconds: number): string | null {
  if (!Number.isFinite(macSeconds) || macSeconds <= MAC_EPOCH_OFFSET_SECONDS) return null;
  const unixSeconds = macSeconds - MAC_EPOCH_OFFSET_SECONDS;
  if (unixSeconds < MIN_VALID_UNIX_SECONDS || unixSeconds > MAX_VALID_UNIX_SECONDS) return null;
  const date = new Date(unixSeconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function readExact(
  handle: Awaited<ReturnType<typeof open>>,
  offset: number,
  length: number,
): Promise<Buffer | null> {
  return (async () => {
    const buf = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buf, filled, length - filled, offset + filled);
      if (bytesRead <= 0) return null;
      filled += bytesRead;
    }
    return buf;
  })();
}

interface TopLevelBoxes {
  readonly fileSize: number;
  readonly isIsoBmff: boolean;
  readonly moovOffset: number | null;
  readonly moovSize: number;
  readonly extraGpsBoxes: ReadonlyArray<{ readonly offset: number; readonly size: number }>;
}

async function scanTopLevelBoxes(
  handle: Awaited<ReturnType<typeof open>>,
): Promise<TopLevelBoxes> {
  const info = await handle.stat();
  const empty: TopLevelBoxes = {
    fileSize: info.size,
    isIsoBmff: false,
    moovOffset: null,
    moovSize: 0,
    extraGpsBoxes: [],
  };
  if (!info.isFile() || info.size < 16) return empty;

  const header = Buffer.allocUnsafe(16);
  let offset = 0;
  let sawFtyp = false;
  let moovOffset: number | null = null;
  let moovSize = 0;
  const extraGpsBoxes: Array<{ offset: number; size: number }> = [];

  for (let count = 0; count < MAX_TOP_LEVEL_SCAN_BOXES && offset + 8 <= info.size; count += 1) {
    const { bytesRead } = await handle.read(header, 0, 16, offset);
    if (bytesRead < 8) break;
    let size = header.readUInt32BE(0);
    const type = header.toString('latin1', 4, 8);
    if (size === 1) {
      if (bytesRead < 16) break;
      const big = header.readBigUInt64BE(8);
      if (big > BigInt(info.size - offset)) break;
      size = Number(big);
    } else if (size === 0) {
      size = info.size - offset;
    }
    if (!Number.isSafeInteger(size) || size < 8 || offset + size > info.size) break;

    if (offset === 0) {
      if (type !== 'ftyp') return empty;
      sawFtyp = true;
    }
    if (type === 'moov' && size <= MAX_MOOV_BYTES && moovOffset === null) {
      moovOffset = offset;
      moovSize = size;
    } else if (type === 'free' || type === 'gps ' || type === 'skip' || type === 'udta') {
      extraGpsBoxes.push({ offset, size });
    }
    offset += size;
  }

  return {
    fileSize: info.size,
    isIsoBmff: sawFtyp,
    moovOffset,
    moovSize,
    extraGpsBoxes,
  };
}

function parseMvhd(
  mvhd: Buffer,
): { durationSeconds: number | null; rawCreationTime: string | null } {
  if (mvhd.length < 20) return { durationSeconds: null, rawCreationTime: null };
  const version = mvhd[0];
  let creationSeconds = 0;
  let timescale = 0;
  let durationTicks = 0;

  if (version === 0 && mvhd.length >= 20) {
    creationSeconds = mvhd.readUInt32BE(4);
    timescale = mvhd.readUInt32BE(12);
    durationTicks = mvhd.readUInt32BE(16);
  } else if (version === 1 && mvhd.length >= 32) {
    const bigCreation = mvhd.readBigUInt64BE(4);
    creationSeconds = bigCreation <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigCreation) : 0;
    timescale = mvhd.readUInt32BE(20);
    const bigDuration = mvhd.readBigUInt64BE(24);
    durationTicks = bigDuration <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigDuration) : 0;
  } else {
    return { durationSeconds: null, rawCreationTime: null };
  }

  const durationSeconds =
    timescale > 0 && Number.isFinite(durationTicks) && durationTicks >= 0
      ? durationTicks / timescale
      : null;
  return {
    durationSeconds,
    rawCreationTime: macSecondsToIso(creationSeconds),
  };
}

function parseMdhd(
  mdhd: Buffer,
): { timescale: number | null; durationSeconds: number | null; rawCreationTime: string | null } {
  if (mdhd.length < 24) {
    return { timescale: null, durationSeconds: null, rawCreationTime: null };
  }
  const version = mdhd[0];
  let creationSeconds = 0;
  let timescale = 0;
  let durationTicks = 0;

  if (version === 0) {
    creationSeconds = mdhd.readUInt32BE(4);
    timescale = mdhd.readUInt32BE(12);
    durationTicks = mdhd.readUInt32BE(16);
  } else if (version === 1 && mdhd.length >= 32) {
    const bigCreation = mdhd.readBigUInt64BE(4);
    creationSeconds = bigCreation <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigCreation) : 0;
    timescale = mdhd.readUInt32BE(20);
    const bigDuration = mdhd.readBigUInt64BE(24);
    durationTicks = bigDuration <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bigDuration) : 0;
  } else {
    return { timescale: null, durationSeconds: null, rawCreationTime: null };
  }

  return {
    timescale: timescale > 0 ? timescale : null,
    durationSeconds: timescale > 0 && durationTicks >= 0 ? durationTicks / timescale : null,
    rawCreationTime: macSecondsToIso(creationSeconds),
  };
}

function mapVideoCodec(sampleType: string): string {
  switch (sampleType) {
    case 'avc1':
    case 'avc3':
      return 'h264';
    case 'hvc1':
    case 'hev1':
      return 'hevc';
    case 'mp4v':
      return 'mpeg4';
    case 'av01':
      return 'av1';
    case 'vp09':
      return 'vp9';
    default:
      return sampleType.trim();
  }
}

function mapAudioCodec(sampleType: string): string {
  switch (sampleType) {
    case 'mp4a':
      return 'aac';
    case 'sowt':
      return 'pcm_s16le';
    case 'twos':
      return 'pcm_s16be';
    case 'lpcm':
      return 'pcm_s16le';
    case 'alaw':
      return 'pcm_alaw';
    case 'ulaw':
      return 'pcm_mulaw';
    case 'ac-3':
      return 'ac3';
    case 'ec-3':
      return 'eac3';
    case 'Opus':
      return 'opus';
    default:
      return sampleType.trim();
  }
}

function totalStszBytes(stsz: Buffer): { sampleCount: number; totalBytes: number | null } {
  if (stsz.length < 12) return { sampleCount: 0, totalBytes: null };
  const uniformSize = stsz.readUInt32BE(4);
  const sampleCount = stsz.readUInt32BE(8);
  if (uniformSize > 0) {
    return { sampleCount, totalBytes: uniformSize * sampleCount };
  }
  if (12 + sampleCount * 4 > stsz.length) return { sampleCount, totalBytes: null };
  let total = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    total += stsz.readUInt32BE(12 + i * 4);
  }
  return { sampleCount, totalBytes: total };
}

function parseSttsSummary(
  stts: Buffer,
  timescale: number | null,
): { sampleCount: number; frameRate: number } {
  if (stts.length < 8) return { sampleCount: 0, frameRate: 0 };
  const entryCount = stts.readUInt32BE(4);
  if (8 + entryCount * 8 > stts.length) return { sampleCount: 0, frameRate: 0 };
  let sampleCount = 0;
  let totalTicks = 0;
  for (let i = 0; i < entryCount; i += 1) {
    const count = stts.readUInt32BE(8 + i * 8);
    const delta = stts.readUInt32BE(12 + i * 8);
    sampleCount += count;
    totalTicks += count * delta;
  }
  const frameRate =
    timescale && timescale > 0 && sampleCount > 0 && totalTicks > 0
      ? (sampleCount * timescale) / totalTicks
      : 0;
  return { sampleCount, frameRate };
}

function parseIso6709(raw: string): GeoPoint | null {
  const match = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?\/?$/u.exec(
    raw.trim(),
  );
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return null;
  }
  const altitude = match[3] !== undefined ? Number(match[3]) : undefined;
  return altitude !== undefined && Number.isFinite(altitude)
    ? { latitude, longitude, altitudeMeters: altitude }
    : { latitude, longitude };
}

function parseUdtaAndMeta(
  moov: Buffer,
  rootChildren: BoxSlice[],
): { gps: GeoPoint | null; creationTime: string | null } {
  let gps: GeoPoint | null = null;
  let creationTime: string | null = null;

  const inspectKeysMeta = (metaSlice: BoxSlice) => {
    const metaStart =
      metaSlice.end - metaSlice.contentStart >= 4 &&
      moov.readUInt32BE(metaSlice.contentStart) === 0
        ? metaSlice.contentStart + 4
        : metaSlice.contentStart;
    const children = childBoxes(moov, metaStart, metaSlice.end);
    const keysBox = children.find((box) => box.type === 'keys');
    const ilstBox = children.find((box) => box.type === 'ilst');
    const keys: string[] = [];
    if (keysBox && keysBox.contentStart + 8 <= keysBox.end) {
      const entryCount = keysBox.end - keysBox.contentStart >= 8 ? moov.readUInt32BE(keysBox.contentStart + 4) : 0;
      let cursor = keysBox.contentStart + 8;
      for (let i = 0; i < entryCount && cursor + 8 <= keysBox.end; i += 1) {
        const keySize = moov.readUInt32BE(cursor);
        if (keySize < 8 || cursor + keySize > keysBox.end) break;
        keys.push(moov.toString('utf8', cursor + 8, cursor + keySize));
        cursor += keySize;
      }
    }
    if (!ilstBox) return;

    for (const item of childBoxes(moov, ilstBox.contentStart, ilstBox.end)) {
      let keyName = item.type;
      if (/^\0\0[\x00-\xff]{2}$/u.test(item.type) || item.type.charCodeAt(0) === 0) {
        const keyIndex = moov.readUInt32BE(item.contentStart - 4) - 1;
        if (keyIndex >= 0 && keyIndex < keys.length) keyName = keys[keyIndex];
      }
      const dataBox = childBoxes(moov, item.contentStart, item.end).find((b) => b.type === 'data');
      const value = dataBox
        ? moov.toString('utf8', Math.min(dataBox.end, dataBox.contentStart + 8), dataBox.end).trim()
        : moov.toString('utf8', Math.min(item.end, item.contentStart + 4), item.end).trim();
      if (!value) continue;

      if (
        !gps &&
        (keyName === '\xa9xyz' ||
          keyName.toLowerCase().includes('location.iso6709') ||
          keyName.toLowerCase() === 'location')
      ) {
        gps = parseIso6709(value);
      }
      if (
        !creationTime &&
        (keyName === '\xa9day' ||
          keyName.toLowerCase().includes('creationdate') ||
          keyName.toLowerCase() === 'creation_time')
      ) {
        if (Number.isFinite(Date.parse(value))) creationTime = value;
      }
    }
  };

  for (const box of rootChildren) {
    if (box.type === 'meta') inspectKeysMeta(box);
    if (box.type === 'udta') {
      for (const udtaChild of childBoxes(moov, box.contentStart, box.end)) {
        if (udtaChild.type === 'meta') {
          inspectKeysMeta(udtaChild);
        } else if (udtaChild.type === '\xa9xyz' && !gps && udtaChild.contentStart + 4 <= udtaChild.end) {
          const len = udtaChild.end - udtaChild.contentStart >= 2 ? moov.readUInt16BE(udtaChild.contentStart) : 0;
          const textStart = udtaChild.contentStart + 4 <= udtaChild.end ? udtaChild.contentStart + 4 : udtaChild.contentStart;
          const textEnd = len > 0 ? Math.min(udtaChild.end, textStart + len) : udtaChild.end;
          gps = parseIso6709(moov.toString('utf8', textStart, textEnd));
        } else if (udtaChild.type === '\xa9day' && !creationTime && udtaChild.contentStart + 4 <= udtaChild.end) {
          const text = moov.toString('utf8', udtaChild.contentStart + 4, udtaChild.end).trim();
          if (Number.isFinite(Date.parse(text))) creationTime = text;
        }
      }
    }
  }

  return { gps, creationTime };
}

/**
 * Parse MP4/MOV container metadata (duration, creation time, stream codecs,
 * dimensions, frame rate, bitrates, and ISO-6709 location) without launching ffprobe.
 */
export async function parseMp4Metadata(path: string): Promise<Mp4FileMetadata | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const top = await scanTopLevelBoxes(handle);
    if (!top.isIsoBmff || top.moovOffset === null || top.moovSize <= 8) return null;

    const moov = await readExact(handle, top.moovOffset, top.moovSize);
    if (!moov) return null;

    const rootChildren = childBoxes(moov, 8, moov.length);
    const mvhdBox = rootChildren.find((box) => box.type === 'mvhd');
    const mvhd = mvhdBox ? parseMvhd(moov.subarray(mvhdBox.contentStart, mvhdBox.end)) : { durationSeconds: null, rawCreationTime: null };
    const udtaMeta = parseUdtaAndMeta(moov, rootChildren);

    let video: Mp4VideoStreamMetadata | null = null;
    let audio: Mp4AudioStreamMetadata | null = null;
    let streamCreationTime: string | null = null;

    for (const trak of rootChildren) {
      if (trak.type !== 'trak') continue;
      const trakChildren = childBoxes(moov, trak.contentStart, trak.end);
      const mdia = trakChildren.find((box) => box.type === 'mdia');
      if (!mdia) continue;
      const mdiaChildren = childBoxes(moov, mdia.contentStart, mdia.end);
      const hdlr = mdiaChildren.find((box) => box.type === 'hdlr');
      if (!hdlr || hdlr.end - hdlr.contentStart < 12) continue;
      const handlerType = moov.toString('latin1', hdlr.contentStart + 8, hdlr.contentStart + 12);
      if (handlerType !== 'vide' && handlerType !== 'soun') continue;

      const mdhdSlice = mdiaChildren.find((box) => box.type === 'mdhd');
      const mdhd = mdhdSlice ? parseMdhd(moov.subarray(mdhdSlice.contentStart, mdhdSlice.end)) : { timescale: null, durationSeconds: null, rawCreationTime: null };
      if (!streamCreationTime && mdhd.rawCreationTime) {
        streamCreationTime = mdhd.rawCreationTime;
      }

      const minf = mdiaChildren.find((box) => box.type === 'minf');
      if (!minf) continue;
      const stbl = childBoxes(moov, minf.contentStart, minf.end).find((box) => box.type === 'stbl');
      if (!stbl) continue;
      const stblChildren = childBoxes(moov, stbl.contentStart, stbl.end);

      const stsdSlice = stblChildren.find((box) => box.type === 'stsd');
      if (!stsdSlice || stsdSlice.end - stsdSlice.contentStart < 16) continue;
      const stsd = moov.subarray(stsdSlice.contentStart, stsdSlice.end);
      const entrySize = stsd.readUInt32BE(8);
      const sampleType = stsd.toString('latin1', 12, 16);
      if (entrySize < 16 || 8 + entrySize > stsd.length) continue;

      const stszSlice = stblChildren.find((box) => box.type === 'stsz');
      const stsz = stszSlice ? totalStszBytes(moov.subarray(stszSlice.contentStart, stszSlice.end)) : { sampleCount: 0, totalBytes: null };
      const trackDuration = mdhd.durationSeconds ?? mvhd.durationSeconds;

      if (handlerType === 'vide' && !video && entrySize >= 86) {
        const width = stsd.readUInt16BE(8 + 32);
        const height = stsd.readUInt16BE(8 + 34);
        const sttsSlice = stblChildren.find((box) => box.type === 'stts');
        const stts = sttsSlice ? parseSttsSummary(moov.subarray(sttsSlice.contentStart, sttsSlice.end), mdhd.timescale) : { sampleCount: 0, frameRate: 0 };
        const bitrate =
          stsz.totalBytes !== null && trackDuration && trackDuration > 0
            ? Math.round((stsz.totalBytes * 8) / trackDuration)
            : null;
        video = {
          codec: mapVideoCodec(sampleType),
          width,
          height,
          frameRate: stts.frameRate,
          bitrate,
        };
      } else if (handlerType === 'soun' && !audio) {
        const bitrate =
          stsz.totalBytes !== null && trackDuration && trackDuration > 0
            ? Math.round((stsz.totalBytes * 8) / trackDuration)
            : null;
        audio = {
          codec: mapAudioCodec(sampleType),
          bitrate,
        };
      }
    }

    const durationSeconds = mvhd.durationSeconds;
    const durationMs =
      durationSeconds !== null && Number.isFinite(durationSeconds) && durationSeconds >= 0
        ? Math.round(durationSeconds * 1000)
        : null;
    const rawCreationTime = udtaMeta.creationTime ?? mvhd.rawCreationTime ?? streamCreationTime;
    const parsedEpoch = rawCreationTime ? Date.parse(rawCreationTime) : NaN;
    const createdAt = Number.isFinite(parsedEpoch) ? new Date(parsedEpoch) : null;

    let firstMoovGps: GeoPoint | null = udtaMeta.gps;
    if (!firstMoovGps) {
      const moovGpsEntries = readMoovGpsIndexEntries(rootChildren, moov, top.fileSize);
      for (const entry of moovGpsEntries.slice(0, 5)) {
        const chunk = await readExact(handle, entry.offset, entry.size);
        if (!chunk) continue;
        const pts = extractGpsPointsFromText(chunk.toString('latin1'));
        if (pts.length > 0) {
          firstMoovGps = pts[0].gps;
          break;
        }
      }
    }

    return {
      durationSeconds,
      durationMs,
      createdAt,
      rawCreationTime,
      gps: firstMoovGps,
      video,
      audio,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function nmeaCoordToDecimal(rawValue: string, hemisphere: string): number | null {
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num < 0) return null;
  const degrees = Math.floor(num / 100);
  const minutes = num - degrees * 100;
  if (minutes >= 60) return null;
  const decimal = degrees + minutes / 60;
  const hemi = hemisphere.toUpperCase();
  if (hemi === 'S' || hemi === 'W') return -decimal;
  if (hemi === 'N' || hemi === 'E') return decimal;
  return null;
}

function parseNmeaRmc(fields: string[]): GpsTrackPoint | null {
  if (fields.length < 10) return null;
  const timeStr = fields[1];
  const status = fields[2];
  if (status !== 'A' || !/^\d{6}/u.test(timeStr)) return null;
  const dateStr = fields[9];
  if (!/^\d{6}$/u.test(dateStr)) return null;

  const lat = nmeaCoordToDecimal(fields[3], fields[4]);
  const lon = nmeaCoordToDecimal(fields[5], fields[6]);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  const day = Number(dateStr.slice(0, 2));
  const month = Number(dateStr.slice(2, 4));
  const year = 2000 + Number(dateStr.slice(4, 6));
  const hour = Number(timeStr.slice(0, 2));
  const minute = Number(timeStr.slice(2, 4));
  const secondWhole = Number(timeStr.slice(4, 6));
  const msMatch = /\.(\d{1,3})/u.exec(timeStr);
  const millisecond = msMatch ? Number(msMatch[1].padEnd(3, '0')) : 0;
  const capturedAt = new Date(Date.UTC(year, month - 1, day, hour, minute, secondWhole, millisecond));
  if (!Number.isFinite(capturedAt.getTime())) return null;

  const knots = Number(fields[7]);
  const speedKmh = Number.isFinite(knots) && knots >= 0 ? knots * 1.852 : null;
  return {
    capturedAt,
    gps: { latitude: lat, longitude: lon },
    rawMotionValue: speedKmh,
  };
}

function extractGpsPointsFromText(text: string): GpsTrackPoint[] {
  const points: GpsTrackPoint[] = [];
  let lastUtcDatePrefix: string | null = null;

  for (const rawLine of text.split(/[\r\n\0]+/u)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.includes('$GPRMC') || line.includes('$GNRMC')) {
      const start = line.indexOf('$G');
      const sentence = line.slice(start).split('*')[0];
      const fields = sentence.split(',');
      const point = parseNmeaRmc(fields);
      if (point) {
        lastUtcDatePrefix = point.capturedAt.toISOString().slice(0, 10);
        points.push(point);
      }
      continue;
    }

    if ((line.includes('$GPGGA') || line.includes('$GNGGA')) && lastUtcDatePrefix) {
      const start = line.indexOf('$G');
      const fields = line.slice(start).split('*')[0].split(',');
      const timeStr = fields[1];
      const fix = fields[6];
      if ((fix === '1' || fix === '2') && /^\d{6}/u.test(timeStr)) {
        const lat = nmeaCoordToDecimal(fields[2], fields[3]);
        const lon = nmeaCoordToDecimal(fields[4], fields[5]);
        const alt = fields[9] ? Number(fields[9]) : NaN;
        if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          const capturedAt = new Date(
            `${lastUtcDatePrefix}T${timeStr.slice(0, 2)}:${timeStr.slice(2, 4)}:${timeStr.slice(4, 6)}Z`,
          );
          if (Number.isFinite(capturedAt.getTime())) {
            points.push({
              capturedAt,
              gps: Number.isFinite(alt)
                ? { latitude: lat, longitude: lon, altitudeMeters: alt }
                : { latitude: lat, longitude: lon },
              rawMotionValue: null,
            });
          }
        }
      }
      continue;
    }

    const csvMatch =
      /^(\d{14}),([+-]?\d+(?:\.\d+)?),([NS]),([+-]?\d+(?:\.\d+)?),([EW]),([^,]*),([^,\r\n]*)$/u.exec(
        line,
      );
    if (csvMatch) {
      const capturedAt = parseExifDateTime(
        `${csvMatch[1].slice(0, 4)}:${csvMatch[1].slice(4, 6)}:${csvMatch[1].slice(6, 8)} ${csvMatch[1].slice(8, 10)}:${csvMatch[1].slice(10, 12)}:${csvMatch[1].slice(12, 14)}`,
      );
      const lat = Number(csvMatch[2]);
      const lon = Number(csvMatch[4]);
      const alt = Number(csvMatch[7]);
      if (capturedAt && Number.isFinite(lat) && Number.isFinite(lon)) {
        const signedLat = csvMatch[3] === 'S' ? -Math.abs(lat) : Math.abs(lat);
        const signedLon = csvMatch[5] === 'W' ? -Math.abs(lon) : Math.abs(lon);
        if (Math.abs(signedLat) <= 90 && Math.abs(signedLon) <= 180) {
          const speed = Number(csvMatch[6]);
          points.push({
            capturedAt,
            gps: Number.isFinite(alt)
              ? { latitude: signedLat, longitude: signedLon, altitudeMeters: alt }
              : { latitude: signedLat, longitude: signedLon },
            rawMotionValue: Number.isFinite(speed) ? speed : null,
          });
        }
      }
    }
  }

  return points;
}

function readChunkOffsets(stblChildren: BoxSlice[], moov: Buffer): number[] {
  const stco = stblChildren.find((box) => box.type === 'stco');
  if (stco && stco.end - stco.contentStart >= 8) {
    const count = moov.readUInt32BE(stco.contentStart + 4);
    const offsets: number[] = [];
    for (let i = 0; i < count && stco.contentStart + 8 + i * 4 + 4 <= stco.end; i += 1) {
      offsets.push(moov.readUInt32BE(stco.contentStart + 8 + i * 4));
    }
    return offsets;
  }
  const co64 = stblChildren.find((box) => box.type === 'co64');
  if (co64 && co64.end - co64.contentStart >= 8) {
    const count = moov.readUInt32BE(co64.contentStart + 4);
    const offsets: number[] = [];
    for (let i = 0; i < count && co64.contentStart + 8 + i * 8 + 8 <= co64.end; i += 1) {
      const value = Number(moov.readBigUInt64BE(co64.contentStart + 8 + i * 8));
      if (Number.isSafeInteger(value)) offsets.push(value);
    }
    return offsets;
  }
  return [];
}

function readMoovGpsIndexEntries(
  rootChildren: readonly BoxSlice[],
  moov: Buffer,
  fileSize: number,
): Array<{ offset: number; size: number }> {
  const entries: Array<{ offset: number; size: number }> = [];
  const gpsBoxes: BoxSlice[] = [];
  for (const child of rootChildren) {
    if (child.type === 'gps ') gpsBoxes.push(child);
    else if (child.type === 'udta') {
      for (const sub of childBoxes(moov, child.contentStart, child.end)) {
        if (sub.type === 'gps ') gpsBoxes.push(sub);
      }
    }
  }

  for (const box of gpsBoxes) {
    const start = box.contentStart;
    const len = box.end - start;
    if (len < 16) continue;

    // Novatek/Vantrue moov/gps index format:
    // [0..3] version/flags (e.g. 0x00000101), [4..7] entryCount, followed by (uint32 offset, uint32 size) pairs.
    const declaredCount = moov.readUInt32BE(start + 4);
    const maxPairs = Math.floor((len - 8) / 8);
    const pairCount =
      declaredCount > 0 && declaredCount <= maxPairs ? declaredCount : maxPairs;

    let added = 0;
    for (let i = 0; i < pairCount; i += 1) {
      const pos = start + 8 + i * 8;
      const offset = moov.readUInt32BE(pos);
      const size = moov.readUInt32BE(pos + 4);
      if (offset > 0 && size >= 24 && size <= 262_144 && offset + size <= fileSize) {
        entries.push({ offset, size });
        added += 1;
      }
    }

    // Fallback for 64-bit offset tables (uint64 offset + uint32 size or uint64 offset + uint64 size)
    if (added === 0 && len >= 20) {
      const stride = declaredCount > 0 && 8 + declaredCount * 16 <= len ? 16 : 12;
      const maxBigPairs = Math.floor((len - 8) / stride);
      const bigCount =
        declaredCount > 0 && declaredCount <= maxBigPairs ? declaredCount : maxBigPairs;
      for (let i = 0; i < bigCount; i += 1) {
        const pos = start + 8 + i * stride;
        const offset = Number(moov.readBigUInt64BE(pos));
        const size = stride === 16 ? Number(moov.readBigUInt64BE(pos + 8)) : moov.readUInt32BE(pos + 8);
        if (
          Number.isSafeInteger(offset) &&
          Number.isSafeInteger(size) &&
          offset > 0 &&
          size >= 24 &&
          size <= 262_144 &&
          offset + size <= fileSize
        ) {
          entries.push({ offset, size });
        }
      }
    }
  }

  return entries;
}

/**
 * Extract embedded GPS track points from dashcam MP4 metadata tracks or
 * dashcam `free`/`gps `/`udta` boxes without launching ExifTool.
 */
export async function parseMp4EmbeddedGpsTrack(path: string): Promise<GpsTrackPoint[]> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const top = await scanTopLevelBoxes(handle);
    if (!top.isIsoBmff) return [];

    const points: GpsTrackPoint[] = [];

    let scannedExtraBytes = 0;
    for (const box of top.extraGpsBoxes) {
      if (scannedExtraBytes >= MAX_FREE_SCAN_BYTES) break;
      const toRead = Math.min(box.size, MAX_FREE_SCAN_BYTES - scannedExtraBytes);
      if (toRead < 24) continue;
      const buf = await readExact(handle, box.offset, toRead);
      scannedExtraBytes += toRead;
      if (buf) points.push(...extractGpsPointsFromText(buf.toString('latin1')));
    }

    if (top.moovOffset !== null && top.moovSize > 8) {
      const moov = await readExact(handle, top.moovOffset, top.moovSize);
      if (moov) {
        points.push(...extractGpsPointsFromText(moov.toString('latin1')));
        const rootChildren = childBoxes(moov, 8, moov.length);
        let readTrackBytes = 0;
        for (const entry of readMoovGpsIndexEntries(rootChildren, moov, top.fileSize)) {
          if (readTrackBytes >= MAX_METADATA_TRACK_BYTES) break;
          const len = Math.min(entry.size, MAX_METADATA_TRACK_BYTES - readTrackBytes);
          const chunk = await readExact(handle, entry.offset, len);
          readTrackBytes += len;
          if (chunk) points.push(...extractGpsPointsFromText(chunk.toString('latin1')));
        }
        for (const trak of rootChildren) {
          if (trak.type !== 'trak' || readTrackBytes >= MAX_METADATA_TRACK_BYTES) continue;
          const mdia = childBoxes(moov, trak.contentStart, trak.end).find((b) => b.type === 'mdia');
          if (!mdia) continue;
          const mdiaChildren = childBoxes(moov, mdia.contentStart, mdia.end);
          const hdlr = mdiaChildren.find((b) => b.type === 'hdlr');
          if (!hdlr || hdlr.end - hdlr.contentStart < 12) continue;
          const handlerType = moov.toString('latin1', hdlr.contentStart + 8, hdlr.contentStart + 12);
          if (handlerType === 'vide' || handlerType === 'soun') continue;

          const minf = mdiaChildren.find((b) => b.type === 'minf');
          if (!minf) continue;
          const stbl = childBoxes(moov, minf.contentStart, minf.end).find((b) => b.type === 'stbl');
          if (!stbl) continue;
          const stblChildren = childBoxes(moov, stbl.contentStart, stbl.end);
          const offsets = readChunkOffsets(stblChildren, moov);
          const stszSlice = stblChildren.find((b) => b.type === 'stsz');
          const stszSummary = stszSlice
            ? totalStszBytes(moov.subarray(stszSlice.contentStart, stszSlice.end))
            : { sampleCount: 0, totalBytes: null };
          const estimatedChunkSize =
            offsets.length > 0 && stszSummary.totalBytes && stszSummary.totalBytes > 0
              ? Math.min(262_144, Math.max(256, Math.ceil(stszSummary.totalBytes / offsets.length) + 64))
              : 4096;

          for (const offset of offsets) {
            if (offset < 0 || offset >= top.fileSize || readTrackBytes >= MAX_METADATA_TRACK_BYTES) break;
            const len = Math.min(estimatedChunkSize, top.fileSize - offset, MAX_METADATA_TRACK_BYTES - readTrackBytes);
            if (len <= 0) break;
            const chunk = await readExact(handle, offset, len);
            readTrackBytes += len;
            if (chunk) points.push(...extractGpsPointsFromText(chunk.toString('latin1')));
          }
        }
      }
    }

    const deduped = new Map<number, GpsTrackPoint>();
    for (const point of points) {
      const ms = point.capturedAt.getTime();
      if (!deduped.has(ms)) deduped.set(ms, point);
    }
    return [...deduped.values()].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => {});
  }
}
