import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EventAnalysisResult, PlateCandidate } from '../lib/recognition/event-analyzer.ts';
import { assessEvent, resolveRetainedAnalysisInputs } from '../lib/review/event-assessment.ts';

const video = {
  id: 'main',
  fingerprint: 'fingerprint-1',
  startTime: '2026-09-07T01:22:20.000Z',
  durationSeconds: 70,
};
const eventTime = '2026-09-07T01:22:57.000Z';

function candidate(offset: number, text = '京A·DEMO10', overrides: Partial<PlateCandidate> = {}): PlateCandidate {
  return {
    text,
    rawText: text,
    confidence: 0.96,
    frameOffsetSeconds: offset,
    sourceVideoId: video.id,
    sourceFingerprint: video.fingerprint,
    bboxCoordinateSystem: 'source-normalized-top-left',
    bbox: { x: 0.6, y: 0.7, width: 0.08, height: 0.04 },
    inferredPrefix: false,
    ...overrides,
  };
}

function analysis(plates: PlateCandidate[], violation: Partial<EventAnalysisResult['violation']> = {}): EventAnalysisResult {
  return {
    analyzedAt: '2026-09-08T00:00:00.000Z',
    eventTime: { value: eventTime, confidence: 0.8, source: 'media-timestamp' },
    location: {
      province: '广东省', city: '深圳市', district: '南山区', road: '南海大道', nearbyIntersection: '', confidence: 0.8, provider: 'test',
    },
    direction: { value: '向南', bearingDegrees: 180, confidence: 0.8, source: 'video-track' },
    plates,
    violation: {
      phenomenonId: 'none', displayName: '未识别到明确违法现象', confidence: 0, explanation: '', source: 'unavailable', candidateCode: '', requiresHumanConfirmation: true,
      ...violation,
    },
    frameOffsetsSeconds: [...new Set(plates.flatMap(item => item.frameOffsetSeconds === null ? [] : [item.frameOffsetSeconds]))],
    warnings: [],
  };
}

