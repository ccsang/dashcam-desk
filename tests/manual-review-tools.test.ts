import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { rankedPlateChoices } from '../lib/recognition/plate-choices.ts';
import {
  recognizePlateRegion,
  regionFrameOffset,
} from '../lib/recognition/plate-region.ts';
import { appendRegionCandidates } from '../lib/review/plate-region.ts';
import {
  requestReviewAi,
  reviewAiConnection,
} from '../lib/recognition/review-ai.ts';
import { aiFailureRetryAt } from '../lib/recognition/ai-transport.ts';
import type { PlateCandidate } from '../lib/recognition/event-analyzer.ts';

const plate = (
  text: string,
  seconds: number,
  confidence = 0.98,
): PlateCandidate => ({
  text,
  rawText: text,
  frameOffsetSeconds: seconds,
  sourceVideoId: 'video',
  sourceFingerprint: 'fp',
  confidence,
  inferredPrefix: false,
  bboxCoordinateSystem: 'source-normalized-top-left',
  bbox: { x: 0.3, y: 0.5, width: 0.15, height: 0.04 },
});

void test('manual candidate ranking counts source moments rather than repeated crops or targeted extra reads', () => {
  const target = [plate('粤B12345', 1, 0.9), plate('粤B12345', 2, 0.9)];
  const other = Array.from({ length: 20 }, () => plate('粤B54321', 3));
  const before = rankedPlateChoices([...target, ...other]);
  assert.equal(before[0].candidate.text, '粤B12345');
  assert.deepEqual(
    before.map((p) => p.count),
    [2, 1],
  );
  const refinements = Array.from({ length: 30 }, (_, i) => ({
    ...plate('粤B54321', 10 + i / 10),
    samplingOrigin: 'refinement' as const,
  }));
  const after = rankedPlateChoices([...target, ...other, ...refinements]);
  assert.equal(after[0].candidate.text, before[0].candidate.text);
  assert.equal(after[1].score, before[1].score);
  assert.equal(after[1].count, 1);
  assert.equal(after[1].candidates.length, 50);
});

void test('manual candidate grouping normalizes text, preserves conflicting originals and does not invent frame support', () => {
  const first = plate('粤B·12345', 1);
  const choices = rankedPlateChoices([
    first,
    { ...first, text: '粤ｂ１２３４５', rawText: 'full-width' },
    { ...plate('粤B12346', 1), inferredPrefix: true },
    {
      ...plate('粤B55555', 1),
      sourceVideoId: undefined,
      sourceFingerprint: undefined,
    },
  ]);
  assert.equal(choices.length, 3);
  const group = choices.find((c) => c.key === '粤B12345')!;
  assert.equal(group.count, 1);
  assert.equal(group.candidates.length, 2);
  assert.equal(choices.find((c) => c.key === '粤B55555')!.count, 0);
  assert.equal(choices.find((c) => c.key === '粤B12346')!.inferred, true);
});

