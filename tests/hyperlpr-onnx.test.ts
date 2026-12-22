import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { OcrCacheStats } from '../lib/recognition/ocr-cache.ts';
import {
  HYPERLPR3_TOKENS,
  axisOrigins,
  boxOverlap,
  decodeCtcLogits,
  detectionRegions,
  disposeHyperlprSessions,
  letterboxBgrToRgbNchw,
  parseImageDimensionsFromHeader,
  postprocessMultiTaskDetections,
  recognizeHyperlprOnnx,
  resolveHyperlprModelDir,
  warpPerspectiveCropBgr,
} from '../lib/recognition/hyperlpr-onnx.ts';
import { hyperlprPlugin } from '../plugins/builtin/plate-hyperlpr3/index.ts';

void test('axisOrigins, detectionRegions, and boxOverlap reproduce HyperLPR3 tile geometry', () => {
  assert.deepEqual(axisOrigins(640), [0]);
  assert.deepEqual(axisOrigins(1920), [0, 480, 960, 1280]);
  assert.deepEqual(axisOrigins(1080), [0, 440]);

  const regions = detectionRegions(1920, 1080);
  assert.equal(regions[0].join(','), '0,0,1920,1080');
  assert.equal(regions.length, 9);

  const overlapRatio = boxOverlap(
    { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
  );
  assert.equal(Math.round(overlapRatio * 1000) / 1000, 1);
  assert.equal(
    boxOverlap(
      { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
      { x: 0.5, y: 0.5, width: 0.1, height: 0.1 },
    ),
    0,
  );
});

void test('decodeCtcLogits decodes CTC sequence ignoring blanks and immediate duplicates', () => {
  const numClasses = HYPERLPR3_TOKENS.length;
  const sequence = ['粤', '粤', 'blank', 'B', '1', '1', 'blank', '1', '2', '3', '4', '5'];
  const logits = new Float32Array(sequence.length * numClasses);
  for (let t = 0; t < sequence.length; t++) {
    const idx = HYPERLPR3_TOKENS.indexOf(sequence[t] as (typeof HYPERLPR3_TOKENS)[number]);
    assert.ok(idx >= 0);
    logits[t * numClasses + idx] = 0.95;
  }
  const decoded = decodeCtcLogits(logits, sequence.length, numClasses);
  assert.equal(decoded.text, '粤B112345');
  assert.ok(Math.abs(decoded.confidence - 0.95) < 1e-6);
});

void test('postprocessMultiTaskDetections filters, runs NMS, and restores coordinates', () => {
  const data = new Float32Array(2 * 15);
  // High-confidence plate
  data[0] = 320;
  data[1] = 320;
  data[2] = 100;
  data[3] = 40;
  data[4] = 0.9;
  data[5] = 270;
  data[6] = 300;
  data[7] = 370;
  data[8] = 300;
  data[9] = 370;
  data[10] = 340;
  data[11] = 270;
  data[12] = 340;
  data[13] = 0.95;
  data[14] = 0.05;

  // Overlapping lower-confidence plate
  const o = 15;
  data[o + 0] = 322;
  data[o + 1] = 320;
  data[o + 2] = 98;
  data[o + 3] = 38;
  data[o + 4] = 0.6;
  data[o + 13] = 0.9;

  const res = postprocessMultiTaskDetections(data, 2, 0.5, 20, 40);
  assert.equal(res.length, 1);
  assert.equal(res[0].layerNum, 0);
  assert.equal(res[0].x1, (270 - 20) / 0.5);
  assert.equal(res[0].y1, (300 - 40) / 0.5);
});

void test('warpPerspectiveCropBgr crops axis-aligned region accurately', () => {
  const width = 40;
  const height = 20;
  const bgr = new Uint8Array(width * height * 3);
  for (let y = 4; y < 14; y++) {
    for (let x = 10; x < 30; x++) {
      const idx = (y * width + x) * 3;
      bgr[idx] = 10;
      bgr[idx + 1] = 180;
      bgr[idx + 2] = 220;
    }
  }
  const crop = warpPerspectiveCropBgr(
    { data: bgr, width, height },
    [
      [10, 4],
      [30, 4],
      [30, 14],
      [10, 14],
    ],
  );
  assert.ok(crop);
  assert.equal(crop.width, 20);
  assert.equal(crop.height, 10);
  const centerIdx = (5 * crop.width + 10) * 3;
  assert.equal(crop.data[centerIdx], 10);
  assert.equal(crop.data[centerIdx + 1], 180);
  assert.equal(crop.data[centerIdx + 2], 220);
});

void test('parseImageDimensionsFromHeader reads PNG headers cleanly', () => {
  const pngHeader = new Uint8Array(24);
  pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  pngHeader.set(Buffer.from('IHDR'), 12);
  const view = new DataView(pngHeader.buffer);
  view.setUint32(16, 1920);
  view.setUint32(20, 1080);
  assert.deepEqual(parseImageDimensionsFromHeader(pngHeader), { width: 1920, height: 1080 });
});

void test('bundled ONNX HyperLPR3 engine passes healthCheck without Python and executes cached inference', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dashcam-hyperlpr-onnx-'));
  const previousPython = process.env.HYPERLPR_PYTHON;
  const previousCacheDir = process.env.LOCAL_OCR_CACHE_DIR;
  process.env.HYPERLPR_PYTHON = '/nonexistent/python-must-not-be-used';
  process.env.LOCAL_OCR_CACHE_DIR = join(work, 'cache');

  try {
    const modelDir = await resolveHyperlprModelDir();
    assert.ok(modelDir.endsWith(join('models', 'hyperlpr3')));

    const health = await hyperlprPlugin.healthCheck?.({
      config: {},
      configHash: 'default',
      ref: { id: 'builtin.plate.hyperlpr3', name: 'HyperLPR3', version: '2.0.0', contentHash: '' },
      secret: () => undefined,
    });
    assert.equal(health?.ok, true);
    assert.equal(health?.versionTag, 'hyperlpr3-onnx-2.0');

    const imgPath = join(work, 'synthetic.jpg');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=640x360:d=1',
      '-frames:v',
      '1',
      imgPath,
    ]);

    const firstStats: OcrCacheStats[] = [];
    const first = await recognizeHyperlprOnnx([imgPath], {
      onStats: (stats) => firstStats.push(stats),
      cacheKey: 'test-onnx',
    });
    assert.equal(first.length, 1);
    assert.equal(first[0].engine, 'hyperlpr3');
    assert.equal(first[0].error, undefined);
    assert.ok(Array.isArray(first[0].observations));
    assert.ok(Array.isArray(first[0].regions));
    assert.equal(firstStats.at(-1)?.misses, 1);

    const secondStats: OcrCacheStats[] = [];
    const second = await recognizeHyperlprOnnx([imgPath], {
      onStats: (stats) => secondStats.push(stats),
      cacheKey: 'test-onnx',
    });
    assert.equal(second.length, 1);
    assert.equal(secondStats.at(-1)?.hits, 1);

    const corruptPath = join(work, 'corrupt.jpg');
    await writeFile(corruptPath, 'not-a-valid-image');
    const broken = await recognizeHyperlprOnnx([corruptPath], {
      cacheKey: 'test-onnx-corrupt',
    });
    assert.equal(broken.length, 1);
    assert.match(broken[0].error ?? '', /^engine_error:/u);

    // Verify batch containing both valid and corrupt images decodes in parallel and isolates errors cleanly.
    const mixed = await recognizeHyperlprOnnx([imgPath, corruptPath], {
      cacheKey: 'test-onnx-mixed',
    });
    assert.equal(mixed.length, 2);
    assert.equal(mixed[0].error, undefined);
    assert.match(mixed[1].error ?? '', /^engine_error:/u);
  } finally {
    await disposeHyperlprSessions();
    if (previousPython === undefined) delete process.env.HYPERLPR_PYTHON;
    else process.env.HYPERLPR_PYTHON = previousPython;
    if (previousCacheDir === undefined) delete process.env.LOCAL_OCR_CACHE_DIR;
    else process.env.LOCAL_OCR_CACHE_DIR = previousCacheDir;
    await rm(work, { recursive: true, force: true });
  }
});

