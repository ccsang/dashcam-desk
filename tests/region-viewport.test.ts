import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampRegionPan,
  moveNormalizedBox,
  normalizedBoxFromPoints,
  normalizedBoxToViewportRect,
  panRegionByWheel,
  REGION_MAX_ZOOM,
  resizeNormalizedBox,
  viewportPointToNormalizedFrame,
  zoomRegionAt,
  zoomToNormalizedBox,
} from '../lib/recognition/region-viewport.ts';
import { reviewShortcut } from '../lib/review/shortcuts.ts';

void test('region coordinates at 1x zoom map directly to normalized source frame coordinates', () => {
  const size = { width: 800, height: 450 };
  const p1 = viewportPointToNormalizedFrame({ x: 200, y: 90 }, size, 1, { x: 0, y: 0 });
  const p2 = viewportPointToNormalizedFrame({ x: 600, y: 360 }, size, 1, { x: 0, y: 0 });
  const box = normalizedBoxFromPoints(p1, p2);
  assert.ok(Math.abs(box.x - 0.25) < 1e-6);
  assert.ok(Math.abs(box.y - 0.2) < 1e-6);
  assert.ok(Math.abs(box.width - 0.5) < 1e-6);
  assert.ok(Math.abs(box.height - 0.6) < 1e-6);
});

void test('zooming and panning map screen selection back to exact original normalized source coordinates', () => {
  const size = { width: 1000, height: 500 };
  // 选择原片上的目标框: x in [0.7, 0.8], y in [0.1, 0.2]
  // 先放大到 4x 并把镜头向右上方平移到最角落 (pan = -maxX, +maxY)
  const zoom = 4;
  const pan = clampRegionPan({ x: -1500, y: 750 }, size, zoom);
  assert.deepEqual(pan, { x: -1500, y: 750 });

  // 计算原片点 (u, v) 在屏幕上的位置: screen = W/2 + pan.x + (u - 0.5) * W * zoom
  const toScreen = (u: number, v: number) => ({
    x: size.width / 2 + pan.x + (u - 0.5) * size.width * zoom,
    y: size.height / 2 + pan.y + (v - 0.5) * size.height * zoom,
  });
  // 4x 下 pan = (-1500, +750) 对应右上角视野: u in [0.75, 1.0], v in [0, 0.25]
  const s1 = toScreen(0.8, 0.1);
  const s2 = toScreen(0.9, 0.2);
  // 确认这两个点都在当前可视 viewport [0, W] x [0, H] 内
  assert.ok(s1.x >= 0 && s2.x <= size.width);
  assert.ok(s1.y >= 0 && s2.y <= size.height);

  const mapped1 = viewportPointToNormalizedFrame(s1, size, zoom, pan);
  const mapped2 = viewportPointToNormalizedFrame(s2, size, zoom, pan);
  const box = normalizedBoxFromPoints(mapped1, mapped2);
  assert.ok(Math.abs(box.x - 0.8) < 1e-6);
  assert.ok(Math.abs(box.y - 0.1) < 1e-6);
  assert.ok(Math.abs(box.width - 0.1) < 1e-6);
  assert.ok(Math.abs(box.height - 0.1) < 1e-6);
});

void test('cursor-centered zoom preserves the underlying source pixel and clamps zoom bounds', () => {
  const size = { width: 800, height: 450 };
  const cursorFromCenter = { x: 180, y: -90 };
  const initialPoint = viewportPointToNormalizedFrame(
    { x: size.width / 2 + cursorFromCenter.x, y: size.height / 2 + cursorFromCenter.y },
    size,
    1,
    { x: 0, y: 0 },
  );
  const zoomed = zoomRegionAt(1, REGION_MAX_ZOOM + 10, { x: 0, y: 0 }, size, cursorFromCenter);
  assert.equal(zoomed.zoom, REGION_MAX_ZOOM);
  const afterPoint = viewportPointToNormalizedFrame(
    { x: size.width / 2 + cursorFromCenter.x, y: size.height / 2 + cursorFromCenter.y },
    size,
    zoomed.zoom,
    zoomed.pan,
  );
  assert.ok(Math.abs(afterPoint.x - initialPoint.x) < 1e-6);
  assert.ok(Math.abs(afterPoint.y - initialPoint.y) < 1e-6);
});

