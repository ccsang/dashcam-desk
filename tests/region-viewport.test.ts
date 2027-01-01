import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampRegionPan,
  createDefaultNormalizedBox,
  getVisibleResizeHandles,
  isRegionInteractiveTarget,
  isRegionTypingTarget,
  moveNormalizedBox,
  normalizedBoxFromPoints,
  normalizedBoxToViewportRect,
  nudgeResizeNormalizedBox,
  panRegionByWheel,
  REGION_INTERACTIVE_TARGET_SELECTOR,
  REGION_MAX_ZOOM,
  REGION_MIN_BOX_NORM,
  REGION_TYPING_TARGET_SELECTOR,
  resizeNormalizedBox,
  shouldInterceptRegionSpaceKey,
  stepNormalizedBoxSize,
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

void test('createDefaultNormalizedBox centers a valid crop inside 1x and zoomed viewports', () => {
  const size = { width: 1000, height: 500 };

  const at1x = createDefaultNormalizedBox(size, 1, { x: 0, y: 0 });
  assert.ok(Math.abs(at1x.x + at1x.width / 2 - 0.5) < 1e-6);
  assert.ok(Math.abs(at1x.y + at1x.height / 2 - 0.5) < 1e-6);
  assert.ok(at1x.width >= REGION_MIN_BOX_NORM);
  assert.ok(at1x.height >= REGION_MIN_BOX_NORM);

  // At 4x zoom panned to top-right quadrant: visible source u in [0.75, 1.0], v in [0, 0.25]
  const pan = clampRegionPan({ x: -1500, y: 750 }, size, 4);
  const at4x = createDefaultNormalizedBox(size, 4, pan);
  assert.ok(Math.abs(at4x.x + at4x.width / 2 - 0.875) < 1e-6);
  assert.ok(Math.abs(at4x.y + at4x.height / 2 - 0.125) < 1e-6);
  assert.ok(at4x.x >= 0.75 && at4x.x + at4x.width <= 1);
  assert.ok(at4x.y >= 0 && at4x.y + at4x.height <= 0.25);
  assert.ok(at4x.width >= REGION_MIN_BOX_NORM && at4x.height >= REGION_MIN_BOX_NORM);
});

void test('nudgeResizeNormalizedBox clamps frame boundaries and enforces REGION_MIN_BOX_NORM', () => {
  const box = { x: 0.4, y: 0.4, width: 0.2, height: 0.1 };

  // Expand NW corner past (0, 0) clamps cleanly at frame edges while keeping SE fixed.
  const expandedNw = nudgeResizeNormalizedBox(box, 'nw', { x: -0.9, y: -0.9 });
  assert.equal(expandedNw.x, 0);
  assert.equal(expandedNw.y, 0);
  assert.ok(Math.abs(expandedNw.width - 0.6) < 1e-6);
  assert.ok(Math.abs(expandedNw.height - 0.5) < 1e-6);

  // Expand SE corner past (1, 1) clamps cleanly at frame edges while keeping NW fixed.
  const expandedSe = nudgeResizeNormalizedBox(box, 'se', { x: 0.9, y: 0.9 });
  assert.ok(Math.abs(expandedSe.x - 0.4) < 1e-6);
  assert.ok(Math.abs(expandedSe.y - 0.4) < 1e-6);
  assert.ok(Math.abs(expandedSe.width - 0.6) < 1e-6);
  assert.ok(Math.abs(expandedSe.height - 0.6) < 1e-6);

  // Shrinking west edge past east edge stops at REGION_MIN_BOX_NORM instead of flipping.
  const shrunkW = nudgeResizeNormalizedBox(box, 'w', { x: 0.5, y: 0 });
  assert.ok(Math.abs(shrunkW.width - REGION_MIN_BOX_NORM) < 1e-6);
  assert.ok(Math.abs(shrunkW.x - (0.6 - REGION_MIN_BOX_NORM)) < 1e-6);
  assert.ok(Math.abs(shrunkW.height - 0.1) < 1e-6);

  // Shrinking south edge past north edge stops at REGION_MIN_BOX_NORM.
  const shrunkS = nudgeResizeNormalizedBox(box, 's', { x: 0, y: -0.5 });
  assert.ok(Math.abs(shrunkS.height - REGION_MIN_BOX_NORM) < 1e-6);
  assert.ok(Math.abs(shrunkS.y - 0.4) < 1e-6);
  assert.ok(Math.abs(shrunkS.width - 0.2) < 1e-6);
});

