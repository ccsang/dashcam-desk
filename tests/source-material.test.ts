import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { exportCase } from '../lib/export/case-exporter.ts';
import {
  identityFromStat,
  prepareSourceMaterial,
  recordVerifiedSourceCopy,
  sha256File,
} from '../lib/export/source-material.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function makeTempWorkspace(prefix: string): {
  root: string;
  cacheDir: string;
  prevCacheEnv: string | undefined;
  cleanup: () => void;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const cacheDir = join(root, 'cache');
  mkdirSync(cacheDir, { recursive: true });
  const prevCacheEnv = process.env.LOCAL_MEDIA_CACHE_DIR;
  process.env.LOCAL_MEDIA_CACHE_DIR = cacheDir;
  return {
    root,
    cacheDir,
    prevCacheEnv,
    cleanup: () => {
      if (prevCacheEnv === undefined) delete process.env.LOCAL_MEDIA_CACHE_DIR;
      else process.env.LOCAL_MEDIA_CACHE_DIR = prevCacheEnv;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void test('prepareSourceMaterial uses APFS CoW clone independently on macOS and invalidates hash cache when source changes', async () => {
  const ws = makeTempWorkspace('dashcam-source-cow-');
  try {
    const src = join(ws.root, 'src.mp4');
    const clone1 = join(ws.root, 'clone1.mp4');
    const clone2 = join(ws.root, 'clone2.mp4');
    const payload = Buffer.alloc(1024 * 128, 0x3a);
    payload.write('dashcam-v1', 0);
    writeFileSync(src, payload);
    const expectedHash = sha256Hex(payload);

    const first = await prepareSourceMaterial(src, clone1);
    await first.verifyPromise;
    if (process.platform === 'darwin') {
      assert.equal(first.strategy, 'cow-clone');
    }
    assert.equal(first.sha256, expectedHash);
    assert.deepEqual(readFileSync(clone1), payload);

    // Deleting source or modifying source must not corrupt the CoW clone,
    // and changing the source must invalidate the cached SHA-256.
    const nextPayload = Buffer.from(payload);
    nextPayload.write('dashcam-v2', 0);
    writeFileSync(src, nextPayload);
    utimesSync(src, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    const updatedHash = sha256Hex(nextPayload);

    const second = await prepareSourceMaterial(src, clone2);
    await second.verifyPromise;
    assert.equal(second.sha256, updatedHash);
    assert.notEqual(second.sha256, expectedHash);
    assert.deepEqual(readFileSync(clone1), payload);

    rmSync(src);
    assert.deepEqual(readFileSync(clone2), nextPayload);
  } finally {
    ws.cleanup();
  }
});

void test('stream-copy fallback handles >9MB multi-chunk double-buffering, worker SHA-256, and rejects mismatched read-back', async () => {
  const ws = makeTempWorkspace('dashcam-source-stream-');
  try {
    const src = join(ws.root, 'large-src.mp4');
    const dst = join(ws.root, 'large-dst.mp4');
    // 9.5 MiB spans two 4 MiB chunks + tail chunk and triggers worker-thread SHA-256 (>= 8 MiB).
    const payload = Buffer.alloc(9 * 1024 * 1024 + 512 * 1024);
    for (let i = 0; i < payload.length; i += 4096) {
      payload.writeUInt32BE(i >>> 0, i);
    }
    writeFileSync(src, payload);
    const expectedHash = sha256Hex(payload);

    const prepared = await prepareSourceMaterial(src, dst, {
      disableClone: true,
      disableCopyReuse: true,
    });
    assert.equal(prepared.strategy, 'stream-copy');
    assert.equal(prepared.sha256, expectedHash);
    await prepared.verifyPromise;
    assert.deepEqual(readFileSync(dst), payload);
    assert.equal(await sha256File(dst, { forceWorker: true }), expectedHash);

    const corruptedDst = join(ws.root, 'corrupted-dst.mp4');
    const bad = await prepareSourceMaterial(src, corruptedDst, {
      disableClone: true,
      disableCopyReuse: true,
      disableHashCache: true,
      onVerifyCopy: async () => '0'.repeat(64),
    });
    await assert.rejects(bad.verifyPromise, /原片复制校验失败/);

    // Simulate post-write corruption on disk before verification runs.
    const tamperedDst = join(ws.root, 'tampered-dst.mp4');
    const smallSrc = join(ws.root, 'small.mp4');
    writeFileSync(smallSrc, Buffer.from('verified-source-content'));
    const delayed = await prepareSourceMaterial(smallSrc, tamperedDst, {
      disableClone: true,
      disableCopyReuse: true,
      disableHashCache: true,
      onVerifyCopy: async (copyPath) => {
        writeFileSync(copyPath, Buffer.from('tampered-copy-content!!'));
        return sha256File(copyPath);
      },
    });
    await assert.rejects(delayed.verifyPromise, /原片复制校验失败/);
  } finally {
    ws.cleanup();
  }
});

void test('verified copy reuse accelerates subsequent exports and falls back safely when reused copy is deleted or tampered', async () => {
  const ws = makeTempWorkspace('dashcam-source-reuse-');
  try {
    const src = join(ws.root, 'sd-src.mp4');
    const firstCopy = join(ws.root, 'first-ssd-copy.mp4');
    const payload = Buffer.from('dashcam-sd-card-segment-payload-1234567890');
    writeFileSync(src, payload);
    const expectedHash = sha256Hex(payload);

    const initial = await prepareSourceMaterial(src, firstCopy, {
      disableClone: true,
      disableCopyReuse: true,
    });
    await initial.verifyPromise;
    await recordVerifiedSourceCopy(src, initial.sourceIdentity, initial.sha256, firstCopy);

    const reusedCopyDst = join(ws.root, 'reused-copy.mp4');
    const reusedCopy = await prepareSourceMaterial(src, reusedCopyDst, {
      disableClone: true,
    });
    assert.equal(reusedCopy.strategy, 'reused-copy');
    assert.equal(reusedCopy.sha256, expectedHash);
    await reusedCopy.verifyPromise;
    assert.deepEqual(readFileSync(reusedCopyDst), payload);

    const reusedCloneDst = join(ws.root, 'reused-clone.mp4');
    const reusedClone = await prepareSourceMaterial(src, reusedCloneDst);
    if (process.platform === 'darwin') {
      assert.ok(reusedClone.strategy === 'cow-clone' || reusedClone.strategy === 'reused-clone');
    }
    assert.equal(reusedClone.sha256, expectedHash);
    await reusedClone.verifyPromise;

    // Tamper with recorded copy metadata/content -> identity mismatch -> safe fallback.
    writeFileSync(firstCopy, Buffer.from('corrupted-reused-copy'));
    const afterTamperDst = join(ws.root, 'after-tamper.mp4');
    const afterTamper = await prepareSourceMaterial(src, afterTamperDst, {
      disableClone: true,
    });
    assert.equal(afterTamper.strategy, 'stream-copy');
    assert.equal(afterTamper.sha256, expectedHash);
    await afterTamper.verifyPromise;
    assert.deepEqual(readFileSync(afterTamperDst), payload);

    // Delete recorded copy -> safe fallback.
    await recordVerifiedSourceCopy(
      src,
      identityFromStat(statSync(src)),
      expectedHash,
      reusedCopyDst,
    );
    rmSync(reusedCopyDst);
    const afterDeleteDst = join(ws.root, 'after-delete.mp4');
    const afterDelete = await prepareSourceMaterial(src, afterDeleteDst, {
      disableClone: true,
    });
    assert.equal(afterDelete.strategy, 'stream-copy');
    assert.equal(afterDelete.sha256, expectedHash);
    await afterDelete.verifyPromise;
  } finally {
    ws.cleanup();
  }
});

void test('exportCase preserves segment ordering, source.sha256, single-segment trim, and leaves no .building-* on failure', async () => {
  const ws = makeTempWorkspace('dashcam-export-parallel-');
  const mediaRoot = join(ws.root, 'media');
  const outputRoot = join(ws.root, 'cases');
  mkdirSync(mediaRoot, { recursive: true });
  mkdirSync(outputRoot, { recursive: true });

  const makeClip = (name: string, color: string) => {
    const filePath = join(mediaRoot, name);
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=320x180:r=30:d=3`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      filePath,
    ]);
    return filePath;
  };

  const photoPath = join(mediaRoot, '20260904_120003_00002_E_A.JPG');
  writeFileSync(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const clip1Path = makeClip('20260904_120000_00001_N_A.MP4', 'black');
  const clip2Path = makeClip('20260904_120003_00002_E_A.MP4', 'blue');
  const clip3Path = makeClip('20260904_120006_00003_N_A.MP4', 'red');

  const index = new MediaIndex(join(ws.root, 'index.sqlite'));
  try {
    const scanId = index.beginScan(mediaRoot);
    const add = (path: string, kind: 'photo' | 'video', mimeType: string) => {
      const fileStat = statSync(path);
      return index.upsertMediaFile({
        path,
        rootPath: mediaRoot,
        relativePath: path.split('/').at(-1) ?? '',
        name: path.split('/').at(-1) ?? '',
        extension: kind === 'photo' ? 'jpg' : 'mp4',
        kind,
        mimeType,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        scanId,
      }).file;
    };
    const photo = add(photoPath, 'photo', 'image/jpeg');
    const clip1 = add(clip1Path, 'video', 'video/mp4');
    const clip2 = add(clip2Path, 'video', 'video/mp4');
    const clip3 = add(clip3Path, 'video', 'video/mp4');
    index.setMediaMetadata(clip1.id, { capturedAt: '2026-09-04T04:00:00.000Z', durationMs: 3000 });
    index.setMediaMetadata(clip2.id, { capturedAt: '2026-09-04T04:00:03.000Z', durationMs: 3000 });
    index.setMediaMetadata(clip3.id, { capturedAt: '2026-09-04T04:00:06.000Z', durationMs: 3000 });
    index.finishScan({
      scanId,
      rootPath: mediaRoot,
      status: 'complete',
      discovered: 4,
      inserted: 4,
      updated: 0,
      unchanged: 0,
      pruneMissing: true,
    });

    // Export 3 segments with trim entirely inside clip2 (main event video).
    const singleTrim = await exportCase(
      index,
      {
        photoId: photo.id,
        videoId: clip2.id,
        eventTime: '2026-09-04T04:00:04.500Z',
        eventOffsetSeconds: 1.5,
        videoDurationSeconds: 3,
        gps: { latitude: 22.5, longitude: 113.9 },
        plate: '粤BTEST9',
        evidence: [
          {
            role: 'before',
            videoId: clip2.id,
            sourceFingerprint: index.fingerprint(clip2),
            offsetSeconds: 0.5,
            manualConfirmed: true,
            plateReadable: false,
          },
          {
            role: 'during',
            videoId: clip2.id,
            sourceFingerprint: index.fingerprint(clip2),
            offsetSeconds: 1.5,
            manualConfirmed: true,
            plateReadable: true,
          },
          {
            role: 'after',
            videoId: clip2.id,
            sourceFingerprint: index.fingerprint(clip2),
            offsetSeconds: 2.5,
            manualConfirmed: true,
            plateReadable: false,
          },
        ],
        exportRange: {
          startSeconds: 3.0,
          endSeconds: 5.9,
          sourceVideoIds: [clip1.id, clip2.id, clip3.id],
        },
      },
      { outputRoot },
    );

    assert.deepEqual(singleTrim.files, [
      'original_01.mp4',
      'original.mp4',
      'original_03.mp4',
      'upload.mp4',
      '01_before.jpg',
      '02_during.jpg',
      '03_after.jpg',
      'metadata.json',
      '举报信息.txt',
      'source.sha256',
    ]);
    const shaLines = readFileSync(join(singleTrim.casePath, 'source.sha256'), 'utf8')
      .trim()
      .split('\n');
    assert.deepEqual(
      shaLines.map((line) => line.split(/\s+/)[1]),
      ['original_01.mp4', 'original.mp4', 'original_03.mp4'],
    );
    assert.equal(shaLines[0].split(/\s+/)[0], sha256Hex(readFileSync(clip1Path)));
    assert.equal(shaLines[1].split(/\s+/)[0], sha256Hex(readFileSync(clip2Path)));
    assert.equal(shaLines[2].split(/\s+/)[0], sha256Hex(readFileSync(clip3Path)));

    // Simulate a failure during copy stage when a source disappears -> no .building-* remnants.
    rmSync(clip3Path);
    await assert.rejects(
      exportCase(
        index,
        {
          photoId: photo.id,
          videoId: clip2.id,
          eventTime: '2026-09-04T04:00:04.500Z',
          eventOffsetSeconds: 1.5,
          videoDurationSeconds: 3,
          gps: { latitude: 22.5, longitude: 113.9 },
          plate: '粤BTEST9',
          evidence: [
            {
              role: 'before',
              videoId: clip2.id,
              sourceFingerprint: index.fingerprint(clip2),
              offsetSeconds: 0.5,
              manualConfirmed: true,
              plateReadable: false,
            },
            {
              role: 'during',
              videoId: clip2.id,
              sourceFingerprint: index.fingerprint(clip2),
              offsetSeconds: 1.5,
              manualConfirmed: true,
              plateReadable: true,
            },
            {
              role: 'after',
              videoId: clip2.id,
              sourceFingerprint: index.fingerprint(clip2),
              offsetSeconds: 2.5,
              manualConfirmed: true,
              plateReadable: false,
            },
          ],
          exportRange: {
            startSeconds: 3.0,
            endSeconds: 5.5,
            sourceVideoIds: [clip1.id, clip2.id, clip3.id],
          },
        },
        { outputRoot },
      ),
    );
    assert.equal(
      readdirSync(outputRoot).some((name) => name.startsWith('.building-')),
      false,
    );
    assert.equal(existsSync(singleTrim.casePath), true);
  } finally {
    index.close();
    ws.cleanup();
  }
});
