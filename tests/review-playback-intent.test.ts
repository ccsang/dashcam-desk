import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createPlaybackIntent,
  markPreviewEntered,
  markUserPaused,
  shouldApplyInitialSeek,
  shouldTriggerAutoPlay,
} from '../lib/review/playback-intent.ts';

void test('new case visit applies initial seek once and triggers autoplay in review mode', () => {
  const intent = createPlaybackIntent(2, 'vid-2', 'fp-2', true);
  assert.equal(shouldApplyInitialSeek(intent, 2, 'vid-2', 'fp-2', false), true);
  assert.equal(shouldTriggerAutoPlay(intent, 2, 'vid-2', 'fp-2', 'review', false), true);

  const afterPlay = { ...intent, initialSeekDone: true, mode: 'autoplayed' as const };
  assert.equal(shouldApplyInitialSeek(afterPlay, 2, 'vid-2', 'fp-2', false), false);
  assert.equal(shouldTriggerAutoPlay(afterPlay, 2, 'vid-2', 'fp-2', 'review', false), false);
});

void test('manual pause protects against late metadata/seek callbacks and cross-visit leakage', () => {
  const initial = createPlaybackIntent(3, 'vid-3', 'fp-3', true);
  const paused = markUserPaused(initial, 3);
  assert.equal(paused?.mode, 'user-paused');

  // Late loadedmetadata / canplay / seeked / rerender for same visit must NOT seek or autoplay.
  assert.equal(shouldApplyInitialSeek(paused, 3, 'vid-3', 'fp-3', false), false);
  assert.equal(shouldTriggerAutoPlay(paused, 3, 'vid-3', 'fp-3', 'review', false), false);

  // Stale callback from visit 2 cannot alter visit 3.
  assert.equal(markUserPaused(paused, 2), paused);
  assert.equal(shouldTriggerAutoPlay(paused, 2, 'vid-3', 'fp-3', 'review', false), false);
});

void test('evidence preview suppresses autoplay and stays protected against late callbacks or tab switch', () => {
  const initial = createPlaybackIntent(4, 'vid-4', 'fp-4', true);
  const preview = markPreviewEntered(initial, 4);
  assert.equal(preview?.mode, 'preview');

  assert.equal(shouldApplyInitialSeek(preview, 4, 'vid-4', 'fp-4', false), false);
  assert.equal(shouldTriggerAutoPlay(preview, 4, 'vid-4', 'fp-4', 'review', true), false);
  assert.equal(shouldTriggerAutoPlay(preview, 4, 'vid-4', 'fp-4', 'review', false), false);

  // Export tab must never autoplay review source video.
  assert.equal(shouldTriggerAutoPlay(initial, 4, 'vid-4', 'fp-4', 'export', false), false);
});

void test('advancing from export tab to next case keeps workspaceTabRef synchronous before layout autoplay', () => {
  const prevIntent = createPlaybackIntent(4, 'vid-4', 'fp-4', true);
  assert.equal(shouldTriggerAutoPlay(prevIntent, 4, 'vid-4', 'fp-4', 'export', false), false);

  const nextIntent = createPlaybackIntent(5, 'vid-5', 'fp-5', true);
  assert.equal(shouldTriggerAutoPlay(nextIntent, 5, 'vid-5', 'fp-5', 'review', false), true);

  const dashboardSource = readFileSync(join(import.meta.dirname, '..', 'components', 'dashboard.tsx'), 'utf8');
  assert.match(dashboardSource, /const setWorkspaceTab = React\.useCallback\(\(tab: string\) => \{\s*workspaceTabRef\.current = tab;/u);
  assert.match(dashboardSource, /React\.useLayoutEffect\(\(\)\s*=>\s*\{\s*workspaceTabRef\.current = workspaceTab;\s*\},\s*\[workspaceTab\]\)/u);
});
