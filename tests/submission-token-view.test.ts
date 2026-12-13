import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewSubmissionToken } from '../lib/submission/token-view.ts';

void test('explicit token viewing keeps current and WeChat sources separate and never falls back silently', async () => {
  let localReads = 0;
  const current = 'a'.repeat(32),
    local = 'B'.repeat(32);
  const reader = async () => {
    localReads++;
    return local;
  };
  assert.deepEqual(
    await viewSubmissionToken('current', () => current, reader),
    { token: current, source: 'current' },
  );
  assert.deepEqual(await viewSubmissionToken('current', () => null, reader), {
    token: null,
    source: 'current',
  });
  assert.equal(
    localReads,
    0,
    'Viewing the current session cannot read real WeChat storage',
  );
  assert.deepEqual(
    await viewSubmissionToken(
      'wechat',
      () => {
        throw Error('Must not touch session');
      },
      reader,
    ),
    { token: local, source: 'wechat' },
  );
  assert.equal(localReads, 1);
});

void test('token viewing rejects unknown sources and malformed values without including secrets in errors', async () => {
  let reads = 0;
  const reader = async () => {
    reads++;
    return 'a'.repeat(32);
  };
  await assert.rejects(
    viewSubmissionToken('unknown', () => null, reader),
    /来源/u,
  );
  assert.equal(reads, 0);
  const invalid = 'raw-secret-that-must-not-appear';
  await assert.rejects(
    viewSubmissionToken('current', () => invalid, reader),
    (error) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(invalid));
      return true;
    },
  );
  await assert.rejects(
    viewSubmissionToken(
      'wechat',
      () => null,
      async () => {
        throw Error('微信不可读');
      },
    ),
    /微信不可读/u,
  );
});
