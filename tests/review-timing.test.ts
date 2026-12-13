import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyTimeCalibration,
  normalizeAnalysisTimeSuggestion,
  resolveReviewTiming,
} from '../lib/review/timing.ts';

const photoTime = '2026-09-04T04:00:20.000Z';
const videoStart = '2026-09-04T04:00:00.000Z';

void test('positive and negative calibration move the event on the same clock', () => {
  assert.equal(
    applyTimeCalibration(photoTime, 5),
    '2026-09-04T04:00:25.000Z',
  );
  assert.equal(
    applyTimeCalibration(photoTime, -5),
    '2026-09-04T04:00:15.000Z',
  );

  const positive = resolveReviewTiming({
    eventTime: applyTimeCalibration(photoTime, 5),
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  const negative = resolveReviewTiming({
    eventTime: applyTimeCalibration(photoTime, -5),
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  assert.equal(positive.eventOffsetSeconds, 25);
  assert.equal(negative.eventOffsetSeconds, 15);
  assert.equal(positive.canExport, true);
  assert.equal(negative.canExport, true);
});

void test('OCR overlay time is calibrated once while media timestamp is not shifted again', () => {
  assert.equal(
    normalizeAnalysisTimeSuggestion(
      { value: photoTime, source: 'overlay-ocr' },
      -5,
    ),
    '2026-09-04T04:00:15.000Z',
  );
  assert.equal(
    normalizeAnalysisTimeSuggestion(
      { value: '2026-09-04T04:00:15.000Z', source: 'media-timestamp' },
      -5,
    ),
    '2026-09-04T04:00:15.000Z',
  );
});

void test('invalid and out-of-range times cannot be exported', () => {
  const invalid = resolveReviewTiming({
    eventTime: '',
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  assert.equal(invalid.status, 'invalid-event-time');
  assert.equal(invalid.canExport, false);

  const malformed = resolveReviewTiming({
    eventTime: 'not-a-date',
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  assert.equal(malformed.status, 'invalid-event-time');
  assert.equal(malformed.canExport, false);

  const invalidVideoStart = resolveReviewTiming({
    eventTime: photoTime,
    videoStartTime: 'not-a-date',
    videoDurationSeconds: 60,
  });
  assert.equal(invalidVideoStart.status, 'invalid-video-start');
  assert.equal(invalidVideoStart.canExport, false);

  const outside = resolveReviewTiming({
    eventTime: '2026-09-04T03:59:59.000Z',
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  assert.equal(outside.status, 'outside-video');
  assert.equal(outside.eventOffsetSeconds, -1);
  assert.equal(outside.canExport, false);

  const atEnd = resolveReviewTiming({
    eventTime: '2026-09-04T04:01:00.000Z',
    videoStartTime: videoStart,
    videoDurationSeconds: 60,
  });
  assert.equal(atEnd.status, 'outside-video');
  assert.equal(atEnd.canExport, false);

  const noDuration = resolveReviewTiming({
    eventTime: '2026-09-04T04:00:01.000Z',
    videoStartTime: videoStart,
    videoDurationSeconds: 0,
  });
  assert.equal(noDuration.status, 'invalid-video-duration');
  assert.equal(noDuration.canExport, false);

  assert.equal(
    applyTimeCalibration('9999-12-31T23:59:59.999Z', Number.MAX_VALUE),
    null,
  );
});
