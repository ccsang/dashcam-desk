import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewShortcut } from '../lib/review/shortcuts.ts';
import {
  groupedReviewIssues,
  reviewGroupForIssue,
} from '../lib/review/groups.ts';

void test('review keys cover playback, real-frame stepping, capture and trim without binding confirmation or submission', () => {
  for (const [key, action] of [
    [' ', 'play'],
    ['ArrowLeft', 'previous-frame'],
    ['ArrowRight', 'next-frame'],
    ['s', 'capture'],
    ['S', 'capture'],
    ['i', 'start'],
    ['o', 'end'],
  ])
    assert.equal(reviewShortcut({ key }), action);
  for (const key of [
    'Enter',
    'Escape',
    'Backspace',
    'Delete',
    'Tab',
    'n',
    'F5',
    'constructor',
    '__proto__',
  ]) {
    assert.equal(reviewShortcut({ key }), null, key);
  }
});

void test('text editing, overlays, composition and native shortcuts retain keyboard ownership', () => {
  for (const key of [' ', 'ArrowLeft', 'ArrowRight', 's', 'i', 'o']) {
    for (const flag of [
      'editing',
      'overlay',
      'isComposing',
      'ctrlKey',
      'altKey',
      'metaKey',
      'shiftKey',
      'defaultPrevented',
    ] as const) {
      assert.equal(
        reviewShortcut({ key, [flag]: true }),
        null,
        `${key} / ${flag}`,
      );
    }
  }
  assert.equal(
    reviewShortcut({ key: ' ', nativeSpace: true }),
    null,
    'focused buttons keep native activation',
  );
  assert.equal(
    reviewShortcut({ key: 's', nativeSpace: true }),
    'capture',
    'a click on a normal button does not disable later review keys',
  );
});

void test('holding a key cannot repeatedly capture images or rewrite trim boundaries', () => {
  for (const key of [' ', 's', 'i', 'o'])
    assert.equal(reviewShortcut({ key, repeat: true }), null);
  assert.equal(
    reviewShortcut({ key: 'ArrowLeft', repeat: true }),
    'previous-frame',
  );
  assert.equal(
    reviewShortcut({ key: 'ArrowRight', repeat: true }),
    'next-frame',
  );
});

void test('every missing review item belongs to exactly one panel and time/source issues remain reachable', () => {
  const issues = [
    { id: 'case-plate', label: '车牌' },
    { id: 'review-evidence', label: '截图' },
    { id: 'review-source', label: '素材' },
    { id: 'case-violationType', label: '行为' },
    { id: 'case-road', label: '道路' },
    { id: 'review-location', label: '坐标' },
    { id: 'reviewed-event-time', label: '时间' },
  ];
  const before = structuredClone(issues);
  const groups = groupedReviewIssues(issues);
  assert.deepEqual(
    groups.map((group) => [group.id, group.issues.length]),
    [
      ['evidence', 3],
      ['behavior', 1],
      ['location', 3],
    ],
  );
  assert.deepEqual(
    groups
      .flatMap((group) => group.issues)
      .sort((a, b) => a.id.localeCompare(b.id)),
    [...issues].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(issues, before);
  assert.equal(reviewGroupForIssue('reviewed-event-time'), 'location');
  assert.equal(reviewGroupForIssue('case-violationCode'), 'behavior');
  assert.ok(
    groupedReviewIssues([]).every((group) => group.issues.length === 0),
  );
});

void test('inspector tabs wrap with arrows and support Home/End without taking unrelated keys', async () => {
  const { reviewGroupForKey } = await import('../lib/review/groups.ts');
  assert.equal(reviewGroupForKey('evidence', 'ArrowRight'), 'behavior');
  assert.equal(reviewGroupForKey('behavior', 'ArrowRight'), 'location');
  assert.equal(reviewGroupForKey('location', 'ArrowRight'), 'evidence');
  assert.equal(reviewGroupForKey('evidence', 'ArrowLeft'), 'location');
  assert.equal(reviewGroupForKey('location', 'Home'), 'evidence');
  assert.equal(reviewGroupForKey('evidence', 'End'), 'location');
  for (const key of ['Tab', 'Enter', ' ', 's', 'ArrowUp', 'ArrowDown'])
    assert.equal(reviewGroupForKey('behavior', key), null, key);
});
