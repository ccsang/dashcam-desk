import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrimTime, formatTrimTime } from '../lib/export/trim-time.ts';

void test('trim time accepts seconds and minute timestamps without normalizing malformed values', () => {
  assert.equal(parseTrimTime(' 01:02.5 '), 62.5);
  assert.equal(parseTrimTime('14.25'), 14.25);
  assert.equal(parseTrimTime('00:00'), 0);
  for (const value of [
    '',
    ':',
    '1:',
    ':12',
    '-1',
    '1:60',
    '1:99',
    '1:2:3',
    '1e3',
    'Infinity',
  ])
    assert.equal(parseTrimTime(value), null, value);
});

void test('trim labels carry rounded seconds into the next minute', () => {
  assert.equal(formatTrimTime(59.966666), '01:00.0');
  assert.equal(formatTrimTime(59.999, 2), '01:00.00');
  assert.equal(formatTrimTime(61.25, 2), '01:01.25');
});
