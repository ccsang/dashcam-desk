import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseMp4Timeline } from '../lib/export/mp4-timeline.ts';
import { fastVideoMediaTimeline, videoFrameOffsets } from '../lib/export/exact-frame.ts';
import { videoKeyframes } from '../lib/export/range-info.ts';

function ffprobeReference(path: string) {
  const data = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_packets',
    '-show_entries', 'packet=pts_time,flags', '-of', 'json', path,
  ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })) as {
    packets: Array<{ pts_time: string; flags: string }>;
  };
  return {
    frames: data.packets.map((packet) => Number(packet.pts_time)).sort((a, b) => a - b),
    keyframes: data.packets.filter((packet) => packet.flags?.includes('K')).map((packet) => Number(packet.pts_time)).sort((a, b) => a - b),
  };
}

function truncateSingleElstDuration(buffer: Buffer): Buffer | null {
  const copy = Buffer.from(buffer);
  const elstIndex = copy.indexOf('elst', 0, 'ascii');
  if (elstIndex < 4 || elstIndex + 16 > copy.length) return null;
  const contentStart = elstIndex + 4;
  if (copy[contentStart] !== 0 || copy.readUInt32BE(contentStart + 4) !== 1) return null;
  const original = copy.readUInt32BE(contentStart + 8);
  if (original < 2) return null;
  copy.writeUInt32BE(Math.floor(original / 2), contentStart + 8);
  return copy;
}

void test('parseMp4Timeline matches ffprobe frames and keyframes and rejects trimmed edits and fragmented MP4', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mp4-timeline-'));
  try {
    const cases = [
      ['h264.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2', '-c:v', 'libx264', '-g', '15']],
      ['bframes.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2', '-c:v', 'libx264', '-bf', '3', '-g', '10']],
      ['hevc.mov', ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2', '-c:v', 'libx265', '-x265-params', 'log-level=error:pools=1:frame-threads=1:keyint=10', '-tag:v', 'hvc1']],
    ] as const;

    for (const [name, args] of cases) {
      const file = join(root, name);
      execFileSync('ffmpeg', ['-v', 'error', ...args, file]);
      const parsed = await parseMp4Timeline(file);
      assert.ok(parsed, `${name} should use container fast path`);
      const ref = ffprobeReference(file);
      assert.equal(parsed.frames.length, ref.frames.length, `${name} frame count`);
      assert.ok(parsed.frames.every((frame, i) => Math.abs(frame.offsetSeconds - ref.frames[i]) <= 0.0000011), `${name} frame PTS`);
      assert.equal(parsed.keyframes.length, ref.keyframes.length, `${name} keyframe count`);
      assert.ok(parsed.keyframes.every((key, i) => Math.abs(key - ref.keyframes[i]) <= 0.0000011), `${name} keyframe PTS`);
    }

    const trimmed = truncateSingleElstDuration(readFileSync(join(root, 'bframes.mp4')));
    assert.ok(trimmed, 'bframes fixture should contain a v0 single-entry elst');
    const trimmedPath = join(root, 'trimmed.mp4');
    writeFileSync(trimmedPath, trimmed);
    assert.equal(await parseMp4Timeline(trimmedPath), null);

    const fragmented = join(root, 'fragmented.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=1', '-c:v', 'libx264', '-movflags', 'frag_keyframe+empty_moov', fragmented]);
    assert.equal(await parseMp4Timeline(fragmented), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('fast timeline is shared while unsupported fallback keeps keyframes independent of full-frame decode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mp4-timeline-shared-'));
  const cacheDir = join(root, 'cache');
  const previousCache = process.env.LOCAL_MEDIA_CACHE_DIR;
  process.env.LOCAL_MEDIA_CACHE_DIR = cacheDir;
  try {
    const file = join(root, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=2', '-c:v', 'libx264', '-bf', '2', '-g', '12', file]);
    const keys = await videoKeyframes(file);
    const offsets = await videoFrameOffsets(file);
    const shared = await fastVideoMediaTimeline(file);
    assert.ok(shared);
    assert.deepEqual(shared.keyframes, keys);
    assert.deepEqual(shared.frames.map((frame) => frame.offsetSeconds), offsets);

    // Clear cache and verify MKV keyframes do NOT run full -show_frames decode.
    rmSync(cacheDir, { recursive: true, force: true });
    const mkv = join(root, 'clip.mkv');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=1', '-c:v', 'libx264', '-g', '10', mkv]);
    const mkvKeys = await videoKeyframes(mkv);
    const expected = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-skip_frame', 'nokey', '-select_streams', 'v:0', '-show_frames',
      '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', mkv,
    ], { encoding: 'utf8' })) as { frames: Array<{ best_effort_timestamp_time: string }> };
    assert.deepEqual(mkvKeys, expected.frames.map((frame) => Number(frame.best_effort_timestamp_time)).sort((a, b) => a - b));
    const entries = readdirSync(cacheDir).map((name) => readFileSync(join(cacheDir, name), 'utf8'));
    assert.ok(entries.some((raw) => raw.includes('"supported":false')), 'fast probe failure should be cached');
    assert.ok(!entries.some((raw) => raw.includes('"frameIndex":')), 'keyframes fallback must not decode full frame timeline');

    const probeReal = process.env.ACCIDANT_TEST_REAL_MP4;
    if (probeReal && existsSync(probeReal)) {
      const parsed = await parseMp4Timeline(probeReal);
      assert.ok(parsed && parsed.frames.length > 0);
    }
  } finally {
    if (previousCache === undefined) delete process.env.LOCAL_MEDIA_CACHE_DIR;
    else process.env.LOCAL_MEDIA_CACHE_DIR = previousCache;
    rmSync(root, { recursive: true, force: true });
  }
});
