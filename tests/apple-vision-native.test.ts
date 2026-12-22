import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  appleVisionPlugin,
  resolveVisionOcrHelperBinary,
  visionRecognizer,
} from '../plugins/builtin/plate-apple-vision/index.ts';

void test('native Apple Vision helper compiles cleanly, passes healthCheck, preserves order, and isolates unreadable files', async (t) => {
  if (process.platform !== 'darwin') {
    t.skip('Apple Vision requires macOS');
    return;
  }

  const work = await mkdtemp(join(tmpdir(), 'vision-native-test-'));
  const previousCacheDir = process.env.LOCAL_OCR_CACHE_DIR;
  process.env.LOCAL_OCR_CACHE_DIR = join(work, 'ocr-cache');

  try {
    const binary = await resolveVisionOcrHelperBinary();
    assert.ok(binary.length > 0);

    const health = await appleVisionPlugin.healthCheck?.({
      config: {},
      configHash: 'default',
      ref: { id: 'builtin.plate.apple-vision', name: 'Apple Vision', version: '1.0.0', contentHash: '' },
      secret: () => undefined,
    });
    assert.equal(health?.ok, true, health?.message);

    const imgA = join(work, 'plate-a.png');
    const imgB = join(work, 'plate-b.png');
    const corrupt = join(work, 'corrupt.jpg');
    await writeFile(corrupt, 'not-a-real-image');

    execFileSync('/usr/bin/swift', [
      '-e',
      `
      import AppKit
      for (name, plate) in [("plate-a.png", "粤B11223"), ("plate-b.png", "粤B77889")] {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 480, pixelsHigh: 180, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor.darkGray.setFill()
        NSRect(x: 0, y: 0, width: 480, height: 180).fill()
        NSColor(calibratedRed: 0.08, green: 0.34, blue: 0.80, alpha: 1).setFill()
        NSRect(x: 40, y: 40, width: 400, height: 100).fill()
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.boldSystemFont(ofSize: 58), .foregroundColor: NSColor.white]
        NSString(string: plate).draw(at: NSPoint(x: 68, y: 56), withAttributes: attrs)
        NSGraphicsContext.restoreGraphicsState()
        try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "${work}/" + name))
      }
      `,
    ], { timeout: 20_000 });

    const recognizer = visionRecognizer();
    const response = await recognizer.recognize({
      stage: 'scene-ocr',
      frames: [
        { frameId: 'a', tempPath: imgA },
        { frameId: 'bad', tempPath: corrupt },
        { frameId: 'b', tempPath: imgB },
      ],
    });

    assert.equal(response.results.length, 3);
    assert.equal(response.results[0].path, imgA);
    assert.equal(response.results[0].engine, 'vision');
    assert.equal(response.results[0].error, undefined);
    assert.match(response.results[0].observations.map((o) => o.text).join(' '), /B11223/u);

    assert.equal(response.results[1].path, corrupt);
    assert.equal(response.results[1].error, 'image_unreadable');
    assert.deepEqual(response.results[1].observations, []);

    assert.equal(response.results[2].path, imgB);
    assert.equal(response.results[2].engine, 'vision');
    assert.equal(response.results[2].error, undefined);
    assert.match(response.results[2].observations.map((o) => o.text).join(' '), /B77889/u);
  } finally {
    if (previousCacheDir === undefined) delete process.env.LOCAL_OCR_CACHE_DIR;
    else process.env.LOCAL_OCR_CACHE_DIR = previousCacheDir;
    await rm(work, { recursive: true, force: true });
  }
});
