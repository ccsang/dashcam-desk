import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceTiming,
  evidenceSpacing,
  replaceEvidenceFrame,
  selectReadableEvidenceFrame,
  suggestEvidence,
  validateEvidence,
} from '../lib/review/evidence.ts';

const videos = [
  {
    id: 'a',
    fingerprint: 'a1',
    startTime: '2026-09-05T04:00:00Z',
    durationSeconds: 60,
  },
  {
    id: 'b',
    fingerprint: 'b1',
    startTime: '2026-09-05T04:01:00Z',
    durationSeconds: 60,
  },
];

void test('cross-file spacing follows playback duration despite filename clocks overlapping by one second', () => {
  const chain = [
    { ...videos[0], startTime: '2026-10-05T01:26:15.000Z' },
    { ...videos[1], startTime: '2026-10-05T01:27:14.000Z' },
  ];
  const frames = [
    {
      role: 'before' as const,
      videoId: 'a',
      sourceFingerprint: 'a1',
      offsetSeconds: 59.368,
      manualConfirmed: true,
      plateReadable: true,
    },
    {
      role: 'during' as const,
      videoId: 'b',
      sourceFingerprint: 'b1',
      offsetSeconds: 0.6,
      manualConfirmed: true,
      plateReadable: false,
    },
    {
      role: 'after' as const,
      videoId: 'b',
      sourceFingerprint: 'b1',
      offsetSeconds: 2.65,
      manualConfirmed: true,
      plateReadable: false,
    },
  ];
  assert.equal(validateEvidence(frames, chain), null);
  assert.deepEqual(evidenceSpacing(frames, chain), {
    beforeDuringSeconds: 1.232,
    duringAfterSeconds: 2.05,
  });
  // The server derives videos per selection, so duplicate IDs must not add duration.
  assert.equal(validateEvidence(frames, [chain[1], chain[0], chain[1]]), null);
  assert.equal(
    evidenceTiming(frames, chain)?.eventTime,
    '2026-10-05T01:27:14.600Z',
  );
  const closeFrames = frames.map((f) => ({
    ...f,
    offsetSeconds:
      f.role === 'before' ? 59.8 : f.role === 'during' ? 0.2 : 2.65,
  }));
  for (const startTime of [
    '2026-10-05T01:27:14.000Z',
    '2026-10-05T01:27:16.000Z',
  ]) {
    const sources = [chain[0], { ...chain[1], startTime }];
    assert.equal(
      validateEvidence(closeFrames, sources),
      null,
    );
    assert.equal(evidenceSpacing(closeFrames, sources)?.beforeDuringSeconds, 0.4);
  }
});

