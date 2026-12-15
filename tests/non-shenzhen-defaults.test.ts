import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { defaultOfflineReporterSettings } from '../lib/export/case-summary.ts';
import {
  quickProbeMediaStats,
  readOnboardingState,
  saveOnboardingState,
  selectAnchorProvider,
} from '../lib/onboarding/probe.ts';
import { reviewIssues } from '../lib/review/readiness.ts';
import { plateCandidates } from '../lib/recognition/event-analyzer.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { amapGeoProvider, amapPluginId } from '../plugins/builtin/geo-amap/index.ts';
import { lockedVideoAnchorId } from '../plugins/builtin/anchor-locked-video/index.ts';
import { photoAnchorId } from '../plugins/builtin/anchor-photo/index.ts';

void test('amap defaults to nationwide search without Shenzhen citylock', async () => {
  const seenUrls: URL[] = [];
  const provider = amapGeoProvider('synthetic-key', {}, async (input) => {
    seenUrls.push(input as URL);
    return Response.json({
      status: '1',
      pois: [{ id: 'sh-1', name: '世纪大道', location: '121.5,31.2', pname: '上海市', cityname: '上海市', adname: '浦东新区', address: '陆家嘴' }],
    });
  });
  const res = await provider.placeSearch!({ query: '世纪大道' });
  assert.equal(res.length, 1);
  assert.equal(seenUrls[0].searchParams.get('city'), null);
  assert.equal(seenUrls[0].searchParams.get('citylimit'), null);

  const cityRestricted = amapGeoProvider('synthetic-key', { city: '310000', citylimit: true }, async (input) => {
    seenUrls.push(input as URL);
    return Response.json({ status: '1', pois: [] });
  });
  await cityRestricted.placeSearch!({ query: '世纪大道' });
  assert.equal(seenUrls[1].searchParams.get('city'), '310000');
  assert.equal(seenUrls[1].searchParams.get('citylimit'), 'true');
});

void test('plate prefix inference never hardcodes 粤B and follows configured regional prefix', () => {
  const obsB = [{ text: 'Ｂ·Ｏ１２３４', confidence: 0.95, box: { x: 0.2, y: 0.3, width: 0.1, height: 0.03 } }];
  assert.deepEqual(plateCandidates([{ path: 'f', observations: obsB }], new Map([['f', 1]]), new Map()), []);

  const obsSh = [{ text: 'Ａ·１２３４５', confidence: 0.95, box: { x: 0.2, y: 0.3, width: 0.1, height: 0.03 } }];
  const shPlates = plateCandidates([{ path: 'f', observations: obsSh }], new Map([['f', 1]]), new Map(), '沪A');
  assert.equal(shPlates.length, 1);
  assert.equal(shPlates[0].text, '沪A·12345');
  assert.equal(shPlates[0].inferredPrefix, true);
});

void test('offline reporter settings default to neutral non-Shenzhen region and reviewIssues allows GPS-less offline export', () => {
  assert.equal(defaultOfflineReporterSettings.region, 'other');
  assert.equal(defaultOfflineReporterSettings.channel, '12345 政务服务便民热线');

  const baseInput = {
    stale: false,
    fields: { plate: '沪A12345', road: '世纪大道', violationType: '加塞' },
    gps: { latitude: '', longitude: '', sourceCoordinateSystem: 'WGS-84' as const, source: 'manual', confirmed: false },
    frames: [
      { role: 'before' as const, videoId: 'v1', sourceFingerprint: 'fp', offsetSeconds: 1, manualConfirmed: true, plateReadable: false },
      { role: 'during' as const, videoId: 'v1', sourceFingerprint: 'fp', offsetSeconds: 2, manualConfirmed: true, plateReadable: true },
      { role: 'after' as const, videoId: 'v1', sourceFingerprint: 'fp', offsetSeconds: 3, manualConfirmed: true, plateReadable: false },
    ],
    videos: [{ id: 'v1', fingerprint: 'fp', startTime: '2026-09-04T04:00:00Z', durationSeconds: 10 }],
    eventTime: '2026-09-04T04:00:02Z',
    videoStartTime: '2026-09-04T04:00:00Z',
    videoDurationSeconds: 10,
  };
  assert.equal(reviewIssues({ ...baseInput, requireGps: true }).some((i) => i.id === 'review-location'), true);
  assert.equal(reviewIssues({ ...baseInput, offline: true }).some((i) => i.id === 'review-location'), false);
  assert.equal(reviewIssues({ ...baseInput, requireGps: false }).some((i) => i.id === 'review-location'), false);
});

