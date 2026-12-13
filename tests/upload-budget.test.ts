import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  estimateRangeBytes,
  suggestBudgetAwareRange,
  UPLOAD_TARGET_BYTES,
  UPLOAD_HARD_LIMIT_BYTES,
  originalCopyLimit,
} from '../lib/export/upload-budget.ts';

void test('local export preserves original packets up to its 150 MB budget', () => {
  assert.equal(originalCopyLimit(UPLOAD_TARGET_BYTES), 150_000_000);
  assert.equal(UPLOAD_HARD_LIMIT_BYTES, 150_000_000);
  assert.ok(120_000_000 <= originalCopyLimit(UPLOAD_TARGET_BYTES));
  assert.equal(originalCopyLimit(1_000_000), 1_000_000);
});

void test('budget-aware suggestion keeps all evidence and can be shorter than thirty seconds', () => {
  const segments = [{offset: 0, durationSeconds: 60, sizeBytes: 400_000_000}];
  const suggestion = suggestBudgetAwareRange(60, [25, 26, 27], segments);
  assert.equal(suggestion.status, 'original-copy');
  assert.ok(suggestion.range.startSeconds <= 25);
  assert.ok(suggestion.range.endSeconds > 27);
  assert.ok(suggestion.range.endSeconds - suggestion.range.startSeconds < 30);
  assert.ok(suggestion.estimatedBytes <= UPLOAD_TARGET_BYTES);
  assert.equal(
    suggestion.estimatedBytes,
    estimateRangeBytes(
      suggestion.range.startSeconds,
      suggestion.range.endSeconds,
      segments,
    ),
  );
});

void test('a 120 MB thirty-second range is no longer shortened by the old 95 MB budget', () => {
  const suggestion = suggestBudgetAwareRange(60, [25, 26, 27], [{offset:0,durationSeconds:60,sizeBytes:240_000_000}]);
  assert.equal(suggestion.status,'original-copy');
  assert.equal(suggestion.range.endSeconds-suggestion.range.startSeconds,30);
  assert.equal(suggestion.estimatedBytes,120_000_000);
});

void test('budget-aware suggestion reports when the evidence span itself cannot fit an original copy', () => {
  const suggestion = suggestBudgetAwareRange(
    60,
    [1, 59],
    [{offset: 0, durationSeconds: 60, sizeBytes: 300_000_000}],
  );
  assert.equal(suggestion.status, 'evidence-too-large');
  assert.ok(suggestion.range.startSeconds <= 1);
  assert.ok(suggestion.range.endSeconds > 59);
  assert.ok(suggestion.minimumEstimatedBytes > UPLOAD_TARGET_BYTES);
});

void test('range estimate only counts overlapping source segments', () => {
  assert.equal(
    estimateRangeBytes(3, 7, [
      {offset: 0, durationSeconds: 5, sizeBytes: 50},
      {offset: 5, durationSeconds: 5, sizeBytes: 100},
    ]),
    60,
  );
});
