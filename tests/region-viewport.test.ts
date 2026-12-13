import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampRegionPan,
  normalizedBoxFromPoints,
  REGION_MAX_ZOOM,
  viewportPointToNormalizedFrame,
  zoomRegionAt,
} from '../lib/recognition/region-viewport.ts';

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
