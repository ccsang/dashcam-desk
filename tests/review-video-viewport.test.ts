import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clampReviewVideoPan,
  clampReviewVideoZoom,
  reviewImageLayout,
  wheelReviewVideoZoom,
  zoomReviewVideoAt,
} from '../lib/review/video-viewport.ts';

void test('clamps pan to the visible bounds of a zoomed frame', () => {
  assert.deepEqual(
    clampReviewVideoPan({ x: 999, y: -999 }, { width: 640, height: 360 }, 2),
    { x: 320, y: -180 },
  );
  assert.deepEqual(
    clampReviewVideoPan({ x: 100, y: -100 }, { width: 640, height: 360 }, 1),
    { x: 0, y: 0 },
  );
});

void test('wheel zoom has consistent pixel and line direction and ignores empty gestures', () => {
  assert.ok(wheelReviewVideoZoom(2, -80, 0, 360) > 2);
  assert.ok(wheelReviewVideoZoom(2, 80, 0, 360) < 2);
  assert.equal(wheelReviewVideoZoom(2, 0, 0, 360), 2);
  assert.equal(
    wheelReviewVideoZoom(2, -3, 1, 360),
    wheelReviewVideoZoom(2, -48, 0, 360),
  );
  assert.equal(wheelReviewVideoZoom(1, 500, 2, 360), 1);
  assert.equal(wheelReviewVideoZoom(4, -500, 2, 360), 4);
  const enlarged = wheelReviewVideoZoom(1, -200, 0, 360);
  assert.equal(wheelReviewVideoZoom(enlarged, 200, 0, 360), 1);
});

void test('fine trackpad wheel and pinch gestures respond without a jump or dead zone', () => {
  const gesture = (pinch: boolean) => {
    let zoom = 1;
    for (let index = 0; index < 10; index++)
      zoom = wheelReviewVideoZoom(zoom, -2, 0, 360, pinch);
    return zoom;
  };
  assert.ok(
    gesture(false) > 1.12,
    'small two-finger scroll deltas stay responsive',
  );
  assert.ok(gesture(true) > 1.6, 'pinch uses its own sensitivity');
  assert.ok(
    wheelReviewVideoZoom(2, -0.1, 0, 360, true) > 2,
    'fractional pinches are retained',
  );
  let zoom = gesture(true);
  for (let index = 0; index < 10; index++)
    zoom = wheelReviewVideoZoom(zoom, 2, 0, 360, true);
  assert.equal(zoom, 1, 'the reverse gesture returns to fit');
  assert.ok(
    wheelReviewVideoZoom(1, -2000, 0, 360, true) < 1.65,
    'large wheel ticks remain bounded',
  );
  assert.equal(wheelReviewVideoZoom(2, 0, 0, 360, true), 2);
});

void test('zoom preserves the source point under the cursor and fit resets pan', () => {
  const size = { width: 640, height: 360 };
  const pan = { x: 80, y: -25 };
  const cursor = { x: 160, y: 40 };
  const result = zoomReviewVideoAt(2, 3, pan, size, cursor);
  assert.equal((cursor.x - result.pan.x) / result.zoom, (cursor.x - pan.x) / 2);
  assert.equal((cursor.y - result.pan.y) / result.zoom, (cursor.y - pan.y) / 2);
  assert.deepEqual(zoomReviewVideoAt(3, 1, result.pan, size, cursor), {
    zoom: 1,
    pan: { x: 0, y: 0 },
  });
});

void test('still layout uses the same center and pan as the zoomed video', () => {
  assert.deepEqual(reviewImageLayout(3.75, { x: 18, y: -24 }), {
    width: '375%',
    height: '375%',
    left: 'calc(-137.5% + 18px)',
    top: 'calc(-137.5% + -24px)',
  });
  assert.deepEqual(reviewImageLayout(1, { x: 0, y: 0 }), {
    width: '100%',
    height: '100%',
    left: 'calc(0% + 0px)',
    top: 'calc(0% + 0px)',
  });
});

void test('normalizes invalid zoom and pan inputs without producing NaN', () => {
  assert.equal(clampReviewVideoZoom(Number.POSITIVE_INFINITY), 1);
  assert.equal(clampReviewVideoZoom(9), 4);
  assert.deepEqual(
    clampReviewVideoPan(
      { x: Number.NaN, y: Number.NEGATIVE_INFINITY },
      { width: Number.NaN, height: 360 },
      2,
    ),
    { x: 0, y: 0 },
  );
});
