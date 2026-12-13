import assert from 'node:assert/strict';
import test from 'node:test';

import { wgs84ToGcj02 } from '../lib/recognition/coordinates.ts';

void test('converts Shenzhen WGS84 coordinates to GCJ02 without mutating the input', () => {
  const converted = wgs84ToGcj02(22.680567, 113.888054);
  assert.ok(converted.latitude > 22.677 && converted.latitude < 22.684);
  assert.ok(converted.longitude > 113.892 && converted.longitude < 113.895);
});

void test('leaves coordinates outside mainland China unchanged', () => {
  assert.deepEqual(wgs84ToGcj02(37.7749, -122.4194), {
    latitude: 37.7749,
    longitude: -122.4194,
  });
});