void test('manual region OCR decodes a real frame, maps crop coordinates, retains conflicting reads and leaves formal evidence unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'manual-plate-region-'));
  try {
    const path = join(root, 'source.mp4');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=30',
      '-t',
      '3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path,
    ]);
    const source = {
      id: 'video',
      fingerprint: 'fp',
      path,
      startTime: '2026-10-26T00:00:00Z',
      durationSeconds: 3,
    };
    let temporaryImage = '';
    const result = await recognizePlateRegion(
      source,
      1.01,
      { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
      {
        auxiliary: async () => ({ results: [], available: false }),
        recognize: async (paths, engine) => {
          temporaryImage = paths[0];
          const jpeg = await readFile(paths[0]);
          assert.equal(jpeg[0], 0xff);
          return paths.map((path) => ({
            path,
            observations: [
              {
                text: engine === 'vision' ? '粤B12345' : '粤B12346',
                confidence: 0.99,
                box: { x: 0.2, y: 0.4, width: 0.4, height: 0.1 },
              },
            ],
          }));
        },
      },
    );
    assert.ok(result.offsetSeconds <= 1.01 && result.offsetSeconds > 0.98);
    assert.equal(result.candidates.length, 2);
    assert.ok(
      Math.abs((await regionFrameOffset(source, 3)) - (3 - 1 / 30)) < 0.00001,
    );
    assert.ok(
      result.candidates.every(
        (p) =>
          p.frameOffsetSeconds === result.offsetSeconds &&
          p.sourceVideoId === source.id &&
          p.samplingOrigin === 'refinement',
      ),
    );
    assert.ok(result.candidates.every((p) => Math.abs(p.bbox.x - 0.3) < 0.01));
    assert.ok(Array.isArray(result.steps) && result.steps.length >= 2);
    assert.ok(Array.isArray(result.rawObservations) && result.rawObservations.length >= 1);
    assert.ok(result.cropDimensions.width > 0 && result.cropDimensions.height > 0);
    assert.ok(!JSON.stringify(result).includes(root));
    await assert.rejects(stat(temporaryImage));
    const empty = appendRegionCandidates(
      null,
      result,
      [source],
      source.startTime,
    );
    assert.deepEqual(empty.plates, []);
    assert.equal(empty.evidenceKey, undefined);
    assert.equal(empty.confirmedPlate, undefined);
    assert.equal(empty.cloudJudgment, undefined);
    assert.equal(empty.regionPlates?.length, 2);
    const official = {
      ...empty,
      plates: [plate('粤B99999', 2)],
      evidenceKey: 'user-three-frames',
      confirmedPlate: '粤B99999',
    };
    const merged = appendRegionCandidates(
      official,
      result,
      [source],
      source.startTime,
    );
    assert.deepEqual(merged.plates, official.plates);
    assert.equal(merged.evidenceKey, official.evidenceKey);
    assert.equal(merged.confirmedPlate, official.confirmedPlate);
    assert.equal(merged.regionPlates?.length, 2);
    assert.throws(
      () =>
        appendRegionCandidates(
          official,
          result,
          [{ ...source, fingerprint: 'changed' }],
          source.startTime,
        ),
      /来源/u,
    );
    assert.throws(
      () =>
        appendRegionCandidates(
          official,
          {
            ...result,
            candidates: [{ ...result.candidates[0], frameOffsetSeconds: 2 }],
          },
          [source],
          source.startTime,
        ),
      /来源/u,
    );
    await assert.rejects(
      recognizePlateRegion(source, 1, {
        x: 0.9,
        y: 0,
        width: 0.5,
        height: 0.5,
      }),
      /框选/u,
    );
    await assert.rejects(
      recognizePlateRegion(source, 3.1, result.box),
      /帧时间/u,
    );
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      recognizePlateRegion(source, 1, result.box, {
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('manual AI gateway is explicit, keeps Google credentials off Magpie and preserves the exact three images on a rate-limit retry', async () => {
  const connection = reviewAiConnection({
    REVIEW_AI_PROVIDER: 'magpie',
    MAGPIE_API_KEY: 'gateway-only',
    GEMINI_API_KEY: 'google-secret',
  });
  assert.match(
    connection.url,
    /^http:\/\/127\.0\.0\.1:3425\/v1beta\/models\/auto%2Fgemini/u,
  );
  assert.equal(connection.headers.authorization, 'Bearer gateway-only');
  assert.equal(connection.headers['x-goog-api-key'], undefined);
  const direct = reviewAiConnection({ GEMINI_API_KEY: 'google-only' });
  assert.equal(direct.headers.authorization, undefined);
  assert.equal(direct.headers['x-goog-api-key'], 'google-only');
  let attempts = 0;
  const bodies: unknown[] = [],
    waits: number[] = [];
  const parts = [0, 1, 2].map((i) => ({
    inline_data: { mime_type: 'image/jpeg', data: String(i) },
  }));
  const value = await requestReviewAi(
    connection,
    parts,
    { type: 'OBJECT' },
    '云端测试',
    {
      send: async (url, options) => {
        assert.equal(url, connection.url);
        assert.equal(options?.redirect, 'error');
        assert.ok(!JSON.stringify(options?.headers).includes('google-secret'));
        assert.ok(typeof options?.body === 'string');
        bodies.push(JSON.parse(options.body));
        return ++attempts === 1
          ? new Response('{}', {
              status: 429,
              headers: { 'Retry-After': '3600' },
            })
          : new Response('{"ok":true}');
      },
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );
  assert.deepEqual(value, { ok: true });
  assert.deepEqual(bodies[0], bodies[1]);
  assert.ok(waits[0] >= 3599000);
  assert.throws(
    () =>
      reviewAiConnection({
        REVIEW_AI_PROVIDER: 'other',
        GEMINI_API_KEY: 'secret',
      }),
    /通道/u,
  );
  assert.throws(
    () =>
      reviewAiConnection({
        REVIEW_AI_PROVIDER: 'magpie',
        MAGPIE_BASE_URL: 'http://example.com/v1',
      }),
    /HTTPS/u,
  );
  assert.throws(
    () =>
      reviewAiConnection({
        REVIEW_AI_PROVIDER: 'magpie',
        MAGPIE_BASE_URL: 'https://user:password@example.com/v1',
      }),
    /地址/u,
  );
});

void test('manual AI does not retry authorization failures and cancellation keeps the service retry time', async () => {
  const connection = reviewAiConnection({ GEMINI_API_KEY: 'synthetic' });
  let attempts = 0;
  await assert.rejects(
    requestReviewAi(connection, [], {}, '云端测试', {
      send: async () => {
        attempts++;
        return new Response('{}', { status: 401 });
      },
      wait: async () => assert.fail('unauthorized requests must not retry'),
    }),
    /401/u,
  );
  assert.equal(attempts, 1);
  const controller = new AbortController();
  let retryAt: number | undefined;
  try {
    await requestReviewAi(connection, [], {}, '云端测试', {
      signal: controller.signal,
      send: async () =>
        new Response('{}', {
          status: 429,
          headers: { 'Retry-After': '14400' },
        }),
      wait: async () => {
        controller.abort();
        throw new DOMException('Cancelled', 'AbortError');
      },
    });
    assert.fail('cancellation must reject');
  } catch (error) {
    retryAt = aiFailureRetryAt(error);
  }
  assert.ok(retryAt && retryAt > Date.now() + 14390000);
});

void test('target read uses one exact frame and explicit rectangle without running detectors or mutating evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'target-plate-region-'));
  try {
    const path = join(root, 'source.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path]);
    const source = { id: 'video', fingerprint: 'fp', path, startTime: '2026-10-29T00:00:00Z', durationSeconds: 2 };
    const box = { x: .3, y: .4, width: .02, height: .01 };
    let calls = 0;
    const result = await recognizePlateRegion(source, 1.01, box, { target: true,
      recognize: async () => { throw Error('A selected target must not invoke a detector'); },
      auxiliary: async (image, boxes) => {
        calls++;
        assert.deepEqual(boxes, [box]);
        assert.ok((await stat(image)).size > 100);
        return { available: true, results: [{ path: image, engine: 'plate-aux', observations: [{
          text: '粤B12346', confidence: .99, box: { ...box, y: 1-box.y-box.height },
        }] }] };
      } });
    assert.equal(calls, 1);
    assert.ok(Math.abs(result.offsetSeconds-1) < .001);
    assert.equal(result.candidates[0].sourceFingerprint, source.fingerprint);
    assert.equal(result.candidates[0].samplingOrigin, 'refinement');
    assert.equal(result.candidates[0].engine, 'plate-aux');
    const unavailable = await recognizePlateRegion(source, 1.01, box, { target: true, auxiliary: async () => ({ available: false, results: [] }) });
    assert.equal(unavailable.auxiliaryAvailable, false);
    assert.deepEqual(unavailable.candidates, []);
    // Partial non-plate text must remain visible in rawObservations for manual completion.
    const partial = await recognizePlateRegion(source, 1.01, { x: 0.2, y: 0.2, width: 0.3, height: 0.2 }, {
      auxiliary: async () => ({ available: true, results: [] }),
      recognize: async (paths) => paths.map((p) => ({
        path: p,
        observations: [{ text: 'BD12345', confidence: 0.78, box: { x: 0.2, y: 0.4, width: 0.5, height: 0.2 } }],
      })),
    });
    assert.equal(partial.candidates.length, 0);
    assert.equal(partial.rawObservations[0]?.text, 'BD12345');
    assert.ok(partial.steps.some((step) => step.id === 'target-refine'));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(recognizePlateRegion(source, 1.01, box, { target: true, signal: controller.signal }), { name: 'AbortError' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
