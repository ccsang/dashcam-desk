import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recorderGpsAtTime, sampleEvidenceGps } from '../lib/media/event-gps.ts';
import { activeEvidenceGpsFrame, evidenceGpsTime, initialGpsReview, resolveReviewedGps, reviewEvidenceGps } from '../lib/review/gps.ts';
import { parseGpsDat } from '../lib/media/gps-dat.ts';

void test('nested photo-folder imports find daily GPS even when the nearer file is empty', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-gps-'));
  try {
    const selected = join(root, 'Photo', '20261026');
    mkdirSync(join(selected, 'GPS'), { recursive: true });
    mkdirSync(join(root, 'GPS'));
    writeFileSync(join(selected, 'GPS', '20261026.dat'), 'no valid samples');
    writeFileSync(join(root, 'GPS', '20261026.dat'), '20261026120000,22.6,N,113.9,E,0,12\n');
    const gps = await recorderGpsAtTime(join(selected, 'event.jpg'), selected, new Date('2026-10-26T04:00:00Z'));
    assert.deepEqual(gps, { latitude: 22.6, longitude: 113.9, altitudeMeters: 12 });
    assert.equal(await recorderGpsAtTime(join(selected, 'event.jpg'), selected, new Date('2026-10-26T04:05:27Z')), null,
      'lost GPS must not use a sample from five minutes ago');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

void test('calibrated midnight lookup uses the event date and bracketing samples across daily files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'event-gps-midnight-'));
  try {
    mkdirSync(join(root, 'GPS'));
    writeFileSync(join(root, 'GPS', '20261025.dat'), '20261025235955,22.6,N,113.9,E,0,\n');
    writeFileSync(join(root, 'GPS', '20261026.dat'), '20261026000005,22.601,N,113.901,E,0,\n');
    const gps = await recorderGpsAtTime(join(root, 'Photo', '20261025_235958.jpg'), root, new Date('2026-10-25T16:00:00Z'));
    assert.ok(gps);
    assert.ok(Math.abs(gps.latitude - 22.6005) < 1e-8);
    assert.ok(Math.abs(gps.longitude - 113.9005) < 1e-8);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

void test('empty saved GPS restores from the same event while valid manual corrections keep priority', () => {
  const blank = { latitude: '', longitude: '', sourceCoordinateSystem: 'WGS-84' as const, source: 'manual', confirmed: false };
  const recovered = initialGpsReview(blank, { latitude: 22.6, longitude: 113.9 }, 'gps-dat');
  assert.deepEqual(resolveReviewedGps(recovered), { latitude: 22.6, longitude: 113.9 });
  assert.equal(recovered.confirmed, false, 'recovery does not manufacture final confirmation');
  assert.equal(blank.latitude, '', 'restoration must not mutate the saved draft');
  const manual = { ...blank, latitude: '22.7', longitude: '114.1', confirmed: true };
  assert.equal(initialGpsReview(manual, { latitude: 22.6, longitude: 113.9 }), manual);
  assert.equal(resolveReviewedGps(initialGpsReview(blank)), null);
  assert.equal(resolveReviewedGps(initialGpsReview(blank, { latitude: NaN, longitude: 0 })), null);
});

void test('active critical frame samples the changed point on its segmented video clock', async () => {
  const video = { id: 'active', fingerprint: 'current', startTime: '2026-10-26T12:12:00Z', durationSeconds: 60,
    clockSegments: [{ offsetSeconds: 0, startTime: '2026-10-26T12:12:00Z' },
      { offsetSeconds: 10, startTime: '2026-10-26T12:13:20Z' }] };
  const during = { role: 'during' as const, videoId: video.id, sourceFingerprint: video.fingerprint,
    offsetSeconds: 10.25, manualConfirmed: false, plateReadable: false };
  const root = mkdtempSync(join(tmpdir(), 'event-gps-frame-'));
  try {
    mkdirSync(join(root, 'GPS'));
    writeFileSync(join(root, 'GPS', '20261026.dat'),
      '20261026201320,22.60,N,113.90,E,0,\n20261026201321,22.61,N,113.91,E,0,\n20261026201323,22.63,N,113.93,E,0,\n');
    const embedded = parseGpsDat('20261026201320,22.61,N,113.91,E,0,\n20261026201321,22.62,N,113.92,E,0,\n');
    const captured = initialGpsReview(undefined, { latitude: 22.63, longitude: 113.93 }, 'gps-dat');
    assert.equal(activeEvidenceGpsFrame([during], [video], false), null, 'untouched draft does not request GPS');
    assert.equal(activeEvidenceGpsFrame([{ ...during, manualConfirmed: true }], [video], false)?.eventTime,
      '2026-10-26T12:13:20.250Z');
    assert.equal(activeEvidenceGpsFrame([{ ...during, offsetSeconds: NaN }], [video], true), null);
    assert.equal(activeEvidenceGpsFrame([{ ...during, offsetSeconds: video.durationSeconds }], [video], true), null);
    assert.equal(activeEvidenceGpsFrame([{ ...during, sourceFingerprint: 'stale' }], [video], true), null);
    const frame = activeEvidenceGpsFrame([during], [video], true);
    assert.equal(frame?.eventTime, '2026-10-26T12:13:20.250Z');
    const sample = (offset: number) => sampleEvidenceGps(join(root, 'photo.jpg'), root, join(root, 'active.mp4'),
      new Date(evidenceGpsTime(video, offset)!), { readTrack: async () => embedded });
    const captureSamples = await sample(13);
    assert.deepEqual(captureSamples.daily, resolveReviewedGps(captured));
    const samples = await sample(frame!.offsetSeconds);
    const corrected = resolveReviewedGps(reviewEvidenceGps(captured, samples));
    assert.ok(corrected && Math.abs(corrected.latitude - 22.6025) < 1e-8);
    assert.ok(Math.abs(corrected.longitude - 113.9025) < 1e-8);
    const track = reviewEvidenceGps({ ...captured, source: 'video-track' }, samples);
    assert.ok(Math.abs(Number(track.latitude) - 22.6125) < 1e-8);
    assert.equal(reviewEvidenceGps({ ...captured, source: 'video-track' }, { ...samples, embedded: null }).source, 'gps-dat');
    assert.equal(resolveReviewedGps(reviewEvidenceGps(captured, await sample(30))), null);
    assert.equal(resolveReviewedGps(reviewEvidenceGps(captured, null)), null, 'pending results hide the capture point');
    for (const gps of [{ ...captured, manualSelection: true }, { ...captured, confirmed: true },
      { ...captured, source: 'GPS 日轨迹插值' }]) {
      assert.equal(reviewEvidenceGps(gps, samples), gps);
      assert.equal(reviewEvidenceGps(gps, null), gps);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
