import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { resolveReviewedGps } from '../lib/review/gps.ts';
import { wgs84ToGcj02 } from '../lib/recognition/coordinates.ts';
import { writeEvidenceExif } from '../lib/export/jpeg-exif.ts';
import { verifyEvidenceExif } from '../lib/media/exiftool.ts';

void test('review preserves entered coordinates while converting GCJ02 to evidence WGS84',()=>{
  const raw=wgs84ToGcj02(22.5,113.9);
  const review={latitude:String(raw.latitude),longitude:String(raw.longitude),sourceCoordinateSystem:'GCJ-02' as const,source:'manual',confirmed:true};
  const before=structuredClone(review);
  const gps=resolveReviewedGps(review)!;
  assert.ok(Math.abs(gps.latitude-22.5)<1e-7); assert.ok(Math.abs(gps.longitude-113.9)<1e-7);
  assert.deepEqual(review,before);
  assert.equal(resolveReviewedGps({...review,latitude:''}),null);
  assert.equal(resolveReviewedGps({...review,latitude:'91'}),null);
});

void test('independent ExifTool verifies southern/western coordinates and rejects mismatched time',async()=>{
  const root=mkdtempSync(join(tmpdir(),'exiftool-evidence-'));
  try {
    const path=join(root,'frame.jpg');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=160x90','-frames:v','1',path]);
    const gps={latitude:-33.9,longitude:-70.6};
    writeFileSync(path,writeEvidenceExif(readFileSync(path),{capturedAt:new Date('2026-09-05T04:00:25Z'),gps}));
    const record=await verifyEvidenceExif(path,'2026:09:05 12:00:25',gps);
    assert.equal(record.GPSLatitudeRef,'S'); assert.equal(record.GPSLongitudeRef,'W');
    await assert.rejects(verifyEvidenceExif(path,'2026:09:05 12:00:26',gps),/不一致/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
