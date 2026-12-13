import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isCurrentReviewRequest,
  mergeAutomaticSuggestions,
} from '../lib/review/guards.ts';

type Fields = 'road' | 'plate' | 'eventTime';

void test('automatic suggestions preserve fields edited by a person, including cleared values', () => {
  const current = {
    road: '人工道路',
    plate: '',
    eventTime: '2026-09-04T04:00:20.000Z',
  } satisfies Record<Fields, string>;
  const merged = mergeAutomaticSuggestions(
    current,
    {
      road: 'OCR 道路',
      plate: '粤B12345',
      eventTime: '2026-09-04T04:00:25.000Z',
    },
    { road: true, plate: true, eventTime: false },
  );
  assert.deepEqual(merged, {
    road: '人工道路',
    plate: '',
    eventTime: '2026-09-04T04:00:25.000Z',
  });
});

void test('stale, prior-generation, and closed analysis responses are rejected', () => {
  const first = { eventId: 'event-a', generation: 1, requestId: 1 };
  const second = { eventId: 'event-a', generation: 1, requestId: 2 };
  const nextEvent = { eventId: 'event-b', generation: 2, requestId: 3 };
  const reopenedEvent = { eventId: 'event-a', generation: 2, requestId: 4 };
  assert.equal(isCurrentReviewRequest(first, first), true);
  assert.equal(isCurrentReviewRequest(first, second), false);
  assert.equal(isCurrentReviewRequest(first, nextEvent), false);
  assert.equal(isCurrentReviewRequest(first, reopenedEvent), false);
  assert.equal(isCurrentReviewRequest(first, null), false);
});

void test('request identity checks do not mutate either identity', () => {
  const request = { eventId: 'event-a', generation: 1, requestId: 1 };
  const current = { eventId: 'event-a', generation: 1, requestId: 1 };
  const requestBefore = { ...request };
  const currentBefore = { ...current };
  assert.equal(isCurrentReviewRequest(request, current), true);
  assert.deepEqual(request, requestBefore);
  assert.deepEqual(current, currentBefore);
});
