import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  measureIndicatorGeometry,
  shouldAnimateIndicator,
} from '../lib/ui/sliding-indicator.ts';

void test('measureIndicatorGeometry computes padding-box coordinates including borders and scroll offsets', () => {
  const geometry = measureIndicatorGeometry(
    { left: 140.126, top: 82.5, width: 88.333, height: 28.254 },
    {
      left: 100,
      top: 50,
      clientLeft: 1,
      clientTop: 2,
      scrollLeft: 24,
      scrollTop: 10,
    },
  );
  assert.deepEqual(geometry, {
    x: 63.13,
    y: 40.5,
    width: 88.33,
    height: 28.25,
  });
});

void test('measureIndicatorGeometry rejects zero-sized or non-finite boxes', () => {
  const container = {
    left: 0,
    top: 0,
    clientLeft: 0,
    clientTop: 0,
    scrollLeft: 0,
    scrollTop: 0,
  };
  assert.equal(
    measureIndicatorGeometry({ left: 10, top: 10, width: 0, height: 28 }, container),
    null,
  );
  assert.equal(
    measureIndicatorGeometry({ left: 10, top: 10, width: 40, height: 0 }, container),
    null,
  );
  assert.equal(
    measureIndicatorGeometry({ left: Number.NaN, top: 10, width: 40, height: 28 }, container),
    null,
  );
  assert.equal(
    measureIndicatorGeometry(
      { left: 10, top: 10, width: 40, height: 28 },
      { ...container, scrollLeft: Number.POSITIVE_INFINITY },
    ),
    null,
  );
});

void test('shouldAnimateIndicator enables animation only for meaningful selection changes when motion is allowed', () => {
  const prev = { x: 2, y: 2, width: 64, height: 26 };
  const moved = { x: 70, y: 2, width: 92, height: 26 };
  const jitter = { x: 2.3, y: 2.2, width: 64.1, height: 26 };

  assert.equal(shouldAnimateIndicator('initial', false, null, prev), false);
  assert.equal(shouldAnimateIndicator('initial', false, prev, moved), false);
  assert.equal(shouldAnimateIndicator('layout-sync', false, prev, moved), false);
  assert.equal(shouldAnimateIndicator('selection-change', true, prev, moved), false);
  assert.equal(shouldAnimateIndicator('selection-change', false, null, moved), false);
  assert.equal(shouldAnimateIndicator('selection-change', false, prev, null), false);
  assert.equal(shouldAnimateIndicator('selection-change', false, prev, jitter), false);
  assert.equal(shouldAnimateIndicator('selection-change', false, prev, moved), true);
  assert.equal(
    shouldAnimateIndicator('selection-change', false, prev, {
      ...prev,
      y: 96,
    }),
    true,
  );
});