void test('normalizedBoxToViewportRect is exact inverse of viewportPointToNormalizedFrame', () => {
  const size = { width: 960, height: 540 };
  const zoom = 3.2;
  const pan = clampRegionPan({ x: -210, y: 145 }, size, zoom);
  const box = { x: 0.42, y: 0.31, width: 0.14, height: 0.08 };
  const rect = normalizedBoxToViewportRect(box, size, zoom, pan);
  const topLeft = viewportPointToNormalizedFrame({ x: rect.left, y: rect.top }, size, zoom, pan);
  const bottomRight = viewportPointToNormalizedFrame(
    { x: rect.left + rect.width, y: rect.top + rect.height },
    size,
    zoom,
    pan,
  );
  assert.ok(Math.abs(topLeft.x - box.x) < 1e-6);
  assert.ok(Math.abs(topLeft.y - box.y) < 1e-6);
  assert.ok(Math.abs(bottomRight.x - (box.x + box.width)) < 1e-6);
  assert.ok(Math.abs(bottomRight.y - (box.y + box.height)) < 1e-6);
});

void test('moveNormalizedBox clamps inside frame and resizeNormalizedBox supports flipping across opposite edge', () => {
  const box = { x: 0.4, y: 0.4, width: 0.2, height: 0.1 };
  const moved = moveNormalizedBox(box, { x: 0.8, y: -0.9 });
  assert.ok(Math.abs(moved.x - 0.8) < 1e-6);
  assert.equal(moved.y, 0);
  assert.ok(Math.abs(moved.width - 0.2) < 1e-6);
  assert.ok(Math.abs(moved.height - 0.1) < 1e-6);

  // Dragging west handle past east edge flips cleanly without negative width.
  const flipped = resizeNormalizedBox(box, 'w', { x: 0.75, y: 0.45 });
  assert.ok(Math.abs(flipped.x - 0.6) < 1e-6);
  assert.ok(Math.abs(flipped.width - 0.15) < 1e-6);
  assert.ok(Math.abs(flipped.y - 0.4) < 1e-6);
  assert.ok(Math.abs(flipped.height - 0.1) < 1e-6);
});

void test('zoomToNormalizedBox centers target region and panRegionByWheel clamps to viewport edges', () => {
  const size = { width: 800, height: 450 };
  const box = { x: 0.65, y: 0.55, width: 0.12, height: 0.08 };
  const focused = zoomToNormalizedBox(box, size, 2);
  assert.ok(focused.zoom > 2 && focused.zoom <= REGION_MAX_ZOOM);
  const rect = normalizedBoxToViewportRect(box, size, focused.zoom, focused.pan);
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  assert.ok(Math.abs(centerX - size.width / 2) < 4);
  assert.ok(Math.abs(centerY - size.height / 2) < 4);

  const clampedPan = panRegionByWheel({ x: 0, y: 0 }, 99999, -99999, 0, size, 2);
  assert.equal(clampedPan.x, -(size.width * (2 - 1)) / 2);
  assert.equal(clampedPan.y, (size.height * (2 - 1)) / 2);
});

void test('reviewShortcut maps unmodified r/R to region capture and blocks inside inputs or overlays', () => {
  assert.equal(reviewShortcut({ key: 'r' }), 'region');
  assert.equal(reviewShortcut({ key: 'R' }), 'region');
  assert.equal(reviewShortcut({ key: 'r', metaKey: true }), null);
  assert.equal(reviewShortcut({ key: 'r', editing: true }), null);
  assert.equal(reviewShortcut({ key: 'r', overlay: true }), null);
});
