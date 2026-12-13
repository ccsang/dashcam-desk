import assert from 'node:assert/strict';
import { test } from 'node:test';

import { gpsAtTime, parseGpsDat } from '../lib/media/gps-dat.ts';

const sample = [
  '#',
  '20260904210509,22.592196,N,113.925682,E,45.190,40.500',
  '20260904210529,22.596453,N,113.926369,E,44.750,34.700',
  '',
].join('\r\n');

void test('parses the recorder GPS daily file as Asia/Shanghai coordinates', () => {
  const points = parseGpsDat(sample);
  assert.equal(points.length, 2);
  assert.equal(points[0].capturedAt.toISOString(), '2026-09-04T13:05:09.000Z');
  assert.deepEqual(points[0].gps, {
    latitude: 22.592196,
    longitude: 113.925682,
    altitudeMeters: 40.5,
  });
  assert.equal(points[0].rawMotionValue, 45.19);
});

void test('interpolates GPS across a short missing sample window', () => {
  const points = parseGpsDat(sample);
  const gps = gpsAtTime(points, new Date('2026-09-04T13:05:15.000Z'));
  assert.ok(gps);
  assert.ok(Math.abs(gps.latitude - 22.5934731) < 1e-7);
  assert.ok(Math.abs(gps.longitude - 113.9258881) < 1e-7);
});

void test('does not bridge long GPS outages', () => {
  const points = parseGpsDat(sample);
  const gps = gpsAtTime(points, new Date('2026-09-04T13:10:00.000Z'));
  assert.equal(gps, null);
});
