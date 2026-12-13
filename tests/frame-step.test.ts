import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adjacentFrameTime } from '../lib/review/frame-step.ts';
void test('frame stepping follows variable timestamps and is reversible inside each frame', () => {
  const times = [0, 0.1, 0.4, 0.9];
  const next = adjacentFrameTime(times, 0.101, 1, 1)!;
  assert.equal(next, 0.401);
  assert.equal(adjacentFrameTime(times, next, -1, 1), 0.101);
  assert.equal(adjacentFrameTime(times, 0, -1, 1), null);
  assert.equal(adjacentFrameTime(times, 0.901, 1, 1), null);
});
void test('frame stepping stays inside short intervals and final frame', () => {
  assert.equal(adjacentFrameTime([0, 0.001, 0.002], 0, 1, 0.003), 0.00125);
  assert.ok(adjacentFrameTime([0, 0.9999], 0, 1, 1)! < 1);
  assert.equal(adjacentFrameTime([], 0, 1, 1), null);
});
