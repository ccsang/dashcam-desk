import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_SHORTCUT_PREFERENCES,
  reviewShortcut,
  viewportZoomShortcut,
  type ShortcutPreferences,
} from '../lib/review/shortcuts.ts';
import {
  REVIEW_PAN_SHIFT_STEP_RATIO,
  REVIEW_PAN_STEP_RATIO,
  REVIEW_VIDEO_ZOOM_STEP,
  panReviewVideoBy,
  panReviewVideoDirection,
  resolvePanZoomKeyAction,
  reviewPanCapabilities,
  reviewPanStep,
} from '../lib/review/video-viewport.ts';

void test('pan capabilities are disabled at 100% zoom and selectively disable edges when zoomed', () => {
  const size = { width: 640, height: 360 };
  assert.deepEqual(reviewPanCapabilities({ x: 0, y: 0 }, size, 1), {
    up: false,
    down: false,
    left: false,
    right: false,
  });

  // At 2x zoom, maxX = 320, maxY = 180. Centered can pan in all four directions.
  assert.deepEqual(reviewPanCapabilities({ x: 0, y: 0 }, size, 2), {
    up: true,
    down: true,
    left: true,
    right: true,
  });

  // At left-top corner (pan.x = +320, pan.y = +180), left & up are disabled.
  assert.deepEqual(reviewPanCapabilities({ x: 320, y: 180 }, size, 2), {
    up: false,
    down: true,
    left: false,
    right: true,
  });

  // At right-bottom corner (pan.x = -320, pan.y = -180), right & down are disabled.
  assert.deepEqual(reviewPanCapabilities({ x: -320, y: -180 }, size, 2), {
    up: true,
    down: false,
    left: true,
    right: false,
  });

  // Zero-sized stage disables all directions safely.
  assert.deepEqual(reviewPanCapabilities({ x: 0, y: 0 }, { width: 0, height: 0 }, 2), {
    up: false,
    down: false,
    left: false,
    right: false,
  });
});

void test('step-based pan moves by 10% (25% with Shift) and clamps cleanly at edges', () => {
  const size = { width: 600, height: 400 };
  assert.deepEqual(reviewPanStep(size, false), {
    x: 600 * REVIEW_PAN_STEP_RATIO,
    y: 400 * REVIEW_PAN_STEP_RATIO,
  });
  assert.deepEqual(reviewPanStep(size, true), {
    x: 600 * REVIEW_PAN_SHIFT_STEP_RATIO,
    y: 400 * REVIEW_PAN_SHIFT_STEP_RATIO,
  });

  assert.deepEqual(
    panReviewVideoBy({ x: 0, y: 0 }, { x: 1000, y: -1000 }, size, 2),
    { x: 300, y: -200 },
  );

  // Panning left increases pan.x (shifts content right to reveal left side).
  const leftStep = panReviewVideoDirection({ x: 0, y: 0 }, 'left', size, 2, false);
  assert.deepEqual(leftStep, {
    pan: { x: 60, y: 0 },
    moved: true,
    atEdge: false,
  });

  // Large (Shift) pan right decreases pan.x by 25% of width (150px).
  const rightLarge = panReviewVideoDirection({ x: 0, y: 0 }, 'right', size, 2, true);
  assert.deepEqual(rightLarge, {
    pan: { x: -150, y: 0 },
    moved: true,
    atEdge: false,
  });

  // Second large pan right reaches right edge (-300).
  const toEdge = panReviewVideoDirection(rightLarge.pan, 'right', size, 2, true);
  assert.deepEqual(toEdge, {
    pan: { x: -300, y: 0 },
    moved: true,
    atEdge: true,
  });

  // Further pan right does not move and reports atEdge.
  const pastEdge = panReviewVideoDirection(toEdge.pan, 'right', size, 2, false);
  assert.deepEqual(pastEdge, {
    pan: { x: -300, y: 0 },
    moved: false,
    atEdge: true,
  });

  assert.deepEqual(
    panReviewVideoDirection({ x: 0, y: 0 }, 'up', size, 2, false),
    { pan: { x: 0, y: 40 }, moved: true, atEdge: false },
  );
  assert.deepEqual(
    panReviewVideoDirection({ x: 0, y: 0 }, 'down', size, 2, true),
    { pan: { x: 0, y: -100 }, moved: true, atEdge: false },
  );
});

