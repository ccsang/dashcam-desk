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
import { basename, join } from 'node:path';
import { test } from 'node:test';

import { exportCase } from '../lib/export/case-exporter.ts';
import { narrowExportRangeToUsedSources } from '../lib/export/selected-range.ts';
import {
  canPrepareSourceFast,
  prepareSourceMaterial,
  readCachedSourceSha256,
  readSourceIdentity,
  recordVerifiedSourceCopy,
  sha256File,
  SOURCE_COPY_INDEX_REVISION,
  SOURCE_SHA256_REVISION,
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

function makeSyntheticClip(filePath: string, color: string, durationSeconds = 3) {
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=320x180:r=30:d=${durationSeconds}`,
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
}

function findCacheFileForSource(
  cacheDir: string,
  prefix: string,
  sourcePath: string,
  expectedSha256?: string,
): string {
  const matches = readdirSync(cacheDir).filter((name) => {
    if (!name.startsWith(prefix)) return false;
    try {
      const parsed = JSON.parse(readFileSync(join(cacheDir, name), 'utf8')) as {
        sourcePath?: string;
        sha256?: string;
      };
      return (
        parsed.sourcePath === sourcePath &&
        (!expectedSha256 || parsed.sha256 === expectedSha256)
      );
    } catch {
      return false;
    }
  });
  assert.equal(matches.length, 1, `expected 1 cache entry for ${sourcePath}, found ${matches.length}`);
  return join(cacheDir, matches[0]);
}

void test('cow-clone protects against mid-export swap, cache tampering, and degraded copy fallback (P1-1, P1-C, P1-4)', async () => {
  const ws = makeTempWorkspace('dashcam-source-cow-');
  try {
    const src = join(ws.root, 'src.mp4');
    const clone1 = join(ws.root, 'clone1.mp4');
    const clone2 = join(ws.root, 'clone2.mp4');
    const payloadA = Buffer.alloc(1024 * 128, 0x3a);
    payloadA.write('dashcam-v1', 0);
    writeFileSync(src, payloadA);
    const hashA = sha256Hex(payloadA);

    const first = await prepareSourceMaterial(src, clone1);
    await first.verify();
    if (process.platform === 'darwin') {
      assert.equal(first.strategy, 'cow-clone');
    }
    assert.equal(first.sha256, hashA);

    // P1-1: Mutate source after cloning -> prepareSourceMaterial rejects cleanly without poisoning B's cache.
    const payloadB = Buffer.from(payloadA);
    payloadB.write('dashcam-v2', 0);
    const hashB = sha256Hex(payloadB);
    await assert.rejects(
      prepareSourceMaterial(src, clone2, {
        onAfterCopy: () => {
          writeFileSync(src, payloadB);
          utimesSync(src, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
        },
      }),
      /Source changed after scanning/,
    );

    const cloneB = await prepareSourceMaterial(src, join(ws.root, 'clone-b.mp4'));
    await cloneB.verify();
    assert.equal(cloneB.sha256, hashB);
    assert.notEqual(cloneB.sha256, hashA);

    // P1-C (1): Tampering sha256 cache JSON with a valid-looking wrong 64-char hex digest must fail MAC check.
    const shaCacheFile = findCacheFileForSource(ws.cacheDir, 'source-sha256-', src, hashB);
    const parsedSha = JSON.parse(readFileSync(shaCacheFile, 'utf8')) as {
      sha256: string;
    };
    parsedSha.sha256 = hashA; // valid 64-hex digest from payloadA instead of payloadB
    writeFileSync(shaCacheFile, JSON.stringify(parsedSha));
    assert.equal(
      await readCachedSourceSha256(src, await readSourceIdentity(src)),
      null,
    );

    // P1-C (2): cow-clone independently verifies destination vs source in verify() so even a degraded
    // or tampered clone digest is rejected instead of releasing a wrong digest.
    const corruptedClone = await prepareSourceMaterial(src, join(ws.root, 'clone-b2.mp4'), {
      onVerifyCopy: async () => hashA,
    });
    await assert.rejects(corruptedClone.verify(), /原片复制校验失败/);

    // Deleting / overwriting source in-place leaves existing CoW clone untouched.
    writeFileSync(src, Buffer.alloc(payloadA.length, 0x7f));
    assert.deepEqual(readFileSync(clone1), payloadA);
  } finally {
    ws.cleanup();
  }
});

void test('stream-copy fallback enforces strict worker hashing, length checks, and read-back verification (P1-4, P2-3)', async () => {
  const ws = makeTempWorkspace('dashcam-source-stream-');
  try {
    const src = join(ws.root, 'large-src.mp4');
    const dst = join(ws.root, 'large-dst.mp4');
    // 9.5 MiB spans multiple 4 MiB chunks and exercises strict Worker hashing (>= 8 MiB).
    const payload = Buffer.alloc(9 * 1024 * 1024 + 512 * 1024);
    for (let i = 0; i < payload.length; i += 4096) {
      payload.writeUInt32BE(i >>> 0, i);
    }
    writeFileSync(src, payload);
    const expectedHash = sha256Hex(payload);

    assert.equal(await sha256File(src, { forceWorker: true, strictWorker: true }), expectedHash);

    // P1-4: probeCloneSupport => false disables cow-clone and forces stream-copy + read-back verification.
    let verifiedCount = 0;
    const forcedFallback = await prepareSourceMaterial(src, dst, {
      probeCloneSupport: async () => false,
      disableCopyReuse: true,
      onVerifyCopy: async (copyPath) => {
        verifiedCount++;
        return sha256File(copyPath, { forceWorker: true, strictWorker: true });
      },
    });
    assert.equal(forcedFallback.strategy, 'stream-copy');
    assert.equal(forcedFallback.sha256, expectedHash);
    await forcedFallback.verify();
    assert.equal(verifiedCount, 1);
    assert.deepEqual(readFileSync(dst), payload);

    // Verification mismatch rejects.
    const bad = await prepareSourceMaterial(src, join(ws.root, 'bad-dst.mp4'), {
      disableClone: true,
      disableCopyReuse: true,
      disableHashCache: true,
      onVerifyCopy: async () => '0'.repeat(64),
    });
    await assert.rejects(bad.verify(), /原片复制校验失败/);

    // Copy truncated/replaced in-place before verify() rejects via copyIdentity check.
    const smallSrc = join(ws.root, 'small.mp4');
    writeFileSync(smallSrc, Buffer.from('verified-source-content'));
    const tampered = await prepareSourceMaterial(smallSrc, join(ws.root, 'tampered-dst.mp4'), {
      disableClone: true,
      disableCopyReuse: true,
      disableHashCache: true,
      onVerifyCopy: async (copyPath) => {
        const digest = await sha256File(copyPath);
        writeFileSync(copyPath, Buffer.from('same-length-tampered!!1'));
        return digest;
      },
    });
    await assert.rejects(tampered.verify(), /原片复制校验失败/);
  } finally {
    ws.cleanup();
  }
});

void test('verified copy reuse blocks single-field tampering, validates reused-clone, and falls back on verify error (P1-2, P2-A)', async () => {
  const ws = makeTempWorkspace('dashcam-source-reuse-');
  try {
    const srcA = join(ws.root, 'sd-src-a.mp4');
    const srcB = join(ws.root, 'sd-src-b.mp4');
    const copyA = join(ws.root, 'ssd-copy-a.mp4');
    const copyB = join(ws.root, 'ssd-copy-b.mp4');
    const payloadA = Buffer.from('dashcam-sd-segment-AAAA-1234567890');
    const payloadB = Buffer.from('dashcam-sd-segment-BBBB-1234567890');
    writeFileSync(srcA, payloadA);
    writeFileSync(srcB, payloadB);
    const hashA = sha256Hex(payloadA);
    const hashB = sha256Hex(payloadB);

    const initA = await prepareSourceMaterial(srcA, copyA, {
      disableClone: true,
      disableCopyReuse: true,
    });
    await initA.verify();
    await recordVerifiedSourceCopy(srcA, initA.sourceIdentity, initA.sha256, copyA, initA.copyIdentity);

    const initB = await prepareSourceMaterial(srcB, copyB, {
      disableClone: true,
      disableCopyReuse: true,
    });
    await initB.verify();
    await recordVerifiedSourceCopy(srcB, initB.sourceIdentity, initB.sha256, copyB, initB.copyIdentity);

    // P1-B: recordVerifiedSourceCopy must refuse to record if expectedCopyIdentity does not match current file.
    const copyB2 = join(ws.root, 'ssd-copy-b2.mp4');
    writeFileSync(copyB2, Buffer.from('dashcam-sd-segment-CCCC-1234567890'));
    await recordVerifiedSourceCopy(srcB, initB.sourceIdentity, hashB, copyB2, initB.copyIdentity);
    const currentRecordB = JSON.parse(
      readFileSync(findCacheFileForSource(ws.cacheDir, 'source-copy-', srcB), 'utf8'),
    ) as { copyPath: string };
    assert.equal(currentRecordB.copyPath, realpathSync(copyB));

    // P1-B: Tampering ONLY copyPath + copyIdentity inside A's copy index (keeping A's sourcePath/sourceIdentity/sha256)
    // must be rejected by HMAC MAC check and safely fall back to srcA.
    const copyIndexA = findCacheFileForSource(ws.cacheDir, 'source-copy-', srcA);
    const copyIndexB = findCacheFileForSource(ws.cacheDir, 'source-copy-', srcB);
    const origA = JSON.parse(readFileSync(copyIndexA, 'utf8')) as Record<string, unknown>;
    const origB = JSON.parse(readFileSync(copyIndexB, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      copyIndexA,
      JSON.stringify({ ...origA, copyPath: origB.copyPath, copyIdentity: origB.copyIdentity }),
    );
    const afterFieldTamper = await prepareSourceMaterial(srcA, join(ws.root, 'after-field-tamper.mp4'), {
      disableClone: true,
    });
    assert.equal(afterFieldTamper.strategy, 'stream-copy');
    await afterFieldTamper.verify();
    assert.equal(afterFieldTamper.sha256, hashA);
    assert.deepEqual(readFileSync(join(ws.root, 'after-field-tamper.mp4')), payloadA);

    // Restore valid index A and test P2-A: reused-copy deferred verify failure seamlessly falls back to path 3!
    writeFileSync(copyIndexA, JSON.stringify(origA));
    let verifyAttempt = 0;
    const reusedFallback = await prepareSourceMaterial(srcA, join(ws.root, 'reused-fallback.mp4'), {
      disableClone: true,
      allowSameVolumeRecopy: true,
      onVerifyCopy: async (copyPath) => {
        verifyAttempt++;
        if (verifyAttempt === 1) return '0'.repeat(64);
        return sha256File(copyPath);
      },
    });
    assert.equal(reusedFallback.strategy, 'reused-copy');
    await reusedFallback.verify();
    assert.equal(reusedFallback.strategy, 'stream-copy');
    assert.equal(reusedFallback.sha256, hashA);
    assert.deepEqual(readFileSync(join(ws.root, 'reused-fallback.mp4')), payloadA);

    // Explicit reused-clone path verification (srcB non-cloneable external, copyB cloneable SSD).
    const reusedClone = await prepareSourceMaterial(srcB, join(ws.root, 'reused-clone.mp4'), {
      probeCloneSupport: async (sourcePath) => sourcePath === realpathSync(copyB),
    });
    if (process.platform === 'darwin') {
      assert.equal(reusedClone.strategy, 'reused-clone');
    }
    await reusedClone.verify();
    assert.equal(reusedClone.sha256, hashB);
    assert.deepEqual(readFileSync(join(ws.root, 'reused-clone.mp4')), payloadB);

    assert.equal(SOURCE_SHA256_REVISION, 'source-sha256-v2');
    assert.equal(SOURCE_COPY_INDEX_REVISION, 'source-copy-v2');
  } finally {
    ws.cleanup();
  }
});

void test('non-APFS volumes never reuse originals via hardlink, preserve writable modes, and bypass fast queue', async () => {
  const ws = makeTempWorkspace('dashcam-source-no-hardlink-');
  try {
    const srcA = join(ws.root, 'ext-src-a.mp4');
    const srcB = join(ws.root, 'ext-src-b.mp4');
    const copyA = join(ws.root, 'ext-copy-a.mp4');
    const copyB = join(ws.root, 'ext-copy-b.mp4');
    const payloadA = Buffer.from('dashcam-non-apfs-segment-AAAA-1234567890');
    const payloadB = Buffer.from('dashcam-non-apfs-segment-BBBB-1234567890');
    writeFileSync(srcA, payloadA);
    writeFileSync(srcB, payloadB);
    const hashA = sha256Hex(payloadA);

    const initA = await prepareSourceMaterial(srcA, copyA, {
      disableClone: true,
      disableCopyReuse: true,
    });
    await initA.verify();
    await recordVerifiedSourceCopy(srcA, initA.sourceIdentity, initA.sha256, copyA, initA.copyIdentity);

    const initB = await prepareSourceMaterial(srcB, copyB, {
      disableClone: true,
      disableCopyReuse: true,
    });
    await initB.verify();
    await recordVerifiedSourceCopy(srcB, initB.sourceIdentity, initB.sha256, copyB, initB.copyIdentity);

    const copyABefore = statSync(copyA);
    const copyAModeBefore = copyABefore.mode & 0o777;
    assert.notEqual(copyAModeBefore & 0o200, 0, 'initial verified copy should remain owner-writable');

    // 1. Simulated non-APFS volume (probeCloneSupport => false) must fall back to independent stream-copy,
    //    never creating a hardlink and never chmod-ing the earlier verified copy to 0o444.
    const nonApfsDst = join(ws.root, 'non-apfs-dst.mp4');
    const nonApfsPrepared = await prepareSourceMaterial(srcA, nonApfsDst, {
      probeCloneSupport: async () => false,
    });
    assert.equal(nonApfsPrepared.strategy, 'stream-copy');
    await nonApfsPrepared.verify();
    assert.equal(nonApfsPrepared.sha256, hashA);
    assert.deepEqual(readFileSync(nonApfsDst), payloadA);

    const copyAAfter = statSync(copyA);
    const nonApfsDstStat = statSync(nonApfsDst);
    assert.notEqual(nonApfsDstStat.ino, copyAAfter.ino, 'non-APFS export must use an independent inode');
    assert.equal(copyAAfter.nlink, 1, 'earlier verified copy must keep nlink === 1');
    assert.equal(nonApfsDstStat.nlink, 1, 'new export copy must keep nlink === 1');
    assert.equal(copyAAfter.mode & 0o777, copyAModeBefore, 'earlier verified copy mode must stay unchanged');
    assert.notEqual(nonApfsDstStat.mode & 0o200, 0, 'new export copy must remain owner-writable (not 0o444)');

    // Mutating and removing copyA must not affect nonApfsDst.
    writeFileSync(copyA, Buffer.alloc(payloadA.length, 0x22));
    rmSync(copyA);
    assert.deepEqual(readFileSync(nonApfsDst), payloadA);

    // 2. disableClone without allowSameVolumeRecopy must also fall back to independent stream-copy.
    const disableCloneDst = join(ws.root, 'disable-clone-dst.mp4');
    const disableClonePrepared = await prepareSourceMaterial(srcB, disableCloneDst, {
      disableClone: true,
    });
    assert.equal(disableClonePrepared.strategy, 'stream-copy');
    await disableClonePrepared.verify();
    assert.notEqual(statSync(disableCloneDst).ino, statSync(copyB).ino);
    assert.equal(statSync(copyB).nlink, 1);
    assert.equal(statSync(disableCloneDst).nlink, 1);

    // 3. canPrepareSourceFast must return false on non-APFS volumes even with a reusable verified copy,
    //    while returning true when the reusable copy itself supports CoW cloning.
    assert.equal(
      await canPrepareSourceFast(srcB, ws.root, {
        probeCloneSupport: async () => false,
      }),
      false,
    );
    assert.equal(
      await canPrepareSourceFast(srcB, ws.root, {
        probeCloneSupport: async (sourcePath) => sourcePath === realpathSync(copyB),
      }),
      true,
    );
  } finally {
    ws.cleanup();
  }
});

void test('exportCase enforces <=3 verify concurrency, zero active readers on abort, real overlap, monotonic progress, and pre-rename copy check (P1-A, P1-B, P1-3, P2-B)', async () => {
  const ws = makeTempWorkspace('dashcam-export-parallel-');
  const mediaRoot = join(ws.root, 'media');
  const outputRoot = join(ws.root, 'cases');
  mkdirSync(mediaRoot, { recursive: true });
  mkdirSync(outputRoot, { recursive: true });

  const photoPath = join(mediaRoot, '20260904_120003_00002_E_A.JPG');
  writeFileSync(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const clipPaths: string[] = [];
  for (let i = 0; i < 8; i++) {
    const color = i === 1 ? 'blue' : 'black';
    const flag = i === 1 ? 'E' : 'N';
    const sec = String(i * 3).padStart(2, '0');
    clipPaths.push(
      makeSyntheticClip(join(mediaRoot, `20260904_1200${sec}_0000${i + 1}_${flag}_A.MP4`), color, 3),
    );
  }

  const index = new MediaIndex(join(ws.root, 'index.sqlite'));
  try {
    const scanId = index.beginScan(mediaRoot);
    const add = (path: string, kind: 'photo' | 'video', mimeType: string) => {
      const fileStat = statSync(path);
      return index.upsertMediaFile({
        path,
        rootPath: mediaRoot,
        relativePath: basename(path),
        name: basename(path),
        extension: kind === 'photo' ? 'jpg' : 'mp4',
        kind,
        mimeType,
        size: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
        scanId,
      }).file;
    };
    const photo = add(photoPath, 'photo', 'image/jpeg');
    const clips = clipPaths.map((p, i) => {
      const item = add(p, 'video', 'video/mp4');
      index.setMediaMetadata(item.id, {
        capturedAt: new Date(Date.parse('2026-09-04T04:00:00.000Z') + i * 3000).toISOString(),
        durationMs: 3000,
      });
      return item;
    });
    index.finishScan({
      scanId,
      rootPath: mediaRoot,
      status: 'complete',
      discovered: 9,
      inserted: 9,
      updated: 0,
      unchanged: 0,
      pruneMissing: true,
    });

    const threeClipInput = {
      photoId: photo.id,
      videoId: clips[1].id,
      eventTime: '2026-09-04T04:00:04.500Z',
      eventOffsetSeconds: 1.5,
      videoDurationSeconds: 3,
      gps: { latitude: 22.5, longitude: 113.9 },
      plate: '粤BTEST9',
      evidence: [
        { role: 'before' as const, videoId: clips[1].id, sourceFingerprint: index.fingerprint(clips[1]), offsetSeconds: 0.5, manualConfirmed: true, plateReadable: false },
        { role: 'during' as const, videoId: clips[1].id, sourceFingerprint: index.fingerprint(clips[1]), offsetSeconds: 1.5, manualConfirmed: true, plateReadable: true },
        { role: 'after' as const, videoId: clips[1].id, sourceFingerprint: index.fingerprint(clips[1]), offsetSeconds: 2.5, manualConfirmed: true, plateReadable: false },
      ],
      exportRange: {
        startSeconds: 3.0,
        endSeconds: 5.9,
        sourceVideoIds: [clips[0].id, clips[1].id, clips[2].id],
      },
    };

    // 1. P2-B: Deterministic real cross-volume overlap (canPrepareFast => false).
    // Hold clip3's copy with a deferred Promise and assert encoding starts BEFORE clip3 is released!
    let releaseClip3!: () => void;
    const clip3Gate = new Promise<void>((resolve) => {
      releaseClip3 = resolve;
    });
    let clip3Finished = false;
    let encodeStartedBeforeClip3 = false;
    const stages: string[] = [];
    const overlapPromise = exportCase(index, threeClipInput, {
      outputRoot,
      canPrepareFast: async () => false,
      onProgress: (stage) => {
        stages.push(stage);
        if (stage === '按选定范围导出并检查大小' && !clip3Finished) {
          encodeStartedBeforeClip3 = true;
          releaseClip3();
        }
      },
      prepareSource: async (sourcePath, destinationPath, opts) => {
        if (sourcePath === clipPaths[2]) {
          await clip3Gate;
          clip3Finished = true;
        }
        return prepareSourceMaterial(sourcePath, destinationPath, {
          ...opts,
          disableClone: true,
        });
      },
    });
    const overlapResult = await overlapPromise;
    assert.equal(encodeStartedBeforeClip3, true, 'single-segment trim must overlap slow segment 3 copy');
    assert.equal(stages[0], '校验源素材');
    assert.equal(stages.at(-1), '保存案件清单');
    const encodeIdx = stages.indexOf('按选定范围导出并检查大小');
    assert.equal(stages.slice(encodeIdx).includes('准备提交视频'), false);
    assert.equal(stages.slice(encodeIdx).includes('提取并校验证据图'), false);

    // 2. P1-A: 8-segment slow export with semaphore verify concurrency cap (<= 3) and 0 active reads on cleanup!
    const eightClipInput = {
      ...threeClipInput,
      exportRange: {
        startSeconds: 3.0,
        endSeconds: 5.9,
        sourceVideoIds: clips.map((c) => c.id),
      },
    };
    let activeVerifies = 0;
    let peakActiveVerifies = 0;
    let verifyCount = 0;
    let buildingSeen = false;
    await assert.rejects(
      exportCase(index, eightClipInput, {
        outputRoot,
        canPrepareFast: async () => false,
        prepareSource: async (sourcePath, destinationPath, opts) => {
          if (readdirSync(outputRoot).some((n) => n.startsWith('.building-'))) {
            buildingSeen = true;
          }
          const isFirstFailTarget = sourcePath === clipPaths[1];
          return prepareSourceMaterial(sourcePath, destinationPath, {
            ...opts,
            disableClone: true,
            disableCopyReuse: true,
            disableHashCache: true,
            onVerifyCopy: async (copyPath) => {
              activeVerifies++;
              verifyCount++;
              if (activeVerifies > peakActiveVerifies) peakActiveVerifies = activeVerifies;
              try {
                await new Promise((r) => setTimeout(r, isFirstFailTarget ? 15 : 40));
                if (isFirstFailTarget) return 'e'.repeat(64);
                return await sha256File(copyPath);
              } finally {
                activeVerifies--;
              }
            },
          });
        },
      }),
      /原片复制校验失败/,
    );
    assert.equal(buildingSeen, true);
    assert.ok(peakActiveVerifies >= 1 && peakActiveVerifies <= 3, `peak active verifies was ${peakActiveVerifies}`);
    assert.equal(activeVerifies, 0, 'all started verification reads must complete before cleanup/throw');
    assert.ok(verifyCount < 8, `expected abort to prevent all 8 segments from verifying, ran ${verifyCount}`);
    assert.equal(readdirSync(outputRoot).some((n) => n.startsWith('.building-')), false);

    // 2b. P1-2 & P1-1: 5-segment staggered semaphore race + CoW dual-read failure wait.
    // Force a queued waiter wakeup race while a 5th segment arrives, asserting strict peak <= 3.
    let raceActive = 0;
    let racePeak = 0;
    const raceInput = {
      ...threeClipInput,
      exportRange: {
        startSeconds: 3.0,
        endSeconds: 5.9,
        sourceVideoIds: clips.slice(0, 5).map((c) => c.id),
      },
    };
    const raceResult = await exportCase(index, raceInput, {
      outputRoot,
      canPrepareFast: async () => true,
      prepareSource: async (sourcePath, destinationPath, opts) => {
        if (sourcePath === clipPaths[4]) {
          // Arrive on the exact microtask turn when semaphore handoff runs.
          await Promise.resolve();
        }
        return prepareSourceMaterial(sourcePath, destinationPath, {
          ...opts,
          onVerifyCopy: async (copyPath) => {
            raceActive++;
            if (raceActive > racePeak) racePeak = raceActive;
            try {
              await new Promise((r) => setTimeout(r, 25));
              return await sha256File(copyPath);
            } finally {
              raceActive--;
            }
          },
        });
      },
    });
    assert.ok(racePeak >= 1 && racePeak <= 3, `FIFO semaphore peak exceeded 3: ${racePeak}`);
    assert.equal(raceActive, 0);
    rmSync(raceResult.casePath, { recursive: true, force: true });

    // CoW dual-hash failure cleanup: if source fails first while destination verify is still in flight,
    // verify() must still wait for the in-flight destination verify before returning/cleaning.
    let dstVerifyRunning = false;
    let dstVerifyFinishedBeforeReject = false;
    const cowFailSrc = join(ws.root, 'cow-dual-fail.mp4');
    const cowFailDst = join(ws.root, 'cow-dual-fail-out.mp4');
    writeFileSync(cowFailSrc, readFileSync(clipPaths[0]));
    const cowFailPrepared = await prepareSourceMaterial(cowFailSrc, cowFailDst, {
      onVerifyCopy: async () => {
        dstVerifyRunning = true;
        try {
          await new Promise((r) => setTimeout(r, 60));
          return '0'.repeat(64);
        } finally {
          dstVerifyRunning = false;
          dstVerifyFinishedBeforeReject = true;
        }
      },
    });
    // Trigger ENOENT on sourcePath while destination onVerifyCopy runs for 60ms.
    rmSync(cowFailSrc);
    await assert.rejects(cowFailPrepared.verify());
    assert.equal(dstVerifyRunning, false);
    assert.equal(dstVerifyFinishedBeforeReject, true);

    // 3. P1-B: Equal-length replacement inside .building-* right before rename() must be caught and rejected!
    await assert.rejects(
      exportCase(index, threeClipInput, {
        outputRoot,
        onBeforeRename: (tempDir) => {
          const originalCopy = join(tempDir, 'original.mp4');
          const size = readFileSync(originalCopy).length;
          writeFileSync(originalCopy, Buffer.alloc(size, 0x55));
        },
      }),
      /原片副本在导出结束前发生异常变化/,
    );
    assert.equal(readdirSync(outputRoot).some((n) => n.startsWith('.building-')), false);

    // 3b. P1-B post-rename rollback: change right after rename() (or between final pre-rename stat and rename)
    // must be caught by post-rename identity check, roll back the published directory, and throw!
    let failedCaseDir = '';
    await assert.rejects(
      exportCase(index, threeClipInput, {
        outputRoot,
        onAfterRename: (caseDir) => {
          failedCaseDir = caseDir;
          const publishedOriginal = join(caseDir, 'original.mp4');
          const size = readFileSync(publishedOriginal).length;
          writeFileSync(publishedOriginal, Buffer.alloc(size, 0x66));
        },
      }),
      /原片副本在导出结束前发生异常变化/,
    );
    assert.ok(failedCaseDir.length > 0);
    assert.equal(existsSync(failedCaseDir), false, 'post-rename check failure must delete published casePath');
    assert.equal(readdirSync(outputRoot).some((n) => n.startsWith('.building-')), false);

    // 4. P1-3 / P2-B: Swap source file AFTER initialIdentities capture (inside prepareSource callback).
    const savedClip3 = readFileSync(clipPaths[2]);
    await assert.rejects(
      exportCase(index, threeClipInput, {
        outputRoot,
        prepareSource: (sourcePath, destinationPath, opts) => {
          if (sourcePath === clipPaths[2]) {
            writeFileSync(clipPaths[2], readFileSync(clipPaths[0]));
            utimesSync(clipPaths[2], new Date(Date.now() + 3000), new Date(Date.now() + 3000));
          }
          return prepareSourceMaterial(sourcePath, destinationPath, opts);
        },
      }),
      /Source changed after scanning/,
    );
    writeFileSync(clipPaths[2], savedClip3);
    assert.equal(existsSync(overlapResult.casePath), true);
  } finally {
    index.close();
    ws.cleanup();
  }
});

void test('narrowExportRangeToUsedSources drops unused leading/trailing segments and shifts range cleanly', () => {
  const sources = [
    { id: 'v1', durationSeconds: 60 },
    { id: 'v2', durationSeconds: 60 },
    { id: 'v3', durationSeconds: 60 },
  ];

  // Range 100.5..130.5 only uses v2 and v3 -> v1 (243 MB) is dropped and range shifts by -60s.
  assert.deepEqual(
    narrowExportRangeToUsedSources(
      { startSeconds: 100.5, endSeconds: 130.5, sourceVideoIds: ['v1', 'v2', 'v3'] },
      sources,
      ['v2'],
    ),
    { startSeconds: 40.5, endSeconds: 70.5, sourceVideoIds: ['v2', 'v3'] },
  );

  // Range 70..100 wholly inside v2 -> both v1 and v3 are dropped.
  assert.deepEqual(
    narrowExportRangeToUsedSources(
      { startSeconds: 70, endSeconds: 100, sourceVideoIds: ['v1', 'v2', 'v3'] },
      sources,
      ['v2'],
    ),
    { startSeconds: 10, endSeconds: 40, sourceVideoIds: ['v2'] },
  );

  // Range 60.5..90.5 is within 2s keyframe lead buffer of v1 -> keeps v1 safely for backward keyframe alignment.
  assert.deepEqual(
    narrowExportRangeToUsedSources(
      { startSeconds: 60.5, endSeconds: 90.5, sourceVideoIds: ['v1', 'v2', 'v3'] },
      sources,
      ['v2'],
    ),
    { startSeconds: 60.5, endSeconds: 90.5, sourceVideoIds: ['v1', 'v2'] },
  );
});
