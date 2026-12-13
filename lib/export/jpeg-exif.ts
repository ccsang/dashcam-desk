import type { GeoPoint } from '../media/types.ts';

const TYPE_BYTE = 1;
const TYPE_ASCII = 2;
const TYPE_LONG = 4;
const TYPE_RATIONAL = 5;

interface ExifEntry {
  tag: number;
  type: number;
  count: number;
  inline?: Buffer;
  value?: number;
  data?: Buffer;
  dataOffset?: number;
}

export interface EvidenceExifInput {
  capturedAt: Date;
  /** Only a verified GPS observation timestamp, never inferred from the event clock. */
  gpsUtcTime?: Date;
  gps?: GeoPoint;
  timeZone?: string;
}

function ascii(value: string): Buffer {
  return Buffer.from(`${value}\0`, 'ascii');
}

function rational(values: readonly [number, number][]): Buffer {
  const result = Buffer.alloc(values.length * 8);
  values.forEach(([numerator, denominator], index) => {
    result.writeUInt32LE(Math.max(0, Math.round(numerator)), index * 8);
    result.writeUInt32LE(Math.max(1, Math.round(denominator)), index * 8 + 4);
  });
  return result;
}

function dms(value: number): readonly [number, number][] {
  const magnitude = Math.abs(value);
  const totalSecondsMillionths = Math.round(magnitude * 3600 * 1_000_000);
  const degrees = Math.floor(totalSecondsMillionths / (3600 * 1_000_000));
  const remAfterDeg = totalSecondsMillionths - degrees * 3600 * 1_000_000;
  const minutes = Math.floor(remAfterDeg / (60 * 1_000_000));
  const secondsMillionths = remAfterDeg - minutes * 60 * 1_000_000;
  return [
    [degrees, 1],
    [minutes, 1],
    [secondsMillionths, 1_000_000],
  ];
}

