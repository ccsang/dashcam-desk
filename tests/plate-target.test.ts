import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  atPlateTarget,
  plateChoiceCards,
  plateTargetKey,
} from '../lib/recognition/plate-target.ts';
import { rankedPlateChoices } from '../lib/recognition/plate-choices.ts';
import {
  plateCandidates,
  type PlateCandidate,
} from '../lib/recognition/event-analyzer.ts';

const candidate = (
  text: string,
  extra: Partial<PlateCandidate> = {},
): PlateCandidate => ({
  text,
  rawText: text,
  confidence: 0.95,
  engine: 'hyperlpr3',
  inferredPrefix: false,
  sourceVideoId: 'video',
  sourceFingerprint: 'source',
  frameOffsetSeconds: 3,
  bbox: { x: 0.2, y: 0.3, width: 0.1, height: 0.04 },
  bboxCoordinateSystem: 'source-normalized-top-left',
  ...extra,
});

void test('target scope binds source fingerprint, time and pixels rather than plate text', () => {
  const source = candidate('粤B12345');
  assert.ok(atPlateTarget(candidate('粤B12346'), source));
  for (const different of [
    candidate('粤B12345', { sourceFingerprint: 'replaced' }),
    candidate('粤B12345', { sourceVideoId: 'other' }),
    candidate('粤B12345', { frameOffsetSeconds: 4 }),
    candidate('粤B12345', { bbox: { ...source.bbox, x: 0.6 } }),
    candidate('粤B12345', { bbox: { ...source.bbox, x: NaN } }),
  ])
    assert.equal(atPlateTarget(different, source), false);
  assert.equal(plateTargetKey(source), plateTargetKey({ ...source }));
});

void test('same-location duplicate engines collapse without changing the chosen text or hiding another car', () => {
  const selected = candidate('粤B12345');
  const extra = candidate('粤B12346', {
    engine: 'plate-aux',
    samplingOrigin: 'refinement',
    confidence: 0.999,
  });
  const duplicate = candidate('粤B12345', {
    engine: 'plate-aux',
    samplingOrigin: 'refinement',
  });
  const neighbor = candidate('粤B54321', {
    bbox: { ...selected.bbox, x: 0.6 },
  });
  const cards = plateChoiceCards(
    [selected, extra, duplicate, neighbor],
    selected.text,
    selected,
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].targeted, true);
  assert.equal(cards[0].primary.candidate.text, selected.text);
  assert.equal(cards[0].primary.candidates.length, 2);
  assert.deepEqual(
    cards[0].alternatives.map((item) => item.candidate.text),
    [extra.text],
  );
  assert.equal(cards[1].primary.candidate.text, neighbor.text);
  assert.equal(cards[1].targeted, false);
  assert.equal(
    rankedPlateChoices([extra])[0].count,
    0,
    'another crop is not an independent scan moment',
  );
});

void test('supplemental reading requires a literal complete plate and keeps raw source and engine', () => {
  const input = [
    {
      path: 'frame',
      engine: 'plate-aux' as const,
      observations: [
        {
          text: '粤B·12345',
          confidence: 0.95,
          box: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 },
        },
        {
          text: 'QB12345',
          confidence: 0.999,
          box: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 },
        },
        {
          text: '粤B1234567',
          confidence: 0.999,
          box: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 },
        },
        {
          text: '粤B12346',
          confidence: 0.89,
          box: { x: 0.2, y: 0.4, width: 0.1, height: 0.04 },
        },
      ],
    },
  ];
  const values = plateCandidates(input, new Map([['frame', 3]]), new Map());
  assert.equal(values.length, 1);
  assert.equal(values[0].engine, 'plate-aux');
  assert.equal(values[0].rawText, '粤B·12345');
  assert.equal(values[0].inferredPrefix, false);
  assert.equal(values[0].samplingOrigin, 'refinement');
  assert.ok(Math.abs(values[0].bbox.y - 0.56) < 1e-8);
});

