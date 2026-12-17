import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractWatermarkGpsFromObservations,
  parseWatermarkGps,
} from '../lib/media/watermark-gps.ts';
import {
  canResampleEvidenceGps,
  evidenceGpsCandidates,
  reviewEvidenceGps,
  type GpsReview,
} from '../lib/review/gps.ts';

void test('parseWatermarkGps parses standard and OCR-quirked dashcam watermark coordinates', () => {
  // Full-width colon from Chinese OCR on dashcam watermark
  assert.deepEqual(parseWatermarkGps('N:30.1234 E：120.5678 29KM/H'), {
    latitude: 30.1234,
    longitude: 120.5678,
  });
  // No colon / compact prefix
  assert.deepEqual(parseWatermarkGps('N30.543099 E120.057868 45km/h'), {
    latitude: 30.543099,
    longitude: 120.057868,
  });
  // Suffix hemisphere with degree sign and comma
  assert.deepEqual(parseWatermarkGps('31.2304°N, 121.4737°E'), {
    latitude: 31.2304,
    longitude: 121.4737,
  });
  // Southern & Western hemisphere signs
  assert.deepEqual(parseWatermarkGps('S:33.8688 W:151.2093'), {
    latitude: -33.8688,
    longitude: -151.2093,
  });
  // Reversed E/N order
  assert.deepEqual(parseWatermarkGps('E:120.5678 N:30.1234'), {
    latitude: 30.1234,
    longitude: 120.5678,
  });
  // Reject invalid / zero / low-precision / non-coordinate text
  assert.equal(parseWatermarkGps('N:0.0000 E:0.0000'), null);
  assert.equal(parseWatermarkGps('N:95.1234 E:120.5678'), null);
  assert.equal(parseWatermarkGps('N:30.1 E:120.5'), null);
  assert.equal(parseWatermarkGps('2026/01/01 12:00:00 DASHCAM 29KM/H'), null);
});

void test('extractWatermarkGpsFromObservations only reads top/bottom watermark bands and handles split boxes', () => {
  // Ignore coordinates appearing in the middle of the frame (e.g. highway signs/ads)
  assert.equal(
    extractWatermarkGpsFromObservations([
      { text: 'N:30.1234 E:120.5678', confidence: 0.99, box: { x: 0.4, y: 0.45, width: 0.2, height: 0.05 } },
    ]),
    null,
  );

  // Combine neighboring boxes on the same bottom watermark band
  assert.deepEqual(
    extractWatermarkGpsFromObservations([
      { text: '2026/01/01 12:00:00', confidence: 0.95, box: { x: 0.01, y: 0.015, width: 0.2, height: 0.03 } },
      { text: 'N:30.1234', confidence: 0.92, box: { x: 0.72, y: 0.013, width: 0.1, height: 0.03 } },
      { text: 'E：120.5678', confidence: 0.91, box: { x: 0.83, y: 0.013, width: 0.11, height: 0.03 } },
    ]),
    { latitude: 30.1234, longitude: 120.5678 },
  );

  // Top watermark strip works too
  assert.deepEqual(
    extractWatermarkGpsFromObservations([
      { text: '30.1234N 120.5678E', confidence: 0.9, box: { x: 0.7, y: 0.94, width: 0.25, height: 0.03 } },
    ]),
    { latitude: 30.1234, longitude: 120.5678 },
  );
});

void test('reviewEvidenceGps uses watermark GPS only when embedded and daily tracks are absent', () => {
  const empty: GpsReview = {
    latitude: '',
    longitude: '',
    sourceCoordinateSystem: 'WGS-84',
    source: 'manual',
    confirmed: false,
  };
  const wm = { latitude: 30.1234, longitude: 120.5678 };
  const daily = { latitude: 30.5, longitude: 120.0 };
  const embedded = { latitude: 30.6, longitude: 120.1 };

  const fromWm = reviewEvidenceGps(empty, { daily: null, embedded: null, watermark: wm });
  assert.equal(fromWm.source, 'watermark');
  assert.equal(fromWm.latitude, '30.1234');
  assert.equal(fromWm.longitude, '120.5678');
  assert.equal(canResampleEvidenceGps(fromWm), true);

  // Daily track overrides watermark fallback
  const fromDaily = reviewEvidenceGps(fromWm, { daily, embedded: null, watermark: wm });
  assert.equal(fromDaily.source, 'gps-dat');
  assert.equal(fromDaily.latitude, '30.5');

  // Embedded track takes over when daily is absent
  const fromEmbedded = reviewEvidenceGps(fromWm, { daily: null, embedded, watermark: wm });
  assert.equal(fromEmbedded.source, 'video-track');
  assert.equal(fromEmbedded.latitude, '30.6');

  // Candidates list exposes watermark option
  const cands = evidenceGpsCandidates({ daily: null, embedded: null, watermark: wm });
  assert.equal(cands.length, 1);
  assert.equal(cands[0].source, '画面水印坐标');
});
