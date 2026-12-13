import assert from 'node:assert/strict';
import { test } from 'node:test';

import { writeEvidenceExif } from '../lib/export/jpeg-exif.ts';
import { readJpegExif } from '../lib/media/exif.ts';

const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

void test('writes standard evidence time and GPS that can be read back', () => {
  const capturedAt = new Date('2026-09-04T13:05:15.000Z');
  const written = writeEvidenceExif(tinyJpeg, {
    capturedAt,
    gps: { latitude: 22.5934731, longitude: 113.9258881, altitudeMeters: 38.37 },
  });
  const metadata = readJpegExif(written);
  assert.equal(metadata.dateTimeOriginal, '2026:09:04 21:05:15');
  assert.equal(metadata.capturedAt?.toISOString(), capturedAt.toISOString());
  assert.ok(metadata.gps);
  assert.ok(Math.abs(metadata.gps.latitude - 22.5934731) < 1e-6);
  assert.ok(Math.abs(metadata.gps.longitude - 113.9258881) < 1e-6);
  assert.ok(Math.abs((metadata.gps.altitudeMeters ?? 0) - 38.37) < 0.01);
});

void test('replaces an existing EXIF segment instead of duplicating it', () => {
  const once = writeEvidenceExif(tinyJpeg, { capturedAt: new Date('2026-01-01T00:00:00Z') });
  const twice = writeEvidenceExif(once, { capturedAt: new Date('2026-01-02T00:00:00Z') });
  assert.equal(Buffer.from(twice).toString('binary').split('Exif\0\0').length - 1, 1);
});