void test('same target coverage produces three target anchored stages', () => {
  const result = assessEvent({
    analysis: analysis([candidate(34), candidate(37), candidate(43)]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  });

  assert.equal(result.target.status, 'selected');
  assert.equal(result.target.evidenceBased, true);
  assert.deepEqual(result.evidence.missingRoles, []);
  assert.equal(result.evidence.complete, true);
  assert.deepEqual(result.evidence.suggestions.map(item => item.role), ['before', 'during', 'after']);
  assert.equal(result.status, '待核对');
});

void test('real sample shape reports target after gap and ignores the other car', () => {
  const conflicting = candidate(38, '京A·DEMO1', { bbox: { x: 0.601, y: 0.701, width: 0.079, height: 0.039 } });
  const result = assessEvent({
    analysis: analysis([
      candidate(34), candidate(36), candidate(37), candidate(38), conflicting,
      candidate(40, '京A·SIDE01', { bbox: { x: 0.69, y: 0.69, width: 0.03, height: 0.02 } }),
      candidate(45, '京A·SIDE01', { bbox: { x: 0.79, y: 0.69, width: 0.03, height: 0.02 } }),
    ]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  });

  assert.equal(result.target.status, 'selected');
  assert.deepEqual(result.evidence.missingRoles, ['after']);
  assert.equal(result.evidence.complete, false);
  assert.equal(result.evidence.suggestions.length, 0);
  const afterIssue = result.issues.find(item => item.code === 'evidence.after-missing');
  assert.ok(afterIssue);
  assert.match(afterIssue.reason, /旁车/);
  assert.equal(result.evidence.suggestions.some(item => item.offsetSeconds >= 40), false);
  assert.equal(result.issues.some(item => item.code === 'target.conflicting-ocr'), false);
});

void test('photo observations do not become invalid video-time issues', () => {
  const result = assessEvent({
    analysis: analysis([
      candidate(34),
      candidate(37),
      { ...candidate(45), frameOffsetSeconds: null, sourceVideoId: undefined, sourceFingerprint: undefined },
    ]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  });

  assert.deepEqual(result.evidence.missingRoles, ['after']);
  assert.equal(result.issues.some(item => item.code === 'time.invalid-observation'), false);
  assert.equal(result.issues.some(item => item.code === 'evidence.after-missing'), true);
});

void test('a conflict remains actionable when no valid target observation replaces it', () => {
  const result = assessEvent({
    analysis: analysis([
      candidate(37),
      candidate(37, '京A·DEMO1', { bbox: { x: 0.601, y: 0.701, width: 0.079, height: 0.039 } }),
    ]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  });
  assert.equal(result.target.evidenceBased, false);
  assert.equal(result.issues.some(item => item.code === 'target.conflicting-ocr'), true);
});

void test('stale source and inferred OCR cannot become target evidence', () => {
  const result = assessEvent({
    analysis: analysis([
      candidate(34, '京A·DEMO10', { sourceFingerprint: 'old-source' }),
      candidate(37, '京A·DEMO10', { inferredPrefix: true }),
    ]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  });

  assert.equal(result.target.evidenceBased, false);
  assert.equal(result.evidence.complete, false);
  assert.equal(result.issues.some(item => item.code === 'source.fingerprint-stale'), true);
  assert.equal(result.issues.some(item => item.code === 'target.inferred-plate'), true);
});

void test('unanchored model behavior remains pending, while human description remains human', () => {
  const aiAnalysis = analysis([candidate(34), candidate(37), candidate(43)], {
    phenomenonId: 'lane-change',
    displayName: '疑似实线变道',
    confidence: 0.94,
    source: 'gemini',
  });
  const modelOnly = assessEvent({ analysis: aiAnalysis, targetPlate: '京A·DEMO10', eventTime, videos: [video] });
  assert.equal(modelOnly.behavior.status, 'model-unbound');
  assert.equal(modelOnly.behavior.targetBound, false);
  assert.equal(modelOnly.issues.some(item => item.code === 'behavior.unbound'), true);

  const human = assessEvent({
    analysis: aiAnalysis,
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
    manualFields: { violationType: '人工核对：车辆贴近分道线行驶' },
  });
  assert.equal(human.behavior.status, 'manual');
  assert.equal(human.behavior.source, 'human');
  assert.equal(human.issues.some(item => item.code === 'behavior.unbound'), false);
});

void test('changing event input changes assessment fingerprint', () => {
  const input = { analysis: analysis([candidate(34), candidate(37), candidate(43)]), targetPlate: '京A·DEMO10', eventTime, videos: [video] };
  const first = assessEvent(input);
  const moved = assessEvent({ ...input, eventTime: '2026-09-07T01:22:58.000Z' });
  const changedSource = assessEvent({ ...input, videos: [{ ...video, fingerprint: 'fingerprint-2' }] });
  assert.notEqual(first.inputFingerprint, moved.inputFingerprint);
  assert.notEqual(first.inputFingerprint, changedSource.inputFingerprint);
});

void test('current location input replaces old analysis location and invalidates its fingerprint', () => {
  const input = {
    analysis: analysis([candidate(34), candidate(37), candidate(43)]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [video],
  };
  const legacy = assessEvent(input);
  const pending = assessEvent({ ...input, currentLocation: { status: 'pending' } });
  const current = assessEvent({ ...input, currentLocation: { status: 'ready', road: '当前道路', source: 'map-reference' } });

  assert.equal(legacy.location.road, '南海大道');
  assert.equal(pending.location.road, '');
  assert.equal(pending.location.source, 'unavailable');
  assert.equal(current.location.road, '当前道路');
  assert.notEqual(legacy.inputFingerprint, pending.inputFingerprint);
  assert.notEqual(pending.inputFingerprint, current.inputFingerprint);
});

void test('frame time matching uses the same strict two millisecond tolerance', () => {
  const start = Date.parse(video.startTime);
  const offsets = [34, 37, 43];
  const within = analysis(offsets.map(offset => candidate(offset, '京A·DEMO10', {
    frameTime: new Date(start + offset * 1000 + 2).toISOString(),
  })));
  const outside = analysis(offsets.map(offset => candidate(offset, '京A·DEMO10', {
    frameTime: new Date(start + offset * 1000 + 3).toISOString(),
  })));

  assert.equal(assessEvent({ analysis: within, targetPlate: '京A·DEMO10', eventTime, videos: [video] }).evidence.complete, true);
  const rejected = assessEvent({ analysis: outside, targetPlate: '京A·DEMO10', eventTime, videos: [video] });
  assert.equal(rejected.evidence.complete, false);
  assert.equal(rejected.issues.some(item => item.code === 'time.invalid-observation'), true);
});

void test('analysis merge retains dirty target and event time over automatic suggestions', () => {
  assert.deepEqual(resolveRetainedAnalysisInputs({
    currentPlate: '粤A·MANUAL1',
    currentEventTime: '2026-09-07T01:23:05.000Z',
    suggestedPlate: '粤B·AUTO2',
    suggestedEventTime: '2026-09-07T01:22:57.000Z',
    plateDirty: true,
    eventTimeDirty: true,
  }), {
    targetPlate: '粤A·MANUAL1',
    eventTime: '2026-09-07T01:23:05.000Z',
  });
  assert.deepEqual(resolveRetainedAnalysisInputs({
    currentPlate: '',
    currentEventTime: eventTime,
    suggestedPlate: '粤B·AUTO2',
    suggestedEventTime: '2026-09-07T01:22:57.000Z',
    plateDirty: false,
    eventTimeDirty: false,
  }), {
    targetPlate: '粤B·AUTO2',
    eventTime: '2026-09-07T01:22:57.000Z',
  });
});

void test('current frames with a changed source stay manual-only and are flagged', () => {
  const result = assessEvent({
    analysis: analysis([candidate(34), candidate(37), candidate(43)]),
    targetPlate: '京A·DEMO10',
    eventTime,
    videos: [{ ...video, fingerprint: 'current-source' }],
    currentEvidenceOrigin: 'manual',
    currentEvidence: [{ role: 'during', videoId: video.id, sourceFingerprint: video.fingerprint, offsetSeconds: 37, manualConfirmed: true, plateReadable: true }],
  });
  assert.equal(result.evidence.manualEvidencePreserved, false);
  assert.equal(result.issues.some(item => item.code === 'source.current-evidence-stale'), true);
});