void test('fast incidents accept sub-half-second frames while retaining strict chronological order', () => {
  const frames = suggestEvidence('2026-09-05T04:00:20Z', videos).map(
    (f, i) => ({
      ...f,
      offsetSeconds: [0.133, 0.633, 1.133][i],
      manualConfirmed: true,
      plateReadable: i === 0,
    }),
  );
  assert.equal(validateEvidence(frames, videos), null);
  assert.equal(
    validateEvidence(
      frames.map((f) =>
        f.role === 'after' ? { ...f, offsetSeconds: 1.132 } : f,
      ),
      videos,
    ),
    null,
  );
  const fastFrames = frames.map((f, i) => ({ ...f, offsetSeconds: [0.133, 0.166, 0.2][i] }));
  assert.equal(validateEvidence(fastFrames, videos), null);
  assert.equal(validateEvidence(fastFrames, videos, false), null);
  assert.deepEqual(evidenceSpacing(fastFrames, videos), { beforeDuringSeconds: 0.033, duringAfterSeconds: 0.034 });
  assert.equal(evidenceTiming(fastFrames, videos)?.eventTime, '2026-09-05T04:00:00.166Z');
  assert.match(
    validateEvidence(
      frames.map((f) =>
        f.role === 'during' ? { ...f, offsetSeconds: 0.1 } : f,
      ),
      videos,
    )!,
    /关键画面比事发前早/,
  );
});
void test('capturing a current frame preserves the other evidence and invalidates only the replaced confirmation', () => {
  const frames = suggestEvidence('2026-09-05T04:00:59Z', videos).map(
    (frame) => ({
      ...frame,
      manualConfirmed: true,
      plateReadable: frame.role === 'during',
    }),
  );
  const replaced = replaceEvidenceFrame(frames, videos, 'during', 'b', 0.501)!;
  assert.deepEqual(
    replaced.map((frame) => frame.role),
    ['before', 'during', 'after'],
  );
  assert.deepEqual(replaced[0], frames[0]);
  assert.deepEqual(replaced[2], frames[2]);
  assert.equal(replaced[1].sourceFingerprint, 'b1');
  assert.equal(replaced[1].manualConfirmed, false);
  assert.equal(replaced[1].plateReadable, false);
  assert.equal(
    evidenceTiming(replaced, videos)?.eventTime,
    '2026-09-05T04:01:00.501Z',
  );
  for (const offset of [-1, 60, NaN, Infinity])
    assert.equal(
      replaceEvidenceFrame(frames, videos, 'during', 'a', offset),
      null,
    );
  assert.equal(
    replaceEvidenceFrame(frames, videos, 'during', 'missing', 1),
    null,
  );
  assert.ok(
    replaceEvidenceFrame(frames, videos, 'after', 'b', 59.9999)![2]
      .offsetSeconds < 60,
  );
});
void test('event time follows selected key frame across source boundaries and rejects stale evidence', () => {
  const frames = suggestEvidence('2026-09-05T04:00:59Z', videos);
  assert.deepEqual(evidenceTiming(frames, videos), {
    eventTime: '2026-09-05T04:00:59.000Z',
    startTime: '2026-09-05T04:00:56.000Z',
    endTime: '2026-09-05T04:01:03.000Z',
    videoId: 'a',
    offsetSeconds: 59,
  });
  assert.equal(evidenceTiming(frames.slice(1), videos), null);
  assert.equal(
    evidenceTiming(frames, [
      { ...videos[0], fingerprint: 'changed' },
      videos[1],
    ]),
    null,
  );
});
void test('boundary recommendations select adjacent source, never duplicate a clamped frame', () => {
  const frames = suggestEvidence('2026-09-05T04:00:59Z', videos).map(
    (frame) => ({
      ...frame,
      manualConfirmed: true,
      plateReadable: frame.role === 'during',
    }),
  );
  assert.equal(frames[2].videoId, 'b');
  assert.equal(frames[2].offsetSeconds, 3);
  assert.equal(validateEvidence(frames, videos), null);
  const missing = suggestEvidence('2026-09-05T04:00:00Z', videos);
  assert.equal(
    missing.some((frame) => frame.role === 'before'),
    false,
  );
  assert.match(validateEvidence(missing, videos)!, /三张/);
});
void test('evidence rejects stale source, duplicate timing and missing confirmations', () => {
  const frames = suggestEvidence('2026-09-05T04:00:20Z', videos);
  assert.match(validateEvidence(frames, videos)!, /逐张/);
  const confirmed = frames.map((frame) => ({
    ...frame,
    manualConfirmed: true,
    plateReadable: frame.role === 'during',
  }));
  assert.match(
    validateEvidence(confirmed, [
      { ...videos[0], fingerprint: 'changed' },
      videos[1],
    ])!,
    /变化/,
  );
  assert.match(
    validateEvidence(
      confirmed.map((frame) => ({ ...frame, offsetSeconds: 20 })),
      videos,
    )!,
    /相隔/,
  );
  assert.match(
    validateEvidence(
      confirmed.map((frame) => ({ ...frame, plateReadable: false })),
      videos,
    )!,
    /车牌/,
  );
});

void test('selecting a clearest frame preserves the exact original moments and confirmations', () => {
  const frames = suggestEvidence('2026-09-05T04:00:20Z', videos).map(frame => ({...frame, manualConfirmed: true, plateReadable: frame.role === 'during'}));
  const previous = structuredClone(frames);
  const selected = selectReadableEvidenceFrame(frames, 'before');
  assert.deepEqual(frames, previous, 'selection does not mutate the draft');
  assert.deepEqual(selected.filter(frame => frame.plateReadable).map(frame => frame.role), ['before']);
  const sources = (value: typeof frames) => value.map(({plateReadable: _plateReadable, ...source}) => source);
  assert.deepEqual(sources(selected), sources(previous), 'no crop, retiming or loss of confirmation');
  assert.equal(validateEvidence(selected, videos), null);
  assert.deepEqual(selectReadableEvidenceFrame(frames.slice(0, 2), 'after'), frames.slice(0, 2), 'a missing frame cannot be marked clear');
});
