import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { exportCase } from '../lib/export/case-exporter.ts';
import { previewFrame } from '../lib/export/frame-preview.ts';
import { reconstructHistoryEvent } from '../lib/history/event.ts';
import { openHistoryPreviewOrVideoFrame } from '../lib/history/preview.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { MediaScanner } from '../lib/scanner/media-scanner.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import {
  allVideosAnchorDetector,
  allVideosAnchorId,
} from '../plugins/builtin/anchor-all-videos/index.ts';
import {
  defaultVideoAnchorOffset,
  isLockedVideoFile,
  lockedVideoAnchorDetector,
  lockedVideoAnchorId,
} from '../plugins/builtin/anchor-locked-video/index.ts';
import { photoAnchorDetector, photoAnchorId } from '../plugins/builtin/anchor-photo/index.ts';
import { offlineMaterial } from '../plugins/builtin/platform-offline/index.ts';
import { buildScanApiResponse } from '../vite/scan-events.ts';

function makeSyntheticVideo(path: string, durationSeconds = 4) {
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=navy:s=320x180:r=30:d=${durationSeconds}`,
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
    path,
  ]);
}

void test('isLockedVideoFile recognizes common dashcam emergency/locked folders and filenames', () => {
  assert.equal(isLockedVideoFile('Event/20260904_120004_00002_E_A.MP4', '20260904_120004_00002_E_A.MP4'), true);
  assert.equal(isLockedVideoFile('RO/20260904_120004F.mp4', '20260904_120004F.mp4'), true);
  assert.equal(isLockedVideoFile('Locked/REC001.mp4', 'REC001.mp4'), true);
  assert.equal(isLockedVideoFile('EMR/EV20260904-120004-0001F.mp4', 'EV20260904-120004-0001F.mp4'), true);
  assert.equal(isLockedVideoFile('SentryClips/2026-09-04_12-00-04/front.mp4', 'front.mp4'), true);
  assert.equal(isLockedVideoFile('SOS/clip.mov', 'clip.mov'), true);
  assert.equal(isLockedVideoFile('Normal/EV20260904-120004-0001F.MP4', 'EV20260904-120004-0001F.MP4'), true);
  assert.equal(isLockedVideoFile('Normal/20260904_120000_00001_N_A.MP4', '20260904_120000_00001_N_A.MP4'), false);
  assert.equal(isLockedVideoFile('Movie/NO20260904-120000-00001F.MP4', 'NO20260904-120000-00001F.MP4'), false);
});

void test('defaultVideoAnchorOffset bounds normal, fractional, and non-finite durations', () => {
  assert.equal(defaultVideoAnchorOffset(undefined), 0);
  assert.equal(defaultVideoAnchorOffset(0), 0);
  assert.equal(defaultVideoAnchorOffset(-5), 0);
  assert.equal(defaultVideoAnchorOffset(Number.NaN), 0);
  assert.equal(defaultVideoAnchorOffset(Number.POSITIVE_INFINITY), 0);
  assert.equal(defaultVideoAnchorOffset(7.333), 3.67);
  assert.equal(defaultVideoAnchorOffset(60), 15);
});

void test('event.anchor@1 built-in plugins register, support default selection, and keep historical cases working', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anchor-registry-')));
  let registry = await PluginRegistry.open({
    profile: join(root, 'profile'),
    builtins: builtinPlugins,
  });
  try {
    const anchors = registry
      .list()
      .filter((entry) => entry.manifest.provides.includes('event.anchor@1'));
    assert.deepEqual(
      anchors.map((a) => a.id).sort(),
      [allVideosAnchorId, lockedVideoAnchorId, photoAnchorId].sort(),
    );
    await registry.selectDefault('event.anchor@1', lockedVideoAnchorId);
    assert.equal(registry.defaultBindings()['event.anchor@1'], lockedVideoAnchorId);
    await registry.close();

    registry = await PluginRegistry.open({
      profile: join(root, 'profile'),
      builtins: builtinPlugins,
    });
    assert.equal(registry.defaultBindings()['event.anchor@1'], lockedVideoAnchorId);
  } finally {
    await registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('ignoring a directly selected video survives history refresh and rescan independently of its matched photo', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'video-ignore-')));
  const dbPath = join(root, 'index.sqlite');
  let index = new MediaIndex(dbPath);
  try {
    const card = join(root, 'card');
    mkdirSync(card);
    const clip = join(card, '20260904_120000_00001_N_A.MP4');
    makeSyntheticVideo(clip);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-i', clip, '-frames:v', '1', join(card, '20260904_120001.jpg')]);

    const scan = await new MediaScanner(index).scan(card);
    const [photo] = (await buildScanApiResponse(index, scan, { anchorDetector: photoAnchorDetector })).events;
    assert.ok(photo.match);
    const videoId = photo.match.video.id;
    assert.notEqual(photo.id, videoId);
    assert.throws(() => index.setEventIgnored(videoId, true), /尚未建案/);
    assert.equal(index.getHistoryCase(videoId), null);

    const selectClip = async () => {
      const files = await new MediaScanner(index).scanFiles([clip]);
      return buildScanApiResponse(index, files, { anchorDetector: allVideosAnchorDetector });
    };
    const [event] = (await selectClip()).events;
    assert.equal(event.anchorKind, 'video');
    assert.equal(event.id, videoId);
    assert.equal(event.photo.id, videoId);
    const ignored = index.caseCommand(event.id, index.workflowRevision(event.id), 'ignore-direct-video', 'ignore');
    assert.equal(ignored?.workflowState, 'ignored');
    assert.equal(index.isEventIgnored(videoId), true);
    assert.equal(index.isEventIgnored(photo.id), false);

    index.close();
    index = new MediaIndex(dbPath);
    const { rows } = index.listHistoryCases({ stage: 'ignored' });
    assert.deepEqual(rows.map(row => row.caseId), [videoId]);
    assert.equal((await reconstructHistoryEvent(index, rows[0]))?.ignored, true);
    assert.equal((await selectClip()).events[0].ignored, true);
    const restored = index.caseCommand(videoId, index.workflowRevision(videoId), 'restore-direct-video', 'restore');
    assert.equal(restored?.workflowState, 'unreviewed');
    index.caseCommand(photo.id, index.workflowRevision(photo.id), 'ignore-matched-photo', 'ignore');
    assert.equal(index.isEventIgnored(photo.id), true);
    assert.equal(index.isEventIgnored(videoId), false);
    assert.throws(() => index.setEventIgnored('missing-event-id', true), /素材不存在/);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('photo-less video-only directory works end-to-end: probe stats, locked anchor, single-file import, history reconstruction, and GPS-less offline export', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'video-only-flow-')));
  try {
    const mediaRoot = join(root, 'sd-card');
    const normalDir = join(mediaRoot, 'Normal');
    const eventDir = join(mediaRoot, 'Event');
    mkdirSync(normalDir, { recursive: true });
    mkdirSync(eventDir, { recursive: true });

    const normal1 = join(normalDir, '20260904_120000_00001_N_A.MP4');
    const locked = join(eventDir, '20260904_120004_00002_E_A.MP4');
    const normal2 = join(normalDir, '20260904_120008_00003_N_A.MP4');
    makeSyntheticVideo(normal1, 4);
    makeSyntheticVideo(locked, 4);
    makeSyntheticVideo(normal2, 4);

    const dbPath = join(root, 'index.sqlite');
    let index = new MediaIndex(dbPath);
    const scanner = new MediaScanner(index);

    const scanResult = await scanner.scan(mediaRoot);
    assert.equal(scanResult.counts.photos, 0);
    assert.equal(scanResult.counts.videos, 3);

    // Default photo anchor emits 0 events and reports video counts in anchorStats.
    const photoResp = await buildScanApiResponse(index, scanResult, {
      anchorDetector: photoAnchorDetector,
    });
    assert.equal(photoResp.events.length, 0);
    assert.deepEqual(photoResp.anchorStats, { photos: 0, lockedVideos: 1, totalVideos: 3 });
    assert.equal(index.listHistoryCases({}).total, 0);

    // Switching to locked-video anchor creates 1 history case without polluting with normal clips.
    const lockedResp = await buildScanApiResponse(index, scanResult, {
      anchorDetector: lockedVideoAnchorDetector,
    });
    assert.equal(lockedResp.events.length, 1);
    const ev = lockedResp.events[0];
    assert.equal(ev.anchorKind, 'video');
    assert.equal(ev.anchorReason, 'locked-video');
    assert.ok(ev.match);
    assert.ok(ev.sourceKey);
    assert.equal(ev.photo.streamUrl.startsWith('/api/local/frame/'), true);
    assert.equal(index.listHistoryCases({}).total, 1);

    // Rescan keeps video-anchor case available and does not mark it offline.
    const rescan = await scanner.scan(mediaRoot);
    assert.equal(rescan.counts.removed, 0);
    assert.equal(index.getHistoryCase(ev.id)?.sourceAvailable, true);

    // History event reconstruction & video thumbnail caching work.
    const row = index.getHistoryCase(ev.id)!;
    const reconstructed = await reconstructHistoryEvent(index, row);
    assert.ok(reconstructed);
    assert.equal(reconstructed.anchorKind, 'video');
    assert.ok(reconstructed.match);
    const previewFile = await openHistoryPreviewOrVideoFrame(index, ev.id, 'thumbnail', previewFrame);
    assert.equal(previewFile.mimeType, 'image/jpeg');
    assert.ok(previewFile.sizeBytes > 0);
    assert.ok(existsSync(previewFile.path));

    // Selecting all-videos anchor with selectedMediaIds imports only checked items.
    const allIds = scanResult.files.map((f) => f.id);
    const subsetResp = await buildScanApiResponse(index, scanResult, {
      anchorDetector: allVideosAnchorDetector,
      selectedMediaIds: [allIds[0]],
    });
    assert.equal(subsetResp.events.length, 1);
    assert.equal(subsetResp.events[0].id, allIds[0]);

    // GPS-less offline referral review & export work cleanly.
    index.caseCommand(ev.id, index.workflowRevision(ev.id), 'offline-transfer-1', 'transfer_offline', '无GPS记录仪测试');
    const videoFile = index.getMediaById(ev.id)!;
    const fp = index.fingerprint(videoFile);
    const confirmedDraft = {
      sourceKey: ev.sourceKey!,
      videoId: ev.id,
      videoStartTime: ev.match.video.startTime,
      videoDurationSeconds: ev.match.video.durationSeconds,
      originalPhotoTime: null,
      timeOffsetSeconds: 0,
      eventTime: ev.eventTime,
      fields: {
        plate: '沪A12345',
        road: '世纪大道',
        direction: '西',
        nearbyIntersection: '陆家嘴环路',
        violationType: '实线变道',
        violationCode: '',
      },
      dirty: { road: true },
      analysis: null,
      status: 'confirmed' as const,
      gps: {
        latitude: '',
        longitude: '',
        sourceCoordinateSystem: 'WGS-84' as const,
        source: 'manual',
        confirmed: false,
      },
      evidence: [
        { role: 'before' as const, videoId: ev.id, sourceFingerprint: fp, offsetSeconds: 0.5, manualConfirmed: true, plateReadable: false },
        { role: 'during' as const, videoId: ev.id, sourceFingerprint: fp, offsetSeconds: 1.5, manualConfirmed: true, plateReadable: true },
        { role: 'after' as const, videoId: ev.id, sourceFingerprint: fp, offsetSeconds: 2.5, manualConfirmed: true, plateReadable: false },
      ],
    };
    const saved = index.saveReview(ev.id, 0, confirmedDraft);
    const exportRoot = join(root, 'exports');
    const exported = await exportCase(
      index,
      {
        photoId: ev.id,
        videoId: ev.id,
        eventTime: ev.eventTime,
        originalPhotoTime: null,
        eventOffsetSeconds: ev.match.eventOffsetSeconds,
        videoDurationSeconds: ev.match.video.durationSeconds,
        evidence: saved.draft.evidence,
        ...saved.draft.fields,
      },
      { outputRoot: exportRoot, material: offlineMaterial },
    );
    assert.ok(existsSync(join(exported.casePath, 'upload.mp4')));
    assert.ok(existsSync(join(exported.casePath, '01_before.jpg')));
    assert.ok(existsSync(join(exported.casePath, '02_during.jpg')));
    assert.ok(existsSync(join(exported.casePath, '03_after.jpg')));
    assert.ok(existsSync(join(exported.casePath, '举报信息.txt')));
    const meta = JSON.parse(readFileSync(join(exported.casePath, 'metadata.json'), 'utf8')) as {
      event: { gps: unknown; gpsForMap: unknown };
    };
    assert.equal(meta.event.gps, null);
    assert.equal(meta.event.gpsForMap, null);

    // Direct single-file scanFiles indexes without pruning sibling directory files.
    const singleDir = join(root, 'single-clips');
    mkdirSync(singleDir);
    const singleClip = join(singleDir, '20260905_090000_F.MP4');
    const otherClip = join(singleDir, '20260905_090100_F.MP4');
    makeSyntheticVideo(singleClip, 3);
    makeSyntheticVideo(otherClip, 3);
    const singleScan = await scanner.scanFiles([singleClip]);
    assert.equal(singleScan.counts.videos, 1);
    const secondSingle = await scanner.scanFiles([otherClip]);
    assert.equal(secondSingle.counts.removed, 0);
    assert.equal(index.listMediaByRoot(singleDir).length, 2);

    index.close();
    index = new MediaIndex(dbPath);
    assert.equal(index.getHistoryCase(ev.id)?.caseId, ev.id);
    index.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