void test('stepNormalizedBoxSize adjusts dimensions around center with clamping and min-size guard', () => {
  const box = { x: 0.45, y: 0.45, width: 0.1, height: 0.1 };
  const grown = stepNormalizedBoxSize(box, { width: 0.04, height: -0.2 });
  assert.ok(Math.abs(grown.width - 0.14) < 1e-6);
  assert.ok(Math.abs(grown.x + grown.width / 2 - 0.5) < 1e-6);
  assert.ok(Math.abs(grown.height - REGION_MIN_BOX_NORM) < 1e-6);
  assert.ok(Math.abs(grown.y + grown.height / 2 - 0.5) < 1e-6);

  const edgeBox = { x: 0.92, y: 0.92, width: 0.08, height: 0.08 };
  const clamped = stepNormalizedBoxSize(edgeBox, { width: 0.2, height: 0.2 });
  assert.ok(clamped.x >= 0 && clamped.x + clamped.width <= 1 + 1e-6);
  assert.ok(clamped.y >= 0 && clamped.y + clamped.height <= 1 + 1e-6);
});

void test('Space interactive-target guards skip buttons, links, summaries, sliders, and inputs', () => {
  const makeTarget = (matchedSelector: string | null) => ({
    closest: (selector: string) =>
      matchedSelector && selector.split(',').includes(matchedSelector) ? {} : null,
  });

  for (const interactive of ['button', 'a[href]', 'summary', '[role="button"]', '[role="slider"]']) {
    assert.ok(REGION_INTERACTIVE_TARGET_SELECTOR.includes(interactive));
    const target = makeTarget(interactive);
    assert.equal(isRegionInteractiveTarget(target), true);
    assert.equal(shouldInterceptRegionSpaceKey({ target, phase: 'keydown' }), false);
    assert.equal(shouldInterceptRegionSpaceKey({ target, phase: 'keyup', spacePanActive: false }), false);
    // If focus shifted onto a button while Space-panning, keyup must still intercept to prevent stray click.
    assert.equal(shouldInterceptRegionSpaceKey({ target, phase: 'keyup', spacePanActive: true }), true);
  }

  for (const typing of ['input', 'textarea', 'select']) {
    assert.ok(REGION_TYPING_TARGET_SELECTOR.includes(typing));
    const target = makeTarget(typing);
    assert.equal(isRegionTypingTarget(target), true);
    assert.equal(shouldInterceptRegionSpaceKey({ target, phase: 'keydown' }), false);
  }

  const stageTarget = makeTarget(null);
  assert.equal(isRegionInteractiveTarget(stageTarget), false);
  assert.equal(isRegionTypingTarget(stageTarget), false);
  assert.equal(shouldInterceptRegionSpaceKey({ target: stageTarget, phase: 'keydown' }), true);
  assert.equal(shouldInterceptRegionSpaceKey({ target: stageTarget, phase: 'keydown', isComposing: true }), false);
  assert.equal(shouldInterceptRegionSpaceKey({ target: stageTarget, phase: 'keyup', spacePanActive: false }), true);
});

void test('getVisibleResizeHandles prunes overlapping edge handles on small rendered crop boxes', () => {
  assert.deepEqual(getVisibleResizeHandles({ width: 120, height: 60 }), [
    'nw',
    'n',
    'ne',
    'e',
    'se',
    's',
    'sw',
    'w',
  ]);
  assert.deepEqual(getVisibleResizeHandles({ width: 80, height: 18 }), [
    'nw',
    'n',
    'ne',
    'se',
    's',
    'sw',
  ]);
  assert.deepEqual(getVisibleResizeHandles({ width: 20, height: 60 }), [
    'nw',
    'ne',
    'e',
    'se',
    'sw',
    'w',
  ]);
  assert.deepEqual(getVisibleResizeHandles({ width: 25, height: 12 }), ['nw', 'ne', 'se', 'sw']);
});
