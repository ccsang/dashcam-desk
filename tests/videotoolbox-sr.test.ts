import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PlateRecognitionCoordinator } from '../lib/plugins/plate-coordinator.ts';
import type { ActivePlugin } from '../lib/plugins/reconciler.ts';
import { parseImageDimensionsFromHeader } from '../lib/recognition/hyperlpr-onnx.ts';
import { recognizePlateRegion } from '../lib/recognition/plate-region.ts';
import { builtinPlugins, selectHostBuiltinPlugins } from '../plugins/builtin/index.ts';
import { auxiliaryPlatePlugin } from '../plugins/builtin/plate-aux-onnx/index.ts';
import {
  isVideoToolboxSuperResHostSupported,
  parseMajorVersion,
  resolveVideoToolboxHelperBinary,
  upscaleFrameRegionWithHelper,
  videoToolboxSuperResPlugin,
  videoToolboxSuperResRecognizer,
} from '../plugins/builtin/plate-videotoolbox-sr/index.ts';

void test('parseMajorVersion extracts leading kernel major version safely', () => {
  assert.equal(parseMajorVersion('24.6.0'), 24);
  assert.equal(parseMajorVersion('25.0.0'), 25);
  assert.equal(parseMajorVersion('27.0.0'), 27);
  assert.equal(parseMajorVersion('invalid'), 0);
});

void test('isVideoToolboxSuperResHostSupported gates strictly on macOS 26+ Apple Silicon', () => {
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'win32', arch: 'x64', release: '10.0.22631' }), false);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'linux', arch: 'arm64', release: '6.8.0' }), false);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'darwin', arch: 'x64', release: '27.0.0' }), false);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'darwin', arch: 'arm64', release: '23.6.0' }), false);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'darwin', arch: 'arm64', release: '24.5.0' }), false);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'darwin', arch: 'arm64', release: '25.0.0' }), true);
  assert.equal(isVideoToolboxSuperResHostSupported({ platform: 'darwin', arch: 'arm64', release: '27.0.0' }), true);
});

void test('selectHostBuiltinPlugins hides VideoToolbox SR on unsupported hosts and includes it on macOS 26+ arm64', () => {
  const id = videoToolboxSuperResPlugin.manifest.id;
  assert.ok(builtinPlugins.some((p) => p.manifest.id === id));

  const winList = selectHostBuiltinPlugins({ platform: 'win32', arch: 'x64', release: '10.0.22631' });
  assert.equal(winList.some((p) => p.manifest.id === id), false);

  const intelMacList = selectHostBuiltinPlugins({ platform: 'darwin', arch: 'x64', release: '26.0.0' });
  assert.equal(intelMacList.some((p) => p.manifest.id === id), false);

  const macos15ArmList = selectHostBuiltinPlugins({ platform: 'darwin', arch: 'arm64', release: '24.6.0' });
  assert.equal(macos15ArmList.some((p) => p.manifest.id === id), false);

  const macos26ArmList = selectHostBuiltinPlugins({ platform: 'darwin', arch: 'arm64', release: '25.1.0' });
  assert.equal(macos26ArmList.some((p) => p.manifest.id === id), true);
  assert.equal(macos26ArmList.length, builtinPlugins.length);
});

