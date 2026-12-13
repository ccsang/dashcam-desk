import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readJpegExif } from '../lib/media/exif.ts';

function makeExifJpeg(): Uint8Array {
  const ifd0Offset = 8;
  const exifIfdOffset = 38;
  const gpsIfdOffset = 80;
  const dataOffset = 158;
  const dateOffset = dataOffset;
  const zoneOffset = dateOffset + 20;
  const latitudeOffset = zoneOffset + 7;
  const longitudeOffset = latitudeOffset + 24;
  const altitudeOffset = longitudeOffset + 24;
  const tiff = new Uint8Array(altitudeOffset + 8);
  const view = new DataView(tiff.buffer);

  tiff[0] = 0x49;
  tiff[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifd0Offset, true);

  const writeEntry = (
    entryOffset: number,
    tag: number,
    type: number,
    count: number,
    value: number,
  ) => {
    view.setUint16(entryOffset, tag, true);
    view.setUint16(entryOffset + 2, type, true);
    view.setUint32(entryOffset + 4, count, true);
    view.setUint32(entryOffset + 8, value, true);
  };
  const writeInlineAscii = (
    entryOffset: number,
    tag: number,
    value: string,
  ) => {
    writeEntry(entryOffset, tag, 2, value.length + 1, 0);
    for (let index = 0; index < value.length; index += 1) {
      tiff[entryOffset + 8 + index] = value.charCodeAt(index);
    }
  };
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      tiff[offset + index] = value.charCodeAt(index);
    }
    tiff[offset + value.length] = 0;
  };
  const writeRationals = (
    offset: number,
    values: readonly (readonly [number, number])[],
  ) => {
    values.forEach(([numerator, denominator], index) => {
      view.setUint32(offset + index * 8, numerator, true);
      view.setUint32(offset + index * 8 + 4, denominator, true);
    });
  };

  view.setUint16(ifd0Offset, 2, true);
  writeEntry(ifd0Offset + 2, 0x8769, 4, 1, exifIfdOffset);
  writeEntry(ifd0Offset + 14, 0x8825, 4, 1, gpsIfdOffset);
  view.setUint32(ifd0Offset + 26, 0, true);

  view.setUint16(exifIfdOffset, 3, true);
  writeEntry(exifIfdOffset + 2, 0x9003, 2, 20, dateOffset);
  writeEntry(exifIfdOffset + 14, 0x9011, 2, 7, zoneOffset);
  writeInlineAscii(exifIfdOffset + 26, 0x9291, '125');
  view.setUint32(exifIfdOffset + 38, 0, true);

  view.setUint16(gpsIfdOffset, 6, true);
  writeInlineAscii(gpsIfdOffset + 2, 0x0001, 'N');
  writeEntry(gpsIfdOffset + 14, 0x0002, 5, 3, latitudeOffset);
  writeInlineAscii(gpsIfdOffset + 26, 0x0003, 'E');
  writeEntry(gpsIfdOffset + 38, 0x0004, 5, 3, longitudeOffset);
  writeEntry(gpsIfdOffset + 50, 0x0005, 1, 1, 0);
  writeEntry(gpsIfdOffset + 62, 0x0006, 5, 1, altitudeOffset);
  view.setUint32(gpsIfdOffset + 74, 0, true);

  writeAscii(dateOffset, '2026:09:04 12:34:56');
  writeAscii(zoneOffset, '+08:00');
  writeRationals(latitudeOffset, [
    [31, 1],
    [13, 1],
    [30, 1],
  ]);
  writeRationals(longitudeOffset, [
    [121, 1],
    [28, 1],
    [30, 1],
  ]);
  writeRationals(altitudeOffset, [[1234, 10]]);

  const preamble = Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0, 0]);
  const payloadLength = preamble.length + tiff.length;
  const jpeg = new Uint8Array(2 + 2 + 2 + payloadLength + 2);
  jpeg.set([0xff, 0xd8, 0xff, 0xe1], 0);
  const segmentLength = payloadLength + 2;
  jpeg[4] = segmentLength >> 8;
  jpeg[5] = segmentLength & 0xff;
  jpeg.set(preamble, 6);
  jpeg.set(tiff, 6 + preamble.length);
  jpeg.set([0xff, 0xd9], jpeg.length - 2);
  return jpeg;
}

void test('reads DateTimeOriginal, offset, subseconds, and WGS84 GPS', () => {
  const metadata = readJpegExif(makeExifJpeg());
  assert.equal(metadata.dateTimeOriginal, '2026:09:04 12:34:56');
  assert.equal(metadata.capturedAt?.toISOString(), '2026-09-04T04:34:56.125Z');
  assert.ok(metadata.gps);
  assert.ok(Math.abs(metadata.gps.latitude - 31.225) < 1e-9);
  assert.ok(Math.abs(metadata.gps.longitude - 121.475) < 1e-9);
  assert.equal(metadata.gps.altitudeMeters, 123.4);
  assert.deepEqual(metadata.warnings, []);
});

void test('malformed and truncated EXIF falls back without throwing', () => {
  const jpeg = makeExifJpeg();
  const truncated = jpeg.slice(0, 30);
  assert.deepEqual(readJpegExif(truncated).capturedAt, null);
  assert.deepEqual(readJpegExif(truncated).gps, null);

  const hostile = makeExifJpeg();
  const tiffStart = 12;
  new DataView(hostile.buffer).setUint16(tiffStart + 8, 0xffff, true);
  const result = readJpegExif(hostile, { maxIfdEntries: 32 });
  assert.equal(result.capturedAt, null);
  assert.equal(result.gps, null);
  assert.ok(result.warnings.length > 0);

  assert.equal(readJpegExif(Uint8Array.from([1, 2, 3])).capturedAt, null);
});

void test('scan limit is honored', () => {
  const result = readJpegExif(makeExifJpeg(), { maxScanBytes: 10 });
  assert.equal(result.capturedAt, null);
  assert.equal(result.gps, null);
});
