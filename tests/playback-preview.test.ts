import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as frames from '../lib/export/frame-preview.ts';
import type { IndexedMediaFile } from '../lib/storage/media-index.ts';

void test('playback preview seeks within the source and preserves indexed-file guards', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'playback-preview-')));
  try {
    assert.equal(typeof frames.playbackPreviewFrame, 'function');
    const name = 'source.mp4';
    const path = join(root, name);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=10:d=1', '-c:v', 'libx264', path]);
    const { size, mtimeMs } = statSync(path);
    const file: IndexedMediaFile = {
      id: 'test', path, rootPath: root, relativePath: name, name, extension: '.mp4',
      kind: 'video', mimeType: 'video/mp4', size, mtimeMs, createdAtMs: 0, updatedAtMs: 0,
      metadata: { version: 3, durationMs: 1000, capturedAt: '2026-01-01T00:00:00Z' },
    };
    const first = await frames.playbackPreviewFrame(file, 0);
    const later = await frames.playbackPreviewFrame(file, 0.6);
    assert.notDeepEqual(first, later);
    assert.equal(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: later, encoding: 'utf8' }).trim(), '960,540');
    await assert.rejects(frames.playbackPreviewFrame(file, 1), /超出视频范围/);
    await assert.rejects(frames.playbackPreviewFrame({ ...file, size: size - 1 }, 0), /源视频已变化/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
