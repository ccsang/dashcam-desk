import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultExportRange,
  alignExportRange,
  validateExportRange,
} from '../lib/export/selected-range.ts';
void test('default range centers evidence within thirty seconds and stays inside source', () => {
  assert.deepEqual(defaultExportRange(60, [21, 27, 31, 25]), {
    startSeconds: 11,
    endSeconds: 41,
  });
  assert.deepEqual(defaultExportRange(60, [1, 3]), {
    startSeconds: 0,
    endSeconds: 30,
  });
  assert.deepEqual(defaultExportRange(60, [58, 59]), {
    startSeconds: 30,
    endSeconds: 60,
  });
  assert.deepEqual(defaultExportRange(12, [5]), {
    startSeconds: 0,
    endSeconds: 12,
  });
  const long = defaultExportRange(90, [10, 55]);
  assert.ok(long.startSeconds <= 10 && long.endSeconds > 55);
});
void test('custom range preserves user choice, aligns start backward, rejects stale sources', () => {
  const r = { startSeconds: 12.4, endSeconds: 50, sourceVideoIds: ['a', 'b'] };
  assert.doesNotThrow(() => validateExportRange(r, 60, ['a', 'b']));
  assert.deepEqual(
    alignExportRange(r.startSeconds, r.endSeconds, [0, 10, 12, 14], 60),
    { startSeconds: 12, endSeconds: 50 },
  );
  assert.throws(() => validateExportRange(r, 60, ['b', 'a']));
  assert.throws(() =>
    validateExportRange({ ...r, endSeconds: 61 }, 60, ['a', 'b']),
  );
  assert.throws(() =>
    validateExportRange({ ...r, startSeconds: 51 }, 60, ['a', 'b']),
  );
});
