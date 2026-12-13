import { parseExifDateTime, type TimestampParseOptions } from './date.ts';
import type { GeoPoint } from './types.ts';

const JPEG_SOI = 0xffd8;
const APP1_MARKER = 0xe1;
const EXIF_PREAMBLE = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const DEFAULT_MAX_SCAN_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_IFD_ENTRIES = 256;

const TAG_DATE_TIME = 0x0132;
const TAG_EXIF_IFD = 0x8769;
const TAG_GPS_IFD = 0x8825;
const TAG_DATE_TIME_ORIGINAL = 0x9003;
const TAG_DATE_TIME_DIGITIZED = 0x9004;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;
const TAG_SUBSEC_TIME_ORIGINAL = 0x9291;

const GPS_LATITUDE_REF = 0x0001;
const GPS_LATITUDE = 0x0002;
const GPS_LONGITUDE_REF = 0x0003;
const GPS_LONGITUDE = 0x0004;
const GPS_ALTITUDE_REF = 0x0005;
const GPS_ALTITUDE = 0x0006;
const GPS_TIME_STAMP = 0x0007;
const GPS_DATE_STAMP = 0x001d;

export interface ExifReadOptions extends TimestampParseOptions {
  /** Stop looking for APP1 after this many bytes. */
  readonly maxScanBytes?: number;
  /** Upper bound for a single IFD, protecting against hostile entry counts. */
  readonly maxIfdEntries?: number;
}

export interface JpegExifMetadata {
  readonly capturedAt: Date | null;
  readonly dateTimeOriginal: string | null;
  readonly createDate: string | null;
  readonly gps: GeoPoint | null;
  readonly gpsLatitudeRef: 'N' | 'S' | null;
  readonly gpsLongitudeRef: 'E' | 'W' | null;
  readonly gpsDateStamp: string | null;
  readonly gpsTimeStamp: string | null;
  /** Non-fatal problems encountered while reading metadata. */
  readonly warnings: readonly string[];
}

interface TiffEntry {
  readonly type: number;
  readonly count: number;
  readonly valueFieldOffset: number;
}

const TIFF_TYPE_SIZES: Readonly<Record<number, number>> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  7: 1, // UNDEFINED
  9: 4, // SLONG
  10: 8, // SRATIONAL
};

function emptyMetadata(warnings: readonly string[] = []): JpegExifMetadata {
  return {
    capturedAt: null,
    dateTimeOriginal: null,
    createDate: null,
    gps: null,
    gpsLatitudeRef: null,
    gpsLongitudeRef: null,
    gpsDateStamp: null,
    gpsTimeStamp: null,
    warnings,
  };
}

function inputBytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

class TiffReader {
  readonly #view: DataView;
  readonly #start: number;
  readonly #end: number;
  readonly #littleEndian: boolean;
  readonly #maxIfdEntries: number;

  constructor(
    bytes: Uint8Array,
    start: number,
    end: number,
    littleEndian: boolean,
    maxIfdEntries: number,
  ) {
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.#start = start;
    this.#end = end;
    this.#littleEndian = littleEndian;
    this.#maxIfdEntries = maxIfdEntries;
  }

  inBounds(relativeOffset: number, byteLength: number): boolean {
    if (
      !Number.isSafeInteger(relativeOffset) ||
      !Number.isSafeInteger(byteLength)
    )
      return false;
    if (relativeOffset < 0 || byteLength < 0) return false;
    const absoluteOffset = this.#start + relativeOffset;
    return (
      Number.isSafeInteger(absoluteOffset) &&
      absoluteOffset >= this.#start &&
      absoluteOffset <= this.#end &&
      byteLength <= this.#end - absoluteOffset
    );
  }

  u8(relativeOffset: number): number | null {
    return this.inBounds(relativeOffset, 1)
      ? this.#view.getUint8(this.#start + relativeOffset)
      : null;
  }

  u16(relativeOffset: number): number | null {
    return this.inBounds(relativeOffset, 2)
      ? this.#view.getUint16(this.#start + relativeOffset, this.#littleEndian)
      : null;
  }

  u32(relativeOffset: number): number | null {
    return this.inBounds(relativeOffset, 4)
      ? this.#view.getUint32(this.#start + relativeOffset, this.#littleEndian)
      : null;
  }

