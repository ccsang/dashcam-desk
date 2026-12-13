import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {makeRangeVideo} from '../lib/export/range-video.ts';

void test('oversized selected range is encoded as that range and remains below the hard limit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'range-video-budget-'));
  try {
    const source = join(root, 'source.mp4');
    const output = join(root, 'upload.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=640x360:r=30:d=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-c:v',
      'libx264',
      '-crf',
      '0',
      '-c:a',
      'aac',
      '-shortest',
      source,
    ]);
    const sourceBytes = statSync(source).size;
    const result = await makeRangeVideo(
      'ffmpeg',
      source,
      output,
      {startSeconds: 1, endSeconds: 3},
      false,
      {
        targetBytes: 1_000_000,
        workDirectory: root,
        requiredOffsets: [1, 2, 2.9],
        qualityOffsets: [1, 2, 2.9],
      },
    );
    assert.equal(result.sizePolicy, 'quality-checked-encoding');
    assert.equal((result.quality as {status: string}).status, 'passed');
    assert.ok(statSync(output).size <= 1_000_000);
    assert.ok(statSync(output).size < 100_000_000);
    assert.ok(result.startOffsetSeconds <= 1);
    assert.ok(result.startOffsetSeconds + result.durationSeconds > 2.9);
    assert.equal(statSync(source).size, sourceBytes);
    assert.equal(statSync(`${output}.selected-range.mp4`, {throwIfNoEntry: false}), undefined);
    await assert.rejects(
      makeRangeVideo(
        'ffmpeg',
        source,
        join(root, 'outside.mp4'),
        {startSeconds: 1, endSeconds: 3},
        false,
        {targetBytes: 1_000_000, workDirectory: root, requiredOffsets: [3]},
      ),
      /未包含必需时刻 3\.00 秒/,
    );
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
