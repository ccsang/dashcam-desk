import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePostSubmitQueue } from '../lib/review/post-submit-queue.ts';

const base = {
  caseId: 'case-1',
  exportId: 'exp-1',
  caseState: 'awaiting_submission' as const,
  latestSubmitJob: null,
  neighborState: 'ready' as const,
  switching: false,
  navigationReady: true,
  isExporting: false,
  detachedAllowed: false,
  queueMode: 'review' as const,
};

void test('idle review navigation stays enabled with 下一个待研判 when neighbor is ready', () => {
  const res = resolvePostSubmitQueue(base);
  assert.equal(res.phase, 'idle');
  assert.equal(res.nextButtonLabel, '下一个待研判');
  assert.equal(res.nextButtonDisabled, false);
});

void test('in-progress submission states report in_progress and keep 下一个待研判 clickable', () => {
  for (const state of ['queued', 'preparing', 'uploading', 'submitting', 'syncing'] as const) {
    const res = resolvePostSubmitQueue({
      ...base,
      latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state },
    });
    assert.equal(res.phase, 'in_progress', state);
    assert.equal(res.nextButtonLabel, '下一个待研判', `${state} keeps 下一个待研判`);
    assert.equal(res.nextButtonDisabled, false, `${state} allows advancing while upload runs in background`);
  }
});

void test('blocked submission states keep phase=blocked without blocking manual navigation', () => {
  for (const blockedState of ['failed', 'expired', 'uncertain', 'auth_required', 'cancelled'] as const) {
    const blocked = resolvePostSubmitQueue({
      ...base,
      latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: blockedState },
    });
    assert.equal(blocked.phase, 'blocked', blockedState);
    assert.equal(blocked.nextButtonDisabled, false);
  }
});

void test('succeeded job or awaiting_review state resolves confirmed phase with 下一个待研判', () => {
  const bySucceededJob = resolvePostSubmitQueue({
    ...base,
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
  });
  assert.equal(bySucceededJob.phase, 'confirmed');
  assert.equal(bySucceededJob.nextButtonLabel, '下一个待研判');
  assert.equal(bySucceededJob.nextButtonDisabled, false);

  const byCaseState = resolvePostSubmitQueue({ ...base, caseState: 'awaiting_review' });
  assert.equal(byCaseState.phase, 'confirmed');
  assert.equal(byCaseState.nextButtonDisabled, false);
});

void test('double-click / in-flight switching disables button; pending/error/end neighbor states are explicit', () => {
  const switching = resolvePostSubmitQueue({
    ...base,
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'uploading' },
    switching: true,
  });
  assert.equal(switching.phase, 'in_progress');
  assert.equal(switching.nextButtonDisabled, true);

  const pending = resolvePostSubmitQueue({
    ...base,
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
    neighborState: 'pending',
  });
  assert.equal(pending.nextButtonLabel, '查找下一案…');
  assert.equal(pending.nextButtonDisabled, true);

  const end = resolvePostSubmitQueue({
    ...base,
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
    neighborState: 'end',
  });
  assert.equal(end.nextButtonLabel, '已无待研判');
  assert.equal(end.nextButtonDisabled, true);
  assert.equal(end.showEmptyQueueHint, true);

  const err = resolvePostSubmitQueue({
    ...base,
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
    neighborState: 'error',
  });
  assert.equal(err.showRetryNeighbor, true);
  assert.equal(err.nextButtonDisabled, true);
});

void test('succeeded job from an older export revision or another case does not leak confirmed phase', () => {
  const staleExport = resolvePostSubmitQueue({
    ...base,
    exportId: 'exp-2',
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
  });
  assert.equal(staleExport.phase, 'idle');

  const otherCase = resolvePostSubmitQueue({
    ...base,
    caseId: 'case-2',
    latestSubmitJob: { caseId: 'case-1', exportId: 'exp-1', action: 'submit', state: 'succeeded' },
  });
  assert.equal(otherCase.phase, 'idle');
});
