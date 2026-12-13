import assert from 'node:assert/strict';
import { test } from 'node:test';

import { probeVideo } from '../lib/media/ffprobe.ts';

void test('ffprobe adapter passes the file as an argument and parses metadata', async () => {
  let observedBinary = '';
  let observedArgs: readonly string[] = [];
  const result = await probeVideo('/media/a file;still-safe.mp4', {
    binaryPath: '/opt/bin/ffprobe',
    runner: async (binaryPath, args) => {
      observedBinary = binaryPath;
      observedArgs = args;
      return {
        stdout: JSON.stringify({
          format: {
            duration: '12.345',
            tags: { creation_time: '2026-09-04T04:00:00.000Z' },
          },
        }),
        stderr: '',
      };
    },
  });

  assert.equal(observedBinary, '/opt/bin/ffprobe');
  assert.equal(observedArgs.at(-1), '/media/a file;still-safe.mp4');
  assert.equal(observedArgs.at(-2), '-i');
  assert.equal(result.durationMs, 12_345);
  assert.equal(result.createdAt?.toISOString(), '2026-09-04T04:00:00.000Z');
  assert.deepEqual(result.warnings, []);
});

void test('ffprobe failures degrade to warnings', async () => {
  const result = await probeVideo('/media/broken.mp4', {
    runner: async () => {
      throw new Error('unreadable input');
    },
  });

  assert.equal(result.durationMs, null);
  assert.equal(result.createdAt, null);
  assert.match(result.warnings[0] ?? '', /unreadable input/u);
});