void test('videoToolboxSuperResPlugin runs real low-latency 2x SR + Vision OCR end-to-end on supported hosts', async (t) => {
  if (!isVideoToolboxSuperResHostSupported()) {
    t.skip('Host is not macOS 26+ Apple Silicon');
    return;
  }

  const health = await videoToolboxSuperResPlugin.healthCheck?.({} as never);
  assert.equal(health?.ok, true, health?.message);

  const dir = await mkdtemp(join(tmpdir(), 'vt-sr-plugin-test-'));
  const imgPath = join(dir, 'tiny-plate.png');
  try {
    // Render a small 110x42 synthetic plate crop (<96px height) to verify padding, 2x SR, Vision OCR, and box mapping.
    execFileSync('/usr/bin/swift', [
      '-e',
      `
      import AppKit
      let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 110, pixelsHigh: 42, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
      NSColor.darkGray.setFill()
      NSRect(x: 0, y: 0, width: 110, height: 42).fill()
      NSColor(calibratedRed: 0.1, green: 0.35, blue: 0.78, alpha: 1).setFill()
      NSRect(x: 8, y: 8, width: 94, height: 26).fill()
      let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.boldSystemFont(ofSize: 16), .foregroundColor: NSColor.white]
      NSString(string: "粤B88888").draw(at: NSPoint(x: 14, y: 14), withAttributes: attrs)
      NSGraphicsContext.restoreGraphicsState()
      try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "${imgPath}"))
      `,
    ], { timeout: 20_000 });

    const recognizer = videoToolboxSuperResRecognizer();
    const response = await recognizer.recognize({
      stage: 'region-crop',
      frames: [{ frameId: 'f1', tempPath: imgPath }],
    });

    assert.equal(response.results.length, 1);
    const [result] = response.results;
    assert.equal(result.engine, 'videotoolbox-sr');
    assert.equal(result.error, null);
    assert.ok(result.observations.length >= 1, 'Expected at least one OCR observation after 2x SR');
    const joined = result.observations.map((o) => o.text.toUpperCase()).join(' ');
    assert.match(joined, /B88888/);
    for (const obs of result.observations) {
      assert.ok(obs.box.x >= 0 && obs.box.x <= 1);
      assert.ok(obs.box.y >= 0 && obs.box.y <= 1);
      assert.ok(obs.box.width > 0 && obs.box.x + obs.box.width <= 1.0001);
      assert.ok(obs.box.height > 0 && obs.box.y + obs.box.height <= 1.0001);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('target-refine sends full frame only to acceptsTargetBoxes plugins and padded crop to crop-based plugins', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'target-refine-route-'));
  try {
    const videoPath = join(dir, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
      '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath,
    ]);
    const source = {
      id: 'vid-1',
      fingerprint: 'fp-1',
      path: videoPath,
      startTime: '2026-12-21T00:00:00Z',
      durationSeconds: 2,
    };
    const box = { x: 0.4, y: 0.5, width: 0.08, height: 0.05 };

    let auxSeenPaths: string[] = [];
    let auxSeenBoxes: unknown = undefined;
    let cropSeenPaths: string[] = [];
    let cropSeenBoxes: unknown = 'not-called';
    let cropDims: { width: number; height: number } | null = null;
    const readCropDims = (): { width: number; height: number } | null => cropDims;

    const auxPlugin: ActivePlugin<'plate.recognizer@1'> = {
      manifest: auxiliaryPlatePlugin.manifest,
      ref: { id: 'builtin.plate.aux-onnx', name: 'ONNX 车牌补读', version: '1.0.0', contentHash: 'h-aux' },
      configHash: 'c-aux',
      capability: {
        async recognize({ frames, targetBoxes }) {
          auxSeenPaths = frames.map((f) => f.tempPath);
          auxSeenBoxes = targetBoxes;
          return {
            results: frames.map((f) => ({
              path: f.tempPath,
              engine: 'plate-aux',
              observations: [{
                text: '粤B23456',
                confidence: 0.99,
                box: { x: box.x, y: 1 - box.y - box.height, width: box.width, height: box.height },
              }],
            })),
          };
        },
      },
    };

    const vtCropPlugin: ActivePlugin<'plate.recognizer@1'> = {
      manifest: videoToolboxSuperResPlugin.manifest,
      ref: { id: 'builtin.plate.videotoolbox-sr', name: 'VideoToolbox 超分补读', version: '1.0.0', contentHash: 'h-vt' },
      configHash: 'c-vt',
      capability: {
        async recognize({ frames, targetBoxes }) {
          cropSeenPaths = frames.map((f) => f.tempPath);
          cropSeenBoxes = targetBoxes;
          const bytes = await readFile(frames[0].tempPath);
          cropDims = parseImageDimensionsFromHeader(bytes);
          return {
            results: frames.map((f) => ({
              path: f.tempPath,
              engine: 'videotoolbox-sr',
              observations: [{
                text: '粤B65432',
                confidence: 0.97,
                box: { x: 0.15, y: 0.25, width: 0.7, height: 0.5 },
              }],
            })),
          };
        },
      },
    };

    const coordinator = new PlateRecognitionCoordinator([auxPlugin, vtCropPlugin]);
    const result = await recognizePlateRegion(source, 1.0, box, { target: true, coordinator });

    // Full-frame targetBoxes plugin receives the original source frame + exact unpadded box.
    assert.equal(auxSeenPaths.length, 1);
    assert.ok(auxSeenPaths[0].endsWith('source.jpg'), `Expected source.jpg, got ${auxSeenPaths[0]}`);
    assert.deepEqual(auxSeenBoxes, [box]);

    // Crop-based plugin (VideoToolbox SR) receives the small padded target-0.jpg crop, NOT source.jpg.
    assert.equal(cropSeenPaths.length, 1);
    assert.ok(cropSeenPaths[0].endsWith('target-0.jpg'), `Expected target-0.jpg, got ${cropSeenPaths[0]}`);
    assert.equal(cropSeenBoxes, undefined);
    const measuredDims = readCropDims();
    assert.ok(measuredDims, 'Expected crop JPEG dimensions to be readable');
    assert.ok(measuredDims.width > 102 && measuredDims.width < 300, `Unexpected crop width: ${measuredDims.width}`);
    assert.ok(measuredDims.height > 36 && measuredDims.height < 160, `Unexpected crop height: ${measuredDims.height}`);

    // Both candidates map accurately back to the target region in source-frame coordinates.
    const auxCand = result.candidates.find((c) => c.engine === 'plate-aux');
    const vtCand = result.candidates.find((c) => c.engine === 'videotoolbox-sr');
    assert.ok(auxCand);
    assert.ok(vtCand);
    assert.equal(auxCand.text, '粤B·23456');
    assert.equal(vtCand.text, '粤B·65432');
    assert.ok(Math.abs(vtCand.bbox.x - box.x) < 0.02, `Expected vt bbox.x near ${box.x}, got ${vtCand.bbox.x}`);
    assert.ok(Math.abs(vtCand.bbox.y - box.y) < 0.02, `Expected vt bbox.y near ${box.y}, got ${vtCand.bbox.y}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('upscaleFrameRegionWithHelper renders 4x super-resolved crop and resolves binary across cwd', async (t) => {
  if (!isVideoToolboxSuperResHostSupported()) {
    t.skip('Host is not macOS 26+ Apple Silicon');
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), 'vt-sr-upscale-'));
  const inputPath = join(dir, 'frame.png');
  const outputPath = join(dir, 'crop-4x.jpg');
  const prevCwd = process.cwd();
  try {
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:d=1',
      '-frames:v', '1', inputPath,
    ]);
    // Verify source lookup still succeeds when cwd is unrelated to repo root.
    process.chdir(dir);
    const bin = await resolveVideoToolboxHelperBinary();
    assert.ok(bin.includes('vt-sr-ocr'));

    const meta = await upscaleFrameRegionWithHelper(inputPath, outputPath, {
      crop: { x: 0.25, y: 0.25, width: 0.25, height: 0.25 },
      enhanceDark: true,
    });
    assert.ok(meta && meta.ok);
    assert.equal(meta.backend, 'videotoolbox-ll-sr');
    assert.equal(meta.scale, 4);
    assert.equal(meta.inputWidth, 160);
    assert.equal(meta.inputHeight, 90);
    assert.equal(meta.outputWidth, 640);
    assert.equal(meta.outputHeight, 360);
    const jpegBytes = await readFile(outputPath);
    assert.equal(jpegBytes[0], 0xff);
    assert.equal(jpegBytes[1], 0xd8);
    const dims = parseImageDimensionsFromHeader(jpegBytes);
    assert.deepEqual(dims, { width: 640, height: 360 });
  } finally {
    process.chdir(prevCwd);
    await rm(dir, { recursive: true, force: true });
  }
});