void test('letterboxBgrToRgbNchw handles 1:1 fast path and scaled letterboxing accurately', () => {
  const tile = new Uint8Array(640 * 640 * 3);
  // Pixel (10, 20): B=51, G=102, R=255
  const idx = (20 * 640 + 10) * 3;
  tile[idx] = 51;
  tile[idx + 1] = 102;
  tile[idx + 2] = 255;
  const direct = letterboxBgrToRgbNchw({ data: tile, width: 640, height: 640 }, 640);
  assert.equal(direct.ratio, 1);
  assert.equal(direct.left, 0);
  assert.equal(direct.top, 0);
  const plane = 640 * 640;
  const pos = 20 * 640 + 10;
  assert.ok(Math.abs(direct.tensor[pos] - 1) < 1e-6);
  assert.ok(Math.abs(direct.tensor[plane + pos] - 102 / 255) < 1e-6);
  assert.ok(Math.abs(direct.tensor[plane * 2 + pos] - 51 / 255) < 1e-6);

  // Scaled 1280x640 uniform color -> center filled, top/bottom borders zeroed.
  const wide = new Uint8Array(1280 * 640 * 3);
  for (let i = 0; i < wide.length; i += 3) {
    wide[i] = 0;
    wide[i + 1] = 128;
    wide[i + 2] = 255;
  }
  const scaled = letterboxBgrToRgbNchw({ data: wide, width: 1280, height: 640 }, 640);
  assert.equal(scaled.ratio, 0.5);
  assert.equal(scaled.left, 0);
  assert.equal(scaled.top, 160);
  assert.equal(scaled.tensor[0], 0);
  assert.ok(Math.abs(scaled.tensor[200 * 640 + 100] - 1) < 1e-6);
  assert.ok(Math.abs(scaled.tensor[plane + 200 * 640 + 100] - 128 / 255) < 1e-6);
  assert.equal(scaled.tensor[plane * 2 + 200 * 640 + 100], 0);
});
