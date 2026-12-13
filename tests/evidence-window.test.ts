import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceWindow } from '../lib/recognition/evidence-window.ts';
void test('cross-clip candidates preserve source offsets and omit ambiguous boundary footage', () => {
  const videos = [
    {
      id: 'p',
      path: 'p',
      startTime: '2026-09-05T03:59:50Z',
      durationSeconds: 10,
    },
    {
      id: 'm',
      path: 'm',
      startTime: '2026-09-05T04:00:00Z',
      durationSeconds: 10,
    },
  ];
  const samples = evidenceWindow('2026-09-05T04:00:01Z', videos);
  assert.equal(samples[0].video.id, 'p');
  assert.equal(samples[0].offsetSeconds, 5);
  assert.equal(
    samples.find((item) => item.relativeSeconds === -1)?.video.id,
    'm',
  );
  assert.equal(
    samples.find((item) => item.relativeSeconds === -1)?.offsetSeconds,
    0,
  );
  assert.equal(
    evidenceWindow('2026-09-05T04:00:01Z', [videos[1], videos[1]]).length,
    0,
  );
});

void test('every second in evidence windows is sampled including the real missed event-minus-three instant', () => {
  const samples = evidenceWindow('2026-09-03T01:08:58Z', [
    {
      path: 'original.mp4',
      startTime: '2026-09-03T01:08:46Z',
      durationSeconds: 60,
    },
  ]);
  assert.deepEqual(
    samples.map((s) => s.relativeSeconds),
    Array.from({ length: 15 }, (_, i) => i - 6),
  );
  assert.equal(samples.find((s) => s.relativeSeconds === -3)?.offsetSeconds, 9);
  assert.equal(new Set(samples.map((s) => s.offsetSeconds)).size, 15);
});

void test('an explicit wider policy includes early footage across clips and rejects invalid or ambiguous samples', () => {
  const videos = [
    {
      id: 'previous',
      path: 'previous',
      startTime: '2026-10-20T00:00:00Z',
      durationSeconds: 20,
    },
    {
      id: 'main',
      path: 'main',
      startTime: '2026-10-20T00:00:20Z',
      durationSeconds: 30,
    },
  ];
  const window = { before: 15, after: 8 };
  const samples = evidenceWindow('2026-10-20T00:00:23Z', videos, window);
  assert.deepEqual(
    samples.map((s) => s.relativeSeconds),
    Array.from({ length: 24 }, (_, i) => i - 15),
  );
  assert.equal(samples[0].video.id, 'previous');
  assert.equal(samples[0].offsetSeconds, 8);
  assert.equal(samples.find((s) => s.relativeSeconds === -3)?.video.id, 'main');
  const ambiguous = evidenceWindow(
    '2026-10-20T00:00:23Z',
    [...videos, videos[0]],
    window,
  );
  assert.ok(ambiguous.every((s) => s.video.id === 'main'));
  for (const window of [
    { before: 61, after: 8 },
    { before: 1.5, after: 8 },
    { before: 15, after: NaN },
    { before: -1, after: 8 },
  ])
    assert.throws(
      () => evidenceWindow('2026-10-20T00:00:23Z', videos, window),
      /整数/,
    );
});
