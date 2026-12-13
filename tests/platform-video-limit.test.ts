import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { exportCase, neutralPlatformMaterial } from '../lib/export/case-exporter.ts';
import { makeRangeVideo } from '../lib/export/range-video.ts';
import {
  formatVideoLimitMb,
  MAX_ALLOWED_VIDEO_BUDGET_BYTES,
  suggestBudgetAwareRange,
  UPLOAD_TARGET_BYTES,
} from '../lib/export/upload-budget.ts';
import { planUpload } from '../lib/export/upload-plan.ts';
import { type DesktopPluginManifest, emptyConfig } from '../lib/plugins/contracts.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { signedHelperDefinition } from '../lib/plugins/signed-helper.ts';
import { evidenceRoles } from '../lib/review/evidence.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { offlineMaterial } from '../plugins/builtin/platform-offline/index.ts';

async function tempWorkspace(prefix: string) {
  const base = resolve('tmp/mygo-platform-limit');
  process.env.LOCAL_OCR_CACHE_DIR ??= join(base, 'ocr-cache');
  process.env.LOCAL_MEDIA_CACHE_DIR ??= join(base, 'media-cache');
  await mkdir(base, { recursive: true });
  return realpath(await mkdtemp(join(base, prefix)));
}

void test('offline and neutral platform materials have no 150 MB cap while budget helpers remain configurable', () => {
  assert.equal(UPLOAD_TARGET_BYTES, 150_000_000);
  assert.equal(offlineMaterial.maxBytes, null);
  assert.equal(offlineMaterial.coordinates, 'WGS-84');
  assert.equal(neutralPlatformMaterial.maxBytes, null);
  assert.equal(neutralPlatformMaterial.coordinates, 'WGS-84');
  assert.equal(formatVideoLimitMb(150_000_000), '150 MB');
  assert.equal(formatVideoLimitMb(20_000_000), '20 MB');

  const largeSegments = [{ offset: 0, durationSeconds: 60, sizeBytes: 400_000_000 }];
  const unbounded = suggestBudgetAwareRange(60, [25, 26, 27], largeSegments, null);
  assert.equal(unbounded.status, 'original-copy');
  assert.ok(unbounded.estimatedBytes > 150_000_000);
  assert.ok(unbounded.range.endSeconds - unbounded.range.startSeconds >= 30);

  // Larger regional quotas above 150 MB are no longer rejected by planUpload.
  const largerPlan = planUpload(20, 1920, 1080, 200_000_000, 0);
  assert.ok(largerPlan.targetVideoBitrate > 0);
  assert.ok(200_000_000 <= MAX_ALLOWED_VIDEO_BUDGET_BYTES);
});

