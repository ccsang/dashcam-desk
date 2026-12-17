import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { builtinPlugins, selectHostBuiltinPlugins } from '../plugins/builtin/index.ts';
import {
  isVideoToolboxSuperResHostSupported,
  parseMajorVersion,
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