  i32(relativeOffset: number): number | null {
    return this.inBounds(relativeOffset, 4)
      ? this.#view.getInt32(this.#start + relativeOffset, this.#littleEndian)
      : null;
  }

  ifd(relativeOffset: number): ReadonlyMap<number, TiffEntry> | null {
    const count = this.u16(relativeOffset);
    if (count === null || count > this.#maxIfdEntries) return null;

    const entriesByteLength = count * 12;
    if (!this.inBounds(relativeOffset + 2, entriesByteLength + 4)) return null;

    const entries = new Map<number, TiffEntry>();
    for (let index = 0; index < count; index += 1) {
      const entryOffset = relativeOffset + 2 + index * 12;
      const tag = this.u16(entryOffset);
      const type = this.u16(entryOffset + 2);
      const valueCount = this.u32(entryOffset + 4);
      if (tag === null || type === null || valueCount === null) return null;
      if (!entries.has(tag)) {
        entries.set(tag, {
          type,
          count: valueCount,
          valueFieldOffset: entryOffset + 8,
        });
      }
    }
    return entries;
  }

  valueLocation(
    entry: TiffEntry,
  ): { readonly offset: number; readonly length: number } | null {
    const unitSize = TIFF_TYPE_SIZES[entry.type];
    if (!unitSize || entry.count > Number.MAX_SAFE_INTEGER / unitSize)
      return null;
    const length = entry.count * unitSize;
    const offset =
      length <= 4 ? entry.valueFieldOffset : this.u32(entry.valueFieldOffset);
    if (offset === null || !this.inBounds(offset, length)) return null;
    return { offset, length };
  }

  unsigned(entry: TiffEntry): number | null {
    if (entry.count < 1) return null;
    const location = this.valueLocation(entry);
    if (!location) return null;

    switch (entry.type) {
      case 1:
      case 7:
        return this.u8(location.offset);
      case 3:
        return this.u16(location.offset);
      case 4:
        return this.u32(location.offset);
      default:
        return null;
    }
  }

  ascii(entry: TiffEntry, maxLength = 256): string | null {
    if (entry.type !== 2 || entry.count < 1 || entry.count > maxLength)
      return null;
    const location = this.valueLocation(entry);
    if (!location) return null;

    let value = '';
    for (let index = 0; index < location.length; index += 1) {
      const byte = this.u8(location.offset + index);
      if (byte === null || byte === 0) break;
      if (byte > 0x7f) return null;
      value += String.fromCharCode(byte);
    }
    return value.trim();
  }

  rationals(entry: TiffEntry, maxCount = 8): readonly number[] | null {
    if (
      (entry.type !== 5 && entry.type !== 10) ||
      entry.count < 1 ||
      entry.count > maxCount
    ) {
      return null;
    }
    const location = this.valueLocation(entry);
    if (!location) return null;

    const result: number[] = [];
    for (let index = 0; index < entry.count; index += 1) {
      const componentOffset = location.offset + index * 8;
      const numerator =
        entry.type === 5
          ? this.u32(componentOffset)
          : this.i32(componentOffset);
      const denominator =
        entry.type === 5
          ? this.u32(componentOffset + 4)
          : this.i32(componentOffset + 4);
      if (numerator === null || denominator === null || denominator === 0)
        return null;
      const value = numerator / denominator;
      if (!Number.isFinite(value)) return null;
      result.push(value);
    }
    return result;
  }
}

function jpegSegmentBounds(
  bytes: Uint8Array,
  maxScanBytes: number,
): { readonly start: number; readonly end: number } | null {
  const scanEnd = Math.min(bytes.byteLength, maxScanBytes);
  let cursor = 2;

  while (cursor + 1 < scanEnd) {
    if (bytes[cursor] !== 0xff) return null;
    while (cursor < scanEnd && bytes[cursor] === 0xff) cursor += 1;
    if (cursor >= scanEnd) return null;

    const marker = bytes[cursor];
    cursor += 1;

    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (cursor + 2 > scanEnd) return null;

    const segmentLength = bytes[cursor] * 256 + bytes[cursor + 1];
    if (segmentLength < 2) return null;
    const segmentStart = cursor + 2;
    const segmentEnd = cursor + segmentLength;
    if (segmentEnd > scanEnd || segmentEnd > bytes.byteLength) return null;

    if (
      marker === APP1_MARKER &&
      EXIF_PREAMBLE.every((byte, index) => bytes[segmentStart + index] === byte)
    ) {
      return { start: segmentStart + EXIF_PREAMBLE.length, end: segmentEnd };
    }

    cursor = segmentEnd;
  }

  return null;
}

function coordinate(
  reader: TiffReader,
  entries: ReadonlyMap<number, TiffEntry>,
  valueTag: number,
  refTag: number,
  positiveRef: string,
  negativeRef: string,
  maximum: number,
): number | null {
  const valueEntry = entries.get(valueTag);
  const refEntry = entries.get(refTag);
  if (!valueEntry || !refEntry) return null;

  const values = reader.rationals(valueEntry, 3);
  const ref = reader.ascii(refEntry, 4)?.toUpperCase();
  if (
    !values ||
    values.length !== 3 ||
    (ref !== positiveRef && ref !== negativeRef)
  )
    return null;

  const [degrees, minutes, seconds] = values;
  if (
    degrees < 0 ||
    degrees > maximum ||
    minutes < 0 ||
    minutes > 60 ||
    seconds < 0 ||
    seconds > 60 ||
    (degrees === maximum && (minutes !== 0 || seconds !== 0))
  ) {
    return null;
  }

  const decimal = degrees + minutes / 60 + seconds / 3600;
  return ref === negativeRef ? -decimal : decimal;
}

function formatGpsTimeStamp(
  reader: TiffReader,
  entries: ReadonlyMap<number, TiffEntry>,
): string | null {
  const entry = entries.get(GPS_TIME_STAMP);
  if (!entry) return null;
  const values = reader.rationals(entry, 3);
  if (!values || values.length !== 3) return null;
  const [hours, minutes, seconds] = values;
  if (
    hours < 0 ||
    hours >= 24 ||
    minutes < 0 ||
    minutes >= 60 ||
    seconds < 0 ||
    seconds >= 60
  ) {
    return null;
  }
  const hh = Math.trunc(hours).toString().padStart(2, '0');
  const mm = Math.trunc(minutes).toString().padStart(2, '0');
  const ss = Math.trunc(seconds).toString().padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

interface GpsDetails {
  readonly gps: GeoPoint | null;
  readonly gpsLatitudeRef: 'N' | 'S' | null;
  readonly gpsLongitudeRef: 'E' | 'W' | null;
  readonly gpsDateStamp: string | null;
  readonly gpsTimeStamp: string | null;
}

function gpsDetails(
  reader: TiffReader,
  entries: ReadonlyMap<number, TiffEntry> | null,
): GpsDetails {
  if (!entries) {
    return {
      gps: null,
      gpsLatitudeRef: null,
      gpsLongitudeRef: null,
      gpsDateStamp: null,
      gpsTimeStamp: null,
    };
  }

  const latRefEntry = entries.get(GPS_LATITUDE_REF);
  const rawLatRef = latRefEntry ? reader.ascii(latRefEntry, 4)?.toUpperCase() : null;
  const gpsLatitudeRef = rawLatRef === 'N' || rawLatRef === 'S' ? rawLatRef : null;
  const lonRefEntry = entries.get(GPS_LONGITUDE_REF);
  const rawLonRef = lonRefEntry ? reader.ascii(lonRefEntry, 4)?.toUpperCase() : null;
  const gpsLongitudeRef = rawLonRef === 'E' || rawLonRef === 'W' ? rawLonRef : null;
  const dateStampEntry = entries.get(GPS_DATE_STAMP);
  const gpsDateStamp = dateStampEntry ? reader.ascii(dateStampEntry, 32) : null;
  const gpsTimeStamp = formatGpsTimeStamp(reader, entries);

  const latitude = coordinate(
    reader,
    entries,
    GPS_LATITUDE,
    GPS_LATITUDE_REF,
    'N',
    'S',
    90,
  );
  const longitude = coordinate(
    reader,
    entries,
    GPS_LONGITUDE,
    GPS_LONGITUDE_REF,
    'E',
    'W',
    180,
  );
  if (latitude === null || longitude === null) {
    return {
      gps: null,
      gpsLatitudeRef,
      gpsLongitudeRef,
      gpsDateStamp,
      gpsTimeStamp,
    };
  }

  const altitudeEntry = entries.get(GPS_ALTITUDE);
  const altitudeValues = altitudeEntry
    ? reader.rationals(altitudeEntry, 1)
    : null;
  const altitudeRefEntry = entries.get(GPS_ALTITUDE_REF);
  const altitudeRef = altitudeRefEntry ? reader.unsigned(altitudeRefEntry) : 0;
  const altitude = altitudeValues?.[0];

  return {
    gps:
      altitude === undefined
        ? { latitude, longitude }
        : {
            latitude,
            longitude,
            altitudeMeters: altitudeRef === 1 ? -altitude : altitude,
          },
    gpsLatitudeRef,
    gpsLongitudeRef,
    gpsDateStamp,
    gpsTimeStamp,
  };
}

function readTiffExif(
  bytes: Uint8Array,
  start: number,
  end: number,
  options: ExifReadOptions,
): JpegExifMetadata {
  const byteOrderA = bytes[start];
  const byteOrderB = bytes[start + 1];
  const littleEndian = byteOrderA === 0x49 && byteOrderB === 0x49;
  const bigEndian = byteOrderA === 0x4d && byteOrderB === 0x4d;
  if (!littleEndian && !bigEndian)
    return emptyMetadata(['EXIF TIFF byte order is invalid']);

  const requestedMaxEntries = options.maxIfdEntries ?? DEFAULT_MAX_IFD_ENTRIES;
  const maxIfdEntries = Number.isFinite(requestedMaxEntries)
    ? Math.max(1, Math.min(Math.trunc(requestedMaxEntries), 4096))
    : DEFAULT_MAX_IFD_ENTRIES;
  const reader = new TiffReader(bytes, start, end, littleEndian, maxIfdEntries);
  if (reader.u16(2) !== 42)
    return emptyMetadata(['EXIF TIFF header is invalid']);

  const ifd0Offset = reader.u32(4);
  const ifd0 = ifd0Offset === null ? null : reader.ifd(ifd0Offset);
  if (!ifd0) return emptyMetadata(['EXIF primary IFD is invalid']);

  const exifIfdPointer = ifd0.get(TAG_EXIF_IFD);
  const exifIfdOffset = exifIfdPointer ? reader.unsigned(exifIfdPointer) : null;
  const exifIfd = exifIfdOffset === null ? null : reader.ifd(exifIfdOffset);

  const originalEntry = exifIfd?.get(TAG_DATE_TIME_ORIGINAL);
  const digitizedEntry = exifIfd?.get(TAG_DATE_TIME_DIGITIZED);
  const fallbackEntry = ifd0.get(TAG_DATE_TIME);
  const selectedDateEntry = originalEntry ?? digitizedEntry ?? fallbackEntry;
  const dateValue = selectedDateEntry
    ? reader.ascii(selectedDateEntry, 64)
    : null;
  const originalValue = originalEntry ? reader.ascii(originalEntry, 64) : null;
  const createDate = digitizedEntry
    ? reader.ascii(digitizedEntry, 64)
    : fallbackEntry
      ? reader.ascii(fallbackEntry, 64)
      : null;
  const offsetEntry = exifIfd?.get(TAG_OFFSET_TIME_ORIGINAL);
  const offsetValue = offsetEntry ? reader.ascii(offsetEntry, 16) : null;
  const subsecondEntry = exifIfd?.get(TAG_SUBSEC_TIME_ORIGINAL);
  const subsecondValue = subsecondEntry
    ? reader.ascii(subsecondEntry, 16)
    : null;
  const dateWithSubseconds =
    dateValue && subsecondValue && /^\d{1,3}$/u.test(subsecondValue)
      ? `${dateValue}.${subsecondValue}`
      : dateValue;

  const gpsIfdPointer = ifd0.get(TAG_GPS_IFD);
  const gpsIfdOffset = gpsIfdPointer ? reader.unsigned(gpsIfdPointer) : null;
  const gpsIfd = gpsIfdOffset === null ? null : reader.ifd(gpsIfdOffset);
  const gps = gpsDetails(reader, gpsIfd);

  const capturedAt = dateWithSubseconds
    ? parseExifDateTime(dateWithSubseconds, {
        timeZone: options.timeZone,
        offset: originalEntry ? offsetValue : null,
      })
    : null;
  const warnings: string[] = [];
  if (dateValue && !capturedAt) warnings.push('EXIF capture date is invalid');

  return {
    capturedAt,
    dateTimeOriginal: originalValue,
    createDate,
    gps: gps.gps,
    gpsLatitudeRef: gps.gpsLatitudeRef,
    gpsLongitudeRef: gps.gpsLongitudeRef,
    gpsDateStamp: gps.gpsDateStamp,
    gpsTimeStamp: gps.gpsTimeStamp,
    warnings,
  };
}

/**
 * Read bounded JPEG APP1/EXIF metadata. This function never throws for malformed
 * input and never scans past maxScanBytes.
 */
export function readJpegExif(
  input: ArrayBuffer | ArrayBufferView,
  options: ExifReadOptions = {},
): JpegExifMetadata {
  try {
    const bytes = inputBytes(input);
    if (bytes.byteLength < 4 || bytes[0] * 256 + bytes[1] !== JPEG_SOI) {
      return emptyMetadata(['Input is not a JPEG file']);
    }

    const requestedLimit = options.maxScanBytes ?? DEFAULT_MAX_SCAN_BYTES;
    const maxScanBytes = Number.isFinite(requestedLimit)
      ? Math.max(4, Math.min(Math.trunc(requestedLimit), bytes.byteLength))
      : Math.min(DEFAULT_MAX_SCAN_BYTES, bytes.byteLength);
    const bounds = jpegSegmentBounds(bytes, maxScanBytes);
    if (!bounds) return emptyMetadata();

    return readTiffExif(bytes, bounds.start, bounds.end, options);
  } catch {
    return emptyMetadata(['EXIF metadata could not be decoded']);
  }
}

/**
 * Read bounded PNG eXIf chunk metadata without invoking external tools.
 */
export function readPngExif(
  input: ArrayBuffer | ArrayBufferView,
  options: ExifReadOptions = {},
): JpegExifMetadata {
  try {
    const bytes = inputBytes(input);
    if (
      bytes.byteLength < 8 ||
      !PNG_SIGNATURE.every((value, index) => bytes[index] === value)
    ) {
      return emptyMetadata(['Input is not a PNG file']);
    }

    const requestedLimit = options.maxScanBytes ?? DEFAULT_MAX_SCAN_BYTES;
    const scanEnd = Number.isFinite(requestedLimit)
      ? Math.max(8, Math.min(Math.trunc(requestedLimit), bytes.byteLength))
      : bytes.byteLength;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let cursor = 8;

    while (cursor + 12 <= scanEnd) {
      const length = view.getUint32(cursor, false);
      const chunkType = String.fromCharCode(
        bytes[cursor + 4],
        bytes[cursor + 5],
        bytes[cursor + 6],
        bytes[cursor + 7],
      );
      const dataStart = cursor + 8;
      const dataEnd = dataStart + length;
      const nextCursor = dataEnd + 4;
      if (length > 0x7fffffff || nextCursor > bytes.byteLength || nextCursor > scanEnd) break;

      if (chunkType === 'eXIf') {
        const hasPreamble =
          length >= EXIF_PREAMBLE.length &&
          EXIF_PREAMBLE.every((value, index) => bytes[dataStart + index] === value);
        const tiffStart = hasPreamble ? dataStart + EXIF_PREAMBLE.length : dataStart;
        if (tiffStart >= dataEnd) return emptyMetadata();
        return readTiffExif(bytes, tiffStart, dataEnd, options);
      }
      if (chunkType === 'IEND') break;
      cursor = nextCursor;
    }

    return emptyMetadata();
  } catch {
    return emptyMetadata(['PNG EXIF metadata could not be decoded']);
  }
}

export const extractJpegExif = readJpegExif;