void test('cards preserve scan support, fold repeated moments, and retain equal text on another same-frame car', () => {
  const first = candidate('粤B12345');
  const next = candidate('粤B12345', { frameOffsetSeconds: 4 });
  const sameTextOtherCar = candidate('粤B12345', {
    bbox: { ...first.bbox, x: 0.65 },
  });
  const otherReading = candidate('粤B12346', {
    bbox: sameTextOtherCar.bbox,
    engine: 'plate-aux',
    samplingOrigin: 'refinement',
  });
  const cards = plateChoiceCards(
    [first, next, sameTextOtherCar, otherReading],
    '',
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].primary.count, 2);
  assert.equal(cards[1].primary.count, 2);
  assert.equal(cards[0].alternatives.length, 0);
  assert.equal(cards[1].alternatives[0].candidate.text, otherReading.text);
  const targeted = plateChoiceCards(
    [first, sameTextOtherCar],
    first.text,
    first,
  );
  assert.equal(targeted.length, 2);
  assert.equal(targeted[0].targeted, true);
  assert.equal(targeted[1].primary.candidate.bbox.x, 0.65);
});

void test('folding equal readings across moments never hides a second position in a covered moment', () => {
  const first = candidate('粤B12345');
  const next = candidate('粤B12345', { frameOffsetSeconds: 4 });
  const neighbor = candidate('粤B12345', {
    frameOffsetSeconds: 4,
    bbox: { ...first.bbox, x: 0.6 },
  });
  const cards = plateChoiceCards([first, next, neighbor], '');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].primary.candidates.length, 2);
  assert.equal(cards[1].primary.candidate.bbox.x, 0.6);
});

void test('changing checked reading does not reorder the same target controls', () => {
  const original = candidate('粤B12346');
  const extra = candidate('粤B12345', {
    engine: 'plate-aux',
    samplingOrigin: 'refinement',
    confidence: 0.999,
  });
  const before = plateChoiceCards([original, extra], original.text, original);
  const after = plateChoiceCards([original, extra], extra.text, original);
  assert.deepEqual(after, before);
  assert.equal(after[0].alternatives[0].candidate.text, extra.text);
});

void test('synthetic 粤B8S6 duplicate scenarios collapse into one card while keeping same-frame distinct cars separate', () => {
  // 场景 1: 跨帧同一主车牌 粤B·8S601 但只有其中一帧带歧义读法 粤B·85601（替代读法集不对称）
  const f1 = candidate('粤B·8S601', { frameOffsetSeconds: 2, confidence: 0.96 });
  const f2 = candidate('粤B·8S601', { frameOffsetSeconds: 4, confidence: 0.94, bbox: { x: 0.25, y: 0.32, width: 0.1, height: 0.04 } });
  const f2Alt = candidate('粤B·85601', { frameOffsetSeconds: 4, confidence: 0.88, engine: 'plate-aux', samplingOrigin: 'refinement', bbox: f2.bbox });
  const acrossAsymmetric = plateChoiceCards([f1, f2, f2Alt], '');
  assert.equal(acrossAsymmetric.length, 1);
  assert.equal(acrossAsymmetric[0].primary.key, '粤B8S601');
  assert.equal(acrossAsymmetric[0].primary.candidates.length, 2);
  assert.deepEqual(acrossAsymmetric[0].alternatives.map((a) => a.key), ['粤B85601']);

  // 场景 2: 同帧多引擎/裁剪产生的近邻偏移框（重叠在 [0.35, 0.7) 间或中心紧邻）
  const cropJitter = candidate('粤B·8S601', {
    frameOffsetSeconds: 2,
    engine: 'plate-aux',
    samplingOrigin: 'refinement',
    bbox: { x: 0.23, y: 0.305, width: 0.105, height: 0.042 },
  });
  const sameFrameJitter = plateChoiceCards([f1, cropJitter], '');
  assert.equal(sameFrameJitter.length, 1);
  assert.equal(sameFrameJitter[0].primary.candidates.length, 2);

  // 场景 3: 选中 target 后，另一时刻和事件照片上的同车牌不重复裂变为两张卡
  const photoCandidate = candidate('粤B·8S601', {
    sourceVideoId: undefined,
    sourceFingerprint: undefined,
    frameOffsetSeconds: null,
    confidence: 0.9,
  });
  const withTarget = plateChoiceCards([f1, f2, photoCandidate], f1.text, f1);
  assert.equal(withTarget.length, 1);
  assert.equal(withTarget[0].targeted, true);
  assert.equal(withTarget[0].primary.candidates.length, 3);

  // 反例: 同帧画面左右两侧出现两辆相同车牌文字的车仍保持独立卡片
  const farOtherCar = candidate('粤B·8S601', {
    frameOffsetSeconds: 2,
    bbox: { x: 0.72, y: 0.3, width: 0.1, height: 0.04 },
  });
  const twoCars = plateChoiceCards([f1, farOtherCar], '');
  assert.equal(twoCars.length, 2);
});
