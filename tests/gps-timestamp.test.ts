import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeEvidenceExif } from '../lib/export/jpeg-exif.ts';
import { exiftoolJson } from '../lib/media/exiftool.ts';

void test('EXIF never invents GPS observation time from a human event timestamp', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gps-time-'));
  try {
    const path = join(root, 'frame.jpg');
    const input = {
      capturedAt: new Date('2026-09-05T04:00:00Z'),
      gps: { latitude: 22.5, longitude: 113.9 },
    };
    const jpeg = Buffer.from([255, 216, 255, 217]);
    const read = () =>
      exiftoolJson(path, [
        'DateTimeOriginal',
        'CreateDate',
        'GPSDateStamp',
        'GPSTimeStamp',
      ]);
    writeFileSync(path, writeEvidenceExif(jpeg, input));
    const eventOnly = await read();
    assert.equal(eventOnly.DateTimeOriginal, '2026:09:05 12:00:00');
    assert.equal(eventOnly.CreateDate, eventOnly.DateTimeOriginal);
    assert.equal(eventOnly.GPSDateStamp, undefined);
    assert.equal(eventOnly.GPSTimeStamp, undefined);
    writeFileSync(
      path,
      writeEvidenceExif(jpeg, { ...input, gpsUtcTime: new Date('2026-09-05T03:59:59Z') }),
    );
    const verified = await read();
    assert.equal(verified.GPSDateStamp, '2026:09:05');
    assert.equal(verified.GPSTimeStamp, '03:59:59');
    assert.throws(
      () => writeEvidenceExif(jpeg, { ...input, gpsUtcTime: new Date('invalid') }),
      /invalid/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
