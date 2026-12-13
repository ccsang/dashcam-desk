import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeEvidenceExif } from '../lib/export/jpeg-exif.ts';
import { probeUpload } from '../lib/export/upload-video.ts';
import { readPngExif } from '../lib/media/exif.ts';
import { exiftoolJson, readEmbeddedGpsTrack, verifyEvidenceExif } from '../lib/media/exiftool.ts';
import { probeVideo } from '../lib/media/ffprobe.ts';
import { parseMp4EmbeddedGpsTrack, parseMp4Metadata } from '../lib/media/mp4-metadata.ts';

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length, 0);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, body]);
}

function pngWithExif(tiffPayload: Buffer): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(1, 0);
  ihdrData.writeUInt32BE(1, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;

  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'latin1');
    const crc = Buffer.alloc(4);
    return Buffer.concat([len, typeBuf, data, crc]);
  };

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdrData),
    chunk('eXIf', tiffPayload),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

void test('builtin MP4 metadata and probeUpload match H.264/AAC MP4 without invoking ffprobe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'builtin-mp4-meta-'));
  const previousPath = process.env.PATH;
  const previousExiftool = process.env.EXIFTOOL_PATH;
  try {
    const mp4 = join(root, 'sample.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-metadata',
      'creation_time=2026-09-05T04:00:00Z',
      mp4,
    ]);

    process.env.PATH = '';
    delete process.env.EXIFTOOL_PATH;

    const meta = await parseMp4Metadata(mp4);
    assert.ok(meta);
    assert.ok(meta.durationSeconds !== null && Math.abs(meta.durationSeconds - 2) < 0.1);
    assert.equal(meta.video?.codec, 'h264');
    assert.equal(meta.video?.width, 320);
    assert.equal(meta.video?.height, 180);
    assert.ok(Math.abs((meta.video?.frameRate ?? 0) - 30) < 0.5);
    assert.equal(meta.audio?.codec, 'aac');

    const probed = await probeVideo(mp4);
    assert.ok(probed.durationMs !== null && Math.abs(probed.durationMs - 2000) < 100);
    assert.deepEqual(probed.warnings, []);

    const upload = await probeUpload(mp4);
    assert.equal(upload.codec, 'h264');
    assert.equal(upload.width, 320);
    assert.equal(upload.height, 180);
    assert.equal(upload.hasAudio, true);
    assert.equal(upload.audioCodec, 'aac');
  } finally {
    process.env.PATH = previousPath;
    if (previousExiftool === undefined) delete process.env.EXIFTOOL_PATH;
    else process.env.EXIFTOOL_PATH = previousExiftool;
    rmSync(root, { recursive: true, force: true });
  }
});

void test('builtin EXIF readers verify JPEG southern/western GPS and PNG eXIf without external exiftool', async () => {
  const root = mkdtempSync(join(tmpdir(), 'builtin-exif-'));
  const previousPath = process.env.PATH;
  const previousExiftool = process.env.EXIFTOOL_PATH;
  try {
    const jpgPath = join(root, 'evidence.jpg');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:s=160x90',
      '-frames:v',
      '1',
      jpgPath,
    ]);
    const gps = { latitude: -22.5431, longitude: -70.6, altitudeMeters: 18.5 };
    const written = writeEvidenceExif(readFileSync(jpgPath), {
      capturedAt: new Date('2026-09-05T04:00:25Z'),
      gpsUtcTime: new Date('2026-09-05T04:00:24Z'),
      gps,
    });
    writeFileSync(jpgPath, written);

    const app1MarkerIndex = written.indexOf(Buffer.from('Exif\0\0', 'latin1'));
    assert.ok(app1MarkerIndex > 0);
    const segmentEnd =
      app1MarkerIndex - 2 + written.readUInt16BE(app1MarkerIndex - 2);
    const tiffSlice = written.subarray(app1MarkerIndex + 6, segmentEnd);
    const pngPath = join(root, 'evidence.png');
    writeFileSync(pngPath, pngWithExif(tiffSlice));

    process.env.PATH = '';
    delete process.env.EXIFTOOL_PATH;

    const checked = await verifyEvidenceExif(jpgPath, '2026:09:05 12:00:25', gps);
    assert.equal(checked.GPSLatitudeRef, 'S');
    assert.equal(checked.GPSLongitudeRef, 'W');
    assert.equal(checked.GPSDateStamp, '2026:09:05');
    assert.equal(checked.GPSTimeStamp, '04:00:24');

    const pngDirect = readPngExif(readFileSync(pngPath));
    assert.equal(pngDirect.dateTimeOriginal, '2026:09:05 12:00:25');
    assert.ok(pngDirect.gps && Math.abs(pngDirect.gps.longitude - -70.6) < 1e-6);

    const pngJson = await exiftoolJson(pngPath, [
      'DateTimeOriginal',
      'CreateDate',
      'GPSLatitude',
      'GPSLongitude',
    ]);
    assert.equal(pngJson.DateTimeOriginal, '2026:09:05 12:00:25');
    assert.ok(typeof pngJson.GPSLatitude === 'number' && Math.abs(pngJson.GPSLatitude - -22.5431) < 1e-5);
  } finally {
    process.env.PATH = previousPath;
    if (previousExiftool === undefined) delete process.env.EXIFTOOL_PATH;
    else process.env.EXIFTOOL_PATH = previousExiftool;
    rmSync(root, { recursive: true, force: true });
  }
});

void test('builtin MP4 embedded GPS parser extracts NMEA RMC sentences from free/gps atoms without exiftool', async () => {
  const root = mkdtempSync(join(tmpdir(), 'builtin-mp4-gps-'));
  const previousPath = process.env.PATH;
  const previousExiftool = process.env.EXIFTOOL_PATH;
  try {
    const mp4 = join(root, 'dashcam.mp4');
    const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isom', 'latin1'));
    const freeGps = box(
      'free',
      Buffer.from(
        'GPS $GPRMC,040001.00,A,2232.5860,N,11403.4740,E,18.0,90.0,050926,,,A*00\r\n' +
          '$GNRMC,040002.00,A,2232.6000,N,11403.5000,E,20.0,90.0,050926,,,A*00\r\n',
        'latin1',
      ),
    );
    const moov = box('moov', box('mvhd', Buffer.alloc(20)));
    writeFileSync(mp4, Buffer.concat([ftyp, freeGps, moov]));

    process.env.PATH = '';
    delete process.env.EXIFTOOL_PATH;

    const direct = await parseMp4EmbeddedGpsTrack(mp4);
    assert.equal(direct.length, 2);
    assert.ok(Math.abs(direct[0].gps.latitude - (22 + 32.586 / 60)) < 1e-6);
    assert.ok(Math.abs(direct[0].gps.longitude - (114 + 3.474 / 60)) < 1e-6);
    assert.equal(direct[0].capturedAt.toISOString(), '2026-09-05T04:00:01.000Z');

    const viaWrapper = await readEmbeddedGpsTrack(mp4);
    assert.equal(viaWrapper.length, 2);
    assert.equal(viaWrapper[1].capturedAt.toISOString(), '2026-09-05T04:00:02.000Z');
  } finally {
    process.env.PATH = previousPath;
    if (previousExiftool === undefined) delete process.env.EXIFTOOL_PATH;
    else process.env.EXIFTOOL_PATH = previousExiftool;
    rmSync(root, { recursive: true, force: true });
  }
});