void test('keyboard resolution supports default zoom/reset/pan and preserves Arrow frame-stepping at 100% zoom', () => {
  assert.deepEqual(resolvePanZoomKeyAction({ key: '+', shiftKey: true, zoom: 1 }), {
    type: 'zoom',
    delta: REVIEW_VIDEO_ZOOM_STEP,
  });
  assert.deepEqual(resolvePanZoomKeyAction({ key: '=', zoom: 1 }), {
    type: 'zoom',
    delta: REVIEW_VIDEO_ZOOM_STEP,
  });
  assert.deepEqual(resolvePanZoomKeyAction({ key: '-', zoom: 2 }), {
    type: 'zoom',
    delta: -REVIEW_VIDEO_ZOOM_STEP,
  });
  assert.deepEqual(resolvePanZoomKeyAction({ key: '0', zoom: 2 }), {
    type: 'reset',
  });

  // In default mode, browser zoom shortcuts with Ctrl/Meta/Alt are never intercepted.
  assert.equal(resolvePanZoomKeyAction({ key: '+', ctrlKey: true, zoom: 2 }), null);
  assert.equal(resolvePanZoomKeyAction({ key: '-', metaKey: true, zoom: 2 }), null);
  assert.equal(resolvePanZoomKeyAction({ key: '0', altKey: true, zoom: 2 }), null);

  // At 100% zoom, Arrow keys return null so global reviewShortcut keeps frame-stepping.
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
    assert.equal(resolvePanZoomKeyAction({ key, zoom: 1 }), null);
  }
  assert.equal(
    reviewShortcut({ key: 'ArrowLeft', defaultPrevented: false }),
    'previous-frame',
  );
  assert.equal(
    reviewShortcut({ key: 'ArrowRight', defaultPrevented: false }),
    'next-frame',
  );

  // When zoomed > 1, Arrow keys resolve to pan actions and defaultPrevented suppresses frame-stepping.
  assert.deepEqual(
    resolvePanZoomKeyAction({ key: 'ArrowLeft', zoom: 2, shiftKey: false }),
    { type: 'pan', direction: 'left', large: false },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({ key: 'ArrowRight', zoom: 2, shiftKey: true }),
    { type: 'pan', direction: 'right', large: true },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({ key: 'ArrowUp', zoom: 1.5, shiftKey: false }),
    { type: 'pan', direction: 'up', large: false },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({ key: 'ArrowDown', zoom: 1.5, shiftKey: true }),
    { type: 'pan', direction: 'down', large: true },
  );
  assert.equal(
    reviewShortcut({ key: 'ArrowLeft', defaultPrevented: true }),
    null,
  );
  assert.equal(
    reviewShortcut({ key: 'ArrowRight', defaultPrevented: true }),
    null,
  );
});

void test('resolvePanZoomKeyAction obeys shared ShortcutPreferences for disable, modifier presets, and custom remaps', () => {
  const disabled: ShortcutPreferences = {
    ...DEFAULT_SHORTCUT_PREFERENCES,
    mode: 'disabled',
  };
  for (const key of ['+', '=', '-', '0']) {
    assert.equal(
      resolvePanZoomKeyAction({ key, zoom: 2, shortcutPreferences: disabled }),
      null,
      `disabled mode must suppress single-character ${key}`,
    );
    assert.equal(
      viewportZoomShortcut({ key }, disabled),
      null,
      `viewportZoomShortcut must return null in disabled mode for ${key}`,
    );
  }
  // Non-character Arrow keys still pan when zoomed in disabled mode.
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: 'ArrowLeft',
      zoom: 2,
      shortcutPreferences: disabled,
    }),
    { type: 'pan', direction: 'left', large: false },
  );
  assert.equal(
    resolvePanZoomKeyAction({
      key: 'ArrowLeft',
      zoom: 1,
      shortcutPreferences: disabled,
    }),
    null,
  );

  const altShift: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'alt+shift',
    customBindings: {},
  };
  assert.equal(
    resolvePanZoomKeyAction({ key: '+', shiftKey: true, zoom: 1, shortcutPreferences: altShift }),
    null,
  );
  assert.equal(
    resolvePanZoomKeyAction({ key: '-', zoom: 2, shortcutPreferences: altShift }),
    null,
  );
  assert.equal(
    resolvePanZoomKeyAction({ key: '0', zoom: 2, shortcutPreferences: altShift }),
    null,
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: '±',
      code: 'Equal',
      altKey: true,
      shiftKey: true,
      zoom: 1,
      shortcutPreferences: altShift,
    }),
    { type: 'zoom', delta: REVIEW_VIDEO_ZOOM_STEP },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: '–',
      code: 'Minus',
      altKey: true,
      shiftKey: true,
      zoom: 2,
      shortcutPreferences: altShift,
    }),
    { type: 'zoom', delta: -REVIEW_VIDEO_ZOOM_STEP },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: '‚',
      code: 'Digit0',
      altKey: true,
      shiftKey: true,
      zoom: 2,
      shortcutPreferences: altShift,
    }),
    { type: 'reset' },
  );

  const ctrlMode: ShortcutPreferences = {
    mode: 'modifier',
    modifierPreset: 'ctrl',
    customBindings: {
      'zoom-reset': { key: 'r', code: 'KeyR', ctrl: true, shift: true },
    },
  };
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: '+',
      code: 'Equal',
      ctrlKey: true,
      shiftKey: true,
      zoom: 1,
      shortcutPreferences: ctrlMode,
    }),
    { type: 'zoom', delta: REVIEW_VIDEO_ZOOM_STEP },
  );
  assert.deepEqual(
    resolvePanZoomKeyAction({
      key: 'R',
      code: 'KeyR',
      ctrlKey: true,
      shiftKey: true,
      zoom: 2,
      shortcutPreferences: ctrlMode,
    }),
    { type: 'reset' },
  );
  assert.equal(
    resolvePanZoomKeyAction({
      key: '0',
      code: 'Digit0',
      ctrlKey: true,
      zoom: 2,
      shortcutPreferences: ctrlMode,
    }),
    null,
  );
});