void test('local regional platform plugin can define independent video cap, disable/uninstall cleanly and fall back without 150 MB', async () => {
  const root = await tempWorkspace('plugin-lifecycle-');
  const registry = await PluginRegistry.open({ profile: join(root, 'profile'), builtins: builtinPlugins, platform: 'darwin' });
  try {
    const pluginDir = join(root, 'demo-city');
    await mkdir(pluginDir);
    const manifest: DesktopPluginManifest = {
      id: 'local.platform.demo-city',
      name: '示例城市交管平台',
      version: '1.0.0',
      description: '示例城市渠道 · 上限 20 MB · WGS-84',
      hostApi: '^1.0',
      runtime: 'quickjs-wasm',
      provides: ['platform.material@1'],
      defaultPriority: 5,
      configSchema: emptyConfig,
      entry: 'index.js',
      materialSpec: {
        channel: 'demo-city',
        requireReadablePlate: true,
        maxBytes: 20_000_000,
        maxFps: 30,
        codecs: ['h264', 'hevc'],
        coordinates: 'WGS-84',
      },
    };
    await writeFile(join(pluginDir, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(join(pluginDir, 'index.js'), 'module.exports = {};');

    const preview = await registry.preview(pluginDir);
    assert.equal(preview.manifest.materialSpec?.maxBytes, 20_000_000);
    await registry.install(pluginDir, preview.contentHash);
    await registry.update(manifest.id, { enabled: true });

    const listed = registry.list().find((entry) => entry.id === manifest.id);
    assert.equal(listed?.status, 'active');
    assert.equal(listed?.platformPolicy?.maxBytes, 20_000_000);

    await registry.use(async (snapshot) => {
      const providers = snapshot.providers('platform.material@1');
      const custom = providers.find((item) => item.ref.id === manifest.id);
      assert.equal(custom?.capability.channel, 'demo-city');
      assert.equal(custom?.capability.maxBytes, 20_000_000);
      assert.equal(custom?.capability.coordinates, 'WGS-84');
      assert.match(
        custom!.capability.renderReport({
          eventTime: '2026-12-06T01:00:00Z',
          timeZone: 'Asia/Shanghai',
          road: '深南大道',
          plate: '粤B12345',
          violation: '实线变道',
          upload: { file: 'upload.mp4', actualSizeBytes: 1_200_000, durationSeconds: 5, muteAudio: true, hasAudio: false },
        }),
        /粤B12345/,
      );
    });

    // Disable and uninstall Demo City: only fixed offline remains.
    await registry.update(manifest.id, { enabled: false });
    await registry.uninstall(manifest.id);

    assert.equal(registry.list().some((entry) => entry.id === manifest.id), false);
    const remainingChannels = await registry.use((snapshot) =>
      snapshot.providers('platform.material@1').map((entry) => entry.capability.channel),
    );
    assert.deepEqual(remainingChannels, ['offline']);
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('makeRangeVideo enforces arbitrary platform maxBytes and permits unbounded local export when maxBytes is null', async () => {
  const root = await tempWorkspace('range-limit-');
  try {
    const source = join(root, 'source.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4',
      '-c:v', 'libx264', '-b:v', '4M', '-minrate', '4M', '-maxrate', '4M', '-bufsize', '2M', '-pix_fmt', 'yuv420p',
      source,
    ]);
    const sourceBytes = (await stat(source)).size;
    assert.ok(sourceBytes > 1_500_000, `expected sourceBytes > 1_500_000, got ${sourceBytes}`);

    // Custom tight platform budget above planUpload's minimum bitrate floor for 640x360.
    const smallLimit = 1_200_000;
    const boundedOut = join(root, 'bounded.mp4');
    const bounded = await makeRangeVideo('ffmpeg', source, boundedOut, { startSeconds: 0, endSeconds: 4 }, true, {
      targetBytes: smallLimit,
      hardLimitBytes: smallLimit,
      requiredOffsets: [1.5, 2.0, 2.2],
      qualityOffsets: [1.5, 2.0, 2.2],
    });
    assert.ok((await stat(boundedOut)).size < smallLimit);
    assert.equal(bounded.hardLimitBytes, smallLimit);

    // Null budget (neutral/offline/unknown fallback) preserves packets without 150 MB cap assumptions.
    const unboundedOut = join(root, 'unbounded.mp4');
    const unbounded = await makeRangeVideo('ffmpeg', source, unboundedOut, { startSeconds: 0, endSeconds: 4 }, true, {
      targetBytes: null,
      hardLimitBytes: null,
      requiredOffsets: [1.5, 2.0, 2.5],
      qualityOffsets: [1.5, 2.0, 2.5],
    });
    assert.equal(unbounded.targetBytes, null);
    assert.equal(unbounded.hardLimitBytes, null);
    assert.equal(unbounded.encodingMode, 'selected-range-copy');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('exportCase without custom material falls back to neutral policy and signed plugin rejects >=maxBytes locally', async () => {
  const root = await tempWorkspace('neutral-fallback-');
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const videoPath = join(root, '20261206_090000_N_F.mp4');
    const photoPath = join(root, '20261206_090002.jpg');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath,
    ]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', videoPath, '-frames:v', '1', photoPath]);

    const scanId = index.beginScan(root);
    const [videoStat, photoStat] = await Promise.all([stat(videoPath), stat(photoPath)]);
    const video = index.upsertMediaFile({
      path: videoPath, rootPath: root, relativePath: '20261206_090000_N_F.mp4',
      name: '20261206_090000_N_F.mp4', extension: 'mp4', kind: 'video', mimeType: 'video/mp4',
      size: videoStat.size, mtimeMs: videoStat.mtimeMs, scanId,
    }).file;
    const photo = index.upsertMediaFile({
      path: photoPath, rootPath: root, relativePath: '20261206_090002.jpg',
      name: '20261206_090002.jpg', extension: 'jpg', kind: 'photo', mimeType: 'image/jpeg',
      size: photoStat.size, mtimeMs: photoStat.mtimeMs, scanId,
    }).file;
    const videoFp = index.fingerprint(video);
    const manualClockFixture = {
      revision: 'neutral-clock',
      sourceFingerprint: videoFp,
      confirmedAt: '2026-12-06T01:00:00.000Z',
      frameTime: '2026-12-06T01:00:01.000Z',
      frameOffsetSeconds: 1,
      startTime: '2026-12-06T01:00:00.000Z',
    };
    index.setMediaMetadata(video.id, {
      capturedAt: '2026-12-06T01:00:00.000Z',
      durationMs: 4000,
      timestampSource: 'manual',
      manualClock: manualClockFixture,
    });
    index.finishScan({
      scanId, rootPath: root, status: 'complete',
      discovered: 2, inserted: 2, updated: 0, unchanged: 0, pruneMissing: true,
    });

    const draft: ReviewDraft = {
      sourceKey: index.reviewSourceKey(photo.id, video.id, 0),
      videoId: video.id,
      videoStartTime: '2026-12-06T01:00:00.000Z',
      videoDurationSeconds: 4,
      originalPhotoTime: '2026-12-06T01:00:02.000Z',
      timeOffsetSeconds: 0,
      eventTime: '2026-12-06T01:00:02.000Z',
      fields: { plate: '京A12345', road: '演示路段', direction: '北', nearbyIntersection: '演示路口', violationType: '实线变道', violationCode: '' },
      dirty: { road: true },
      analysis: null,
      status: 'confirmed',
      gps: { source: 'manual', confirmed: true, sourceCoordinateSystem: 'WGS-84', latitude: '39.9087', longitude: '116.3975' },
      evidence: evidenceRoles.map((role, idx) => ({
        role, videoId: video.id, sourceFingerprint: videoFp, offsetSeconds: idx + 0.5,
        manualConfirmed: true, plateReadable: role === 'during',
      })),
    };
    const review = index.saveReview(photo.id, 0, draft);

    // No material specified -> must use neutral local rule without 150 MB cap.
    const exported = await exportCase(index, {
      photoId: photo.id, videoId: video.id, ...draft.fields, eventTime: draft.eventTime,
      eventOffsetSeconds: 2, videoDurationSeconds: 4, gps: { latitude: 39.9087, longitude: 116.3975 },
      evidence: draft.evidence,
    }, { outputRoot: join(root, 'exports') });
    const meta = JSON.parse(await readFile(join(exported.casePath, 'metadata.json'), 'utf8'));
    assert.equal(meta.reportingChannel, 'local');
    assert.ok(exported.warnings.some((line) => line.includes('未限制视频体积')));
    assert.ok(!exported.warnings.some((line) => line.includes('150 MB')));

    // Verify signed plugin transport adapter enforces manifest.materialSpec.maxBytes before spawning helper or hitting network.
    const exportRowDir = exported.casePath;
    const oversizePayload = Buffer.alloc(150_000_000);
    await writeFile(join(exportRowDir, 'upload.mp4'), oversizePayload);
    const oversizeSha256 = createHash('sha256').update(oversizePayload).digest('hex');
    index.recordReviewExport(photo.id, review.revision, {
      ...exported,
      uploadSha256: oversizeSha256,
    });
    const signedPlugin = signedHelperDefinition({
      manifest: {
        id: 'test.signed.capped-platform',
        name: '示例限额平台',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'trusted-signed',
        provides: ['platform.material@1', 'platform.transport@1'],
        configSchema: emptyConfig,
        binary: { 'darwin-arm64': 'bin/helper' },
        materialSpec: {
          channel: 'capped-demo',
          requireReadablePlate: true,
          maxBytes: 150_000_000,
          maxFps: 30,
          codecs: ['h264', 'hevc'],
          coordinates: 'GCJ-02',
        },
      },
      binaryPath: join(root, 'non-existent-helper-should-not-spawn'),
      getLicenseToken: () => 'mock-token',
      getDeviceHash: () => 'mock-device',
    });
    const activation = await signedPlugin.apply({
      config: {},
      configHash: '0',
      ref: { id: 'test.signed.capped-platform', version: '1.0.0', contentHash: '0', name: '示例限额平台' },
      secret: () => undefined,
    });
    const transport = activation.extensions['platform.transport@1']!;
    const client = transport.client({
      token: '0'.repeat(32),
      name: 'mock',
      mobile: '13800000000',
      id_card: '1',
      wechat_unionid: 'u',
      wechat_openid: 'o',
      wechat_mini_openid: 'm',
      is_real_name: 1,
      queryToken: 'q',
    });
    await assert.rejects(
      transport.upload(index, {
        id: 'job-1', action: 'submit', caseId: photo.id, exportId: exported.caseId, fingerprint: oversizeSha256,
        plate: '京A12345', carType: '01', type: 4, eventTime: draft.eventTime,
        state: 'uploading', progress: 0, message: '', createdAt: '', updatedAt: '',
      }, draft, client, () => {}),
      /超过示例限额平台 150 MB 上限/,
    );
  } finally {
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});