function localDateTime(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)?.value ?? '00';
  return `${part('year')}:${part('month')}:${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}

function ifdSize(entries: readonly ExifEntry[]): number {
  return 2 + entries.length * 12 + 4;
}

function buildTiff(input: EvidenceExifInput): Buffer {
  const timeZone = input.timeZone ?? 'Asia/Shanghai';
  const dateText = ascii(localDateTime(input.capturedAt, timeZone));
  const ifd0: ExifEntry[] = [];
  const exifIfd: ExifEntry[] = [
    { tag: 0x9003, type: TYPE_ASCII, count: dateText.length, data: dateText },
    { tag: 0x9004, type: TYPE_ASCII, count: dateText.length, data: dateText },
  ];
  const gpsIfd: ExifEntry[] = [];

  const ifd0Offset = 8;
  const ifd0Count = input.gps ? 3 : 2;
  const exifOffset = ifd0Offset + 2 + ifd0Count * 12 + 4;
  const gpsOffset = exifOffset + ifdSize(exifIfd);

  ifd0.push(
    { tag: 0x0132, type: TYPE_ASCII, count: dateText.length, data: dateText },
    { tag: 0x8769, type: TYPE_LONG, count: 1, value: exifOffset },
  );

  if (input.gps) {
    ifd0.push({ tag: 0x8825, type: TYPE_LONG, count: 1, value: gpsOffset });
    const latitudeRef = input.gps.latitude < 0 ? 'S' : 'N';
    const longitudeRef = input.gps.longitude < 0 ? 'W' : 'E';
    gpsIfd.push(
      { tag: 0x0000, type: TYPE_BYTE, count: 4, inline: Buffer.from([2, 3, 0, 0]) },
      { tag: 0x0001, type: TYPE_ASCII, count: 2, inline: ascii(latitudeRef) },
      { tag: 0x0002, type: TYPE_RATIONAL, count: 3, data: rational(dms(input.gps.latitude) as [number, number][]) },
      { tag: 0x0003, type: TYPE_ASCII, count: 2, inline: ascii(longitudeRef) },
      { tag: 0x0004, type: TYPE_RATIONAL, count: 3, data: rational(dms(input.gps.longitude) as [number, number][]) },
    );
    if (typeof input.gps.altitudeMeters === 'number') {
      gpsIfd.push(
        { tag: 0x0005, type: TYPE_BYTE, count: 1, inline: Buffer.from([input.gps.altitudeMeters < 0 ? 1 : 0]) },
        { tag: 0x0006, type: TYPE_RATIONAL, count: 1, data: rational([[Math.abs(input.gps.altitudeMeters) * 1000, 1000]]) },
      );
    }
    if(input.gpsUtcTime) {
    const utcDate=input.gpsUtcTime;
    const utcDateText=ascii(`${utcDate.getUTCFullYear().toString().padStart(4,'0')}:${(utcDate.getUTCMonth()+1).toString().padStart(2,'0')}:${utcDate.getUTCDate().toString().padStart(2,'0')}`);
    gpsIfd.push(
      {
        tag: 0x0007,
        type: TYPE_RATIONAL,
        count: 3,
        data: rational([
          [utcDate.getUTCHours(), 1],
          [utcDate.getUTCMinutes(), 1],
          [utcDate.getUTCSeconds() * 1000 + utcDate.getUTCMilliseconds(), 1000],
        ]),
      },
      { tag: 0x001d, type: TYPE_ASCII, count: utcDateText.length, data: utcDateText },
    );
    }
  }

  const ifds = [
    { offset: ifd0Offset, entries: ifd0 },
    { offset: exifOffset, entries: exifIfd },
    ...(input.gps ? [{ offset: gpsOffset, entries: gpsIfd }] : []),
  ];
  let dataOffset = ifds.reduce(
    (maximum, ifd) => Math.max(maximum, ifd.offset + ifdSize(ifd.entries)),
    8,
  );
  for (const { entries } of ifds) {
    for (const entry of entries) {
      if (!entry.data) continue;
      if (dataOffset % 2 !== 0) dataOffset += 1;
      entry.dataOffset = dataOffset;
      dataOffset += entry.data.length;
    }
  }

  const tiff = Buffer.alloc(dataOffset);
  tiff.write('II', 0, 'ascii');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(ifd0Offset, 4);
  for (const { offset, entries } of ifds) {
    const sorted = [...entries].sort((left, right) => left.tag - right.tag);
    tiff.writeUInt16LE(sorted.length, offset);
    sorted.forEach((entry, index) => {
      const cursor = offset + 2 + index * 12;
      tiff.writeUInt16LE(entry.tag, cursor);
      tiff.writeUInt16LE(entry.type, cursor + 2);
      tiff.writeUInt32LE(entry.count, cursor + 4);
      if (entry.inline) entry.inline.copy(tiff, cursor + 8, 0, Math.min(4, entry.inline.length));
      else if (entry.value !== undefined) tiff.writeUInt32LE(entry.value, cursor + 8);
      else if (entry.data && entry.dataOffset !== undefined) {
        tiff.writeUInt32LE(entry.dataOffset, cursor + 8);
        entry.data.copy(tiff, entry.dataOffset);
      }
    });
  }
  return tiff;
}

function withoutExistingExif(jpeg: Buffer): Buffer {
  const chunks: Buffer[] = [jpeg.subarray(0, 2)];
  let cursor = 2;
  while (cursor + 4 <= jpeg.length && jpeg[cursor] === 0xff) {
    const marker = jpeg[cursor + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = jpeg.readUInt16BE(cursor + 2);
    if (length < 2 || cursor + 2 + length > jpeg.length) break;
    const end = cursor + 2 + length;
    const isExif =
      marker === 0xe1 &&
      jpeg.subarray(cursor + 4, cursor + 10).equals(Buffer.from('Exif\0\0', 'binary'));
    if (!isExif) chunks.push(jpeg.subarray(cursor, end));
    cursor = end;
  }
  chunks.push(jpeg.subarray(cursor));
  return Buffer.concat(chunks);
}

/** Return a JPEG with one standards-based EXIF APP1 segment. */
export function writeEvidenceExif(jpeg: Buffer, input: EvidenceExifInput): Buffer {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new Error('Evidence frame is not a valid JPEG.');
  }
  if (!Number.isFinite(input.capturedAt.getTime())) throw new Error('Capture time is invalid.');
  if(input.gpsUtcTime&&(!input.gps||!Number.isFinite(input.gpsUtcTime.getTime())))throw new Error('Verified GPS UTC timestamp is invalid.');
  const tiff = buildTiff(input);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  if (payload.length + 2 > 0xffff) throw new Error('EXIF payload is too large.');
  const segment = Buffer.alloc(payload.length + 4);
  segment[0] = 0xff;
  segment[1] = 0xe1;
  segment.writeUInt16BE(payload.length + 2, 2);
  payload.copy(segment, 4);
  const clean = withoutExistingExif(jpeg);
  return Buffer.concat([clean.subarray(0, 2), segment, clean.subarray(2)]);
}
