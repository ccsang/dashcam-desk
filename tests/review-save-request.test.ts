import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveReviewRequest } from '../lib/review/save-request.ts';
import { parseReviewDraft, type ReviewDraft } from '../lib/review/document.ts';
const draft: ReviewDraft = {
  sourceKey: 'source',
  videoId: 'video',
  videoStartTime: '2026-09-05T04:00:00Z',
  videoDurationSeconds: 60,
  originalPhotoTime: '2026-09-05T04:00:20Z',
  timeOffsetSeconds: 0,
  eventTime: '2026-09-05T04:00:20Z',
  fields: {
    plate: '粤B12345',
    road: '测试路',
    direction: '',
    nearbyIntersection: '',
    violationType: '待核对',
    violationCode: '',
  },
  dirty: { plate: true },
  analysis: null,
  status: 'unreviewed',
};
const saved = {
  revision: 2,
  draft: parseReviewDraft(draft),
  exports: [],
  eventId: 'case',
  updatedAt: 'now',
  status: 'unreviewed',
};
void test('lost save response reconciles committed draft without writing twice', async () => {
  let calls = 0;
  const request = (async () => {
    calls++;
    if (calls === 1) throw new DOMException('signal timed out', 'TimeoutError');
    return Response.json(saved);
  }) as typeof fetch;
  assert.equal(
    (await saveReviewRequest('case', 1, draft, request)).revision,
    2,
  );
  assert.equal(calls, 2);
});
void test('uncommitted timeout retries once with the original revision', async () => {
  let calls = 0;
  const request = (async (_url, options) => {
    calls++;
    if (calls === 1) throw new Error('network lost');
    if (calls === 2) return Response.json({ ...saved, revision: 1 });
    assert.equal(typeof options?.body, 'string');
    assert.equal(JSON.parse(options!.body as string).revision, 1);
    return Response.json(saved);
  }) as typeof fetch;
  assert.equal(
    (await saveReviewRequest('case', 1, draft, request)).revision,
    2,
  );
  assert.equal(calls, 3);
});
void test('a different concurrent draft is never overwritten', async () => {
  let calls = 0;
  const request = (async () => {
    calls++;
    return calls === 1
      ? new Response('', { status: 409 })
      : Response.json({
          ...saved,
          draft: {
            ...saved.draft,
            fields: { ...saved.draft.fields, plate: '粤B99999' },
          },
        });
  }) as typeof fetch;
  await assert.rejects(
    saveReviewRequest('case', 1, draft, request),
    /其他修改/,
  );
  assert.equal(calls, 2);
});
void test('service outage produces actionable unsaved message, not false success', async () => {
  await assert.rejects(
    saveReviewRequest('case', 1, draft, (async () => {
      throw new DOMException('signal timed out', 'TimeoutError');
    }) as typeof fetch),
    /尚未确认写入/,
  );
});