void test('onboarding settings state prompts only on empty library, syncs defaults, and quickProbeMediaStats reports anchor choices', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'onboarding-state-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const plugins = await PluginRegistry.open({ profile: join(root, 'profile'), builtins: builtinPlugins });

  try {
    // 1. Empty library -> shouldPrompt is true
    const data1 = readOnboardingState(index, plugins);
    assert.equal(data1.shouldPrompt, true);
    assert.equal(data1.totalCases, 0);
    assert.equal(data1.settings.region, 'other');

    // 2. Saving onboarding synchronizes anchor default & amap city config
    const savedSz = await saveOnboardingState(
      index,
      {
        completed: true,
        devicePreset: 'generic',
        anchorPluginId: lockedVideoAnchorId,
        region: 'shenzhen',
        cityCode: '440300',
        platePrefix: '粤B',
      },
      plugins,
    );
    assert.equal(savedSz.shouldPrompt, false);
    assert.equal(savedSz.settings.completed, true);
    assert.equal(savedSz.settings.platePrefix, '粤B');
    assert.equal(plugins.defaultBindings()['event.anchor@1'], lockedVideoAnchorId);
    const amapConfig = plugins.list().find((p) => p.id === amapPluginId)?.config;
    assert.equal(amapConfig?.city, '440300');
    assert.equal(amapConfig?.citylimit, true);

    // 3. Switching back to nationwide clears amap city filter
    await saveOnboardingState(
      index,
      {
        completed: true,
        devicePreset: 'vantrue',
        anchorPluginId: photoAnchorId,
        region: 'other',
        cityCode: '',
        platePrefix: '沪A',
      },
      plugins,
    );
    const amapNationwide = plugins.list().find((p) => p.id === amapPluginId)?.config;
    assert.equal(amapNationwide?.city, '');
    assert.equal(amapNationwide?.citylimit, false);

    // 4. quickProbeMediaStats returns video counts and selectAnchorProvider returns all 3 anchor choices
    const mediaDir = join(root, 'camera');
    mkdirSync(join(mediaDir, 'RO'), { recursive: true });
    mkdirSync(join(mediaDir, 'Normal'), { recursive: true });
    writeFileSync(join(mediaDir, 'RO', '20260904_120000F.mp4'), 'video');
    writeFileSync(join(mediaDir, 'Normal', '20260904_120100F.mp4'), 'video');
    const probe = await quickProbeMediaStats(mediaDir);
    assert.deepEqual(probe.stats, { photos: 0, lockedVideos: 1, totalVideos: 2 });
    assert.equal(probe.videos.filter((v) => v.locked).length, 1);

    await plugins.use(async (snapshot) => {
      const { anchor, choices } = selectAnchorProvider(snapshot, plugins.defaultBindings()['event.anchor@1'], undefined, false);
      assert.equal(choices.length, 3);
      assert.equal(anchor?.ref.id, photoAnchorId);
    });

    // 5. Legacy user with existing cases never gets auto-prompted even if completed=false
    const scanId = index.beginScan(mediaDir);
    const legacyPhoto = join(mediaDir, '20260904_120000.jpg');
    writeFileSync(legacyPhoto, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    index.upsertMediaFile({
      path: legacyPhoto,
      rootPath: mediaDir,
      relativePath: '20260904_120000.jpg',
      name: '20260904_120000.jpg',
      extension: 'jpg',
      kind: 'photo',
      mimeType: 'image/jpeg',
      size: 4,
      mtimeMs: Date.now(),
      scanId,
    });
    index.setPreference(
      'onboardingSettings.v1',
      JSON.stringify({ completed: false, devicePreset: 'vantrue', anchorPluginId: photoAnchorId, region: 'other', cityCode: '', platePrefix: '' }),
    );
    const legacyData = readOnboardingState(index, plugins);
    assert.equal(legacyData.totalCases, 1);
    assert.equal(legacyData.shouldPrompt, false);
  } finally {
    await plugins.close();
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});
