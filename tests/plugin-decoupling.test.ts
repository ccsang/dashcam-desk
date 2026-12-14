import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer as createHttpsServer } from 'node:https';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { emptyConfig, type DesktopPluginManifest, type PluginDefinition } from '../lib/plugins/contracts.ts';
import { GeoRouter } from '../lib/plugins/geo-router.ts';
import { PlateRecognitionCoordinator } from '../lib/plugins/plate-coordinator.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { resolveSourceForCase } from '../lib/plugins/source-router.ts';
import { reconstructHistoryEvent } from '../lib/history/event.ts';
import { exportCase } from '../lib/export/case-exporter.ts';
import { probeUpload } from '../lib/export/upload-video.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { scanMediaDirectory } from '../lib/scanner/media-scanner.ts';
import { buildScanApiResponse } from '../vite/scan-events.ts';
import { evidenceRoles } from '../lib/review/evidence.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { localSubmissionAdapter, SubmissionQueue } from '../lib/submission/queue.ts';
import { SubmissionError } from '../lib/submission/types.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { createAmapPlugin } from '../plugins/builtin/geo-amap/index.ts';

async function tempRoot() {
  const base = resolve('tmp/mygo-plugins');
  await mkdir(base, { recursive: true });
  return realpath(await mkdtemp(join(base, 'decouple-')));
}

async function generateTls(dir: string) {
  const caKey = join(dir, 'ca.key');
  const caCert = join(dir, 'ca.crt');
  const srvKey = join(dir, 'srv.key');
  const srvCsr = join(dir, 'srv.csr');
  const srvCert = join(dir, 'srv.crt');
  const ext = join(dir, 'ext.cnf');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '2', '-subj', '/CN=MyGo Geo Test CA'], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', srvKey, '-out', srvCsr, '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  await writeFile(ext, 'subjectAltName=IP:127.0.0.1,DNS:localhost\n');
  execFileSync('openssl', ['x509', '-req', '-in', srvCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-out', srvCert, '-days', '2', '-extfile', ext], { stdio: 'ignore' });
  return { ca: await readFile(caCert), key: await readFile(srvKey), cert: await readFile(srvCert) };
}

void test('AC-1 & AC-4: platform material A/B switching updates video size, fps, duration, BD-09 coords, and disabling behaves predictably', async () => {
  const root = await tempRoot();
  const profile = join(root, 'profile');
  const mediaDir = join(root, 'media');
  await mkdir(mediaDir, { recursive: true });
  const videoPath = join(mediaDir, '20261203_120000.mp4');
  const photoPath = join(mediaDir, '20261203_120005.jpg');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath]);
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', videoPath, '-frames:v', '1', photoPath]);

  const index = new MediaIndex(join(root, 'v7.sqlite'));
  const cityAMaterialId = 'test.platform.citya';
  const cityATransportId = 'test.transport.citya';
  const testPlatformAPlugins: PluginDefinition[] = [
    {
      manifest: {
        id: cityAMaterialId,
        name: 'A 市平台规则',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'builtin',
        defaultPriority: 5,
        provides: ['platform.material@1'],
        configSchema: emptyConfig,
        materialSpec: {
          channel: 'citya',
          requireReadablePlate: true,
          maxBytes: 150_000_000,
          maxFps: 30,
          codecs: ['h264', 'hevc'],
          coordinates: 'GCJ-02',
        },
      },
      apply() {
        return {
          extensions: {
            'platform.material@1': {
              channel: 'citya',
              requireReadablePlate: true,
              evidenceRoles: ['before', 'during', 'after'],
              maxBytes: 150_000_000,
              maxFps: 30,
              codecs: ['h264', 'hevc'],
              coordinates: 'GCJ-02',
              renderReport: (summary) => `${summary.plate} ${summary.road}\n`,
            },
          },
        };
      },
    },
    {
      manifest: {
        id: cityATransportId,
        name: 'A 市上传渠道',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'builtin',
        requires: { [cityAMaterialId]: '^1.0' },
        provides: ['platform.transport@1'],
        configSchema: emptyConfig,
      },
      apply() {
        return {
          extensions: {
            'platform.transport@1': {
              materialId: cityAMaterialId,
              displayName: 'A 市上传渠道',
              channel: 'citya',
              maxBytes: 150_000_000,
              profileNamespace: cityATransportId,
              client: (session) => ({
                session,
                async post() { return { data: { rows: [], total: 0 } }; },
              }),
              upload: async () => { throw new SubmissionError('failed', 'mock upload'); },
            },
          },
        };
      },
    },
  ];
  const registry = await PluginRegistry.open({ profile, builtins: [...builtinPlugins, ...testPlatformAPlugins], platform: 'darwin' });
  let queue: SubmissionQueue | undefined;
  try {
    // Install external Platform B (maxBytes=20MB, maxFps=24, maxDurationSeconds=6, BD-09)
    const platformBDir = join(root, 'platform-b');
    await mkdir(platformBDir);
    const manifestB: DesktopPluginManifest = {
      id: 'local.platform.cityb',
      name: 'B 市交通平台',
      version: '1.0.0',
      hostApi: '^1.0',
      runtime: 'quickjs-wasm',
      provides: ['platform.material@1'],
      entry: 'index.js',
      configSchema: { type: 'object', properties: {}, additionalProperties: false },
      materialSpec: {
        channel: 'cityb',
        requireReadablePlate: true,
        maxBytes: 20_000_000,
        maxFps: 24,
        maxDurationSeconds: 6,
        codecs: ['h264'],
        coordinates: 'BD-09',
        reportFooter: '渠道：B市交通平台',
      },
    };
    await writeFile(join(platformBDir, 'manifest.json'), JSON.stringify(manifestB));
    await writeFile(join(platformBDir, 'index.js'), 'module.exports = {};');
    const previewB = await registry.preview(platformBDir);
    await registry.install(platformBDir, previewB.contentHash);
    await registry.update(manifestB.id, { enabled: true });

    const scan = await buildScanApiResponse(index, await scanMediaDirectory(index, mediaDir));
    const event = scan.events[0];
    const video = event.match!.video;
    const draft: ReviewDraft = {
      sourceKey: event.sourceKey!,
      videoId: video.id,
      videoStartTime: video.startTime,
      videoDurationSeconds: video.durationSeconds,
      originalPhotoTime: event.originalPhotoTime,
      timeOffsetSeconds: 0,
      eventTime: event.eventTime,
      fields: {
        plate: '京A12345',
        road: '测试道路',
        direction: '东',
        nearbyIntersection: '测试路口',
        violationType: '压实线',
        violationCode: '1117',
      },
      dirty: { road: true },
      analysis: null,
      status: 'confirmed',
      gps: { source: 'manual', confirmed: true, sourceCoordinateSystem: 'WGS-84', latitude: '22.61', longitude: '113.91' },
      evidence: evidenceRoles.map((role, i) => ({
        role,
        videoId: video.id,
        sourceFingerprint: video.fingerprint,
        offsetSeconds: 4 + i,
        manualConfirmed: true,
        plateReadable: role === 'during',
      })),
    };
    index.saveReview(event.id, 0, draft);

    // Export under Platform A
    const expA = await registry.use(async snapshot => {
      const matA = snapshot.providers('platform.material@1').find(p => p.ref.id === cityAMaterialId)!;
      return exportCase(index, {
        photoId: event.id,
        videoId: video.id,
        ...draft.fields,
        eventTime: draft.eventTime,
        eventOffsetSeconds: 5,
        videoDurationSeconds: video.durationSeconds,
        gps: { latitude: 22.61, longitude: 113.91 },
        evidence: draft.evidence,
      }, { outputRoot: join(root, 'exports-a'), material: matA.capability, plugins: { material: matA.ref } });
    });
    const metaA = JSON.parse(await readFile(join(expA.casePath, 'metadata.json'), 'utf8'));
    assert.equal(metaA.reportingChannel, 'citya');
    assert.equal(metaA.event.platformCoordinateSystem, 'GCJ-02');
    assert.equal(metaA.plugins.material.id, cityAMaterialId);

    // Switch default to Platform B & export same case without altering user fields
    await registry.selectDefault('platform.material@1', manifestB.id);
    assert.equal(registry.defaultBindings()['platform.material@1'], manifestB.id);
    const expB = await registry.use(async snapshot => {
      const defId = registry.defaultBindings()['platform.material@1']!;
      const matB = snapshot.providers('platform.material@1').find(p => p.ref.id === defId)!;
      return exportCase(index, {
        photoId: event.id,
        videoId: video.id,
        ...draft.fields,
        eventTime: draft.eventTime,
        eventOffsetSeconds: 5,
        videoDurationSeconds: video.durationSeconds,
        gps: { latitude: 22.61, longitude: 113.91 },
        evidence: draft.evidence,
      }, { outputRoot: join(root, 'exports-b'), material: matB.capability, plugins: { material: matB.ref } });
    });
    const metaB = JSON.parse(await readFile(join(expB.casePath, 'metadata.json'), 'utf8'));
    const probeB = await probeUpload(join(expB.casePath, 'upload.mp4'));
    assert.equal(metaB.reportingChannel, 'cityb');
    assert.equal(metaB.event.platformCoordinateSystem, 'BD-09');
    assert.notDeepEqual(metaB.event.gpsForPlatform, metaA.event.gpsForPlatform);
    assert.equal(metaB.plugins.material.id, manifestB.id);
    assert.ok(expB.uploadBytes <= 20_000_000);
    assert.ok(Math.abs(probeB.frameRate - 24) < 0.05, `expected 24fps, got ${probeB.frameRate}`);
    assert.ok(probeB.durationSeconds <= 6.25, `expected <=6s, got ${probeB.durationSeconds}`);

    // AC-4: disabling cityA material cascades pending to transport & rejects new submissions
    await registry.update(cityAMaterialId, { enabled: false });
    assert.equal(registry.list().find(p => p.id === cityATransportId)?.status, 'pending');
    queue = new SubmissionQueue(index, localSubmissionAdapter(index, async () => expA.caseId), fetch, null, undefined, undefined, () => {
      const { snapshot, release } = registry.capture();
      const t = snapshot.providers('platform.transport@1')[0];
      if (!t) { release(); return undefined; }
      return { adapter: t.capability, release };
    });
    queue.setSession({
      token: '0'.repeat(32), name: 'mock', mobile: 'mock', id_card: 'mock',
      wechat_unionid: 'mock', wechat_openid: '', wechat_mini_openid: 'mock',
      is_real_name: 0, queryToken: 'mock',
    });
    assert.throws(() => queue!.enqueue([event.id], 'submit', '01'), /停用/);
  } finally {
    queue?.stop();
    index.close();
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('AC-2, AC-3 & AC-4: geo A/B switch, secretBindings host injection & redaction, independent plate config, and lease-safe uninstall', async () => {
  const root = await tempRoot();
  const tls = await generateTls(root);
  let failGeoB = false;
  const seenHeaders: string[] = [];

  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'https://127.0.0.1');
    const auth = req.headers['x-geo-b-key'];
    seenHeaders.push(String(auth ?? ''));
    if (failGeoB) {
      res.writeHead(500).end('err');
      return;
    }
    if (reqUrl.pathname === '/search') {
      res.writeHead(200, { 'content-type': 'application/json' });
      // Intentionally echo secret to verify hostTransport redacts it before sandbox sees response
      res.end(JSON.stringify([{ id: 'b1', name: `B地标-${String(auth)}`, address: 'B路1号', location: { latitude: 22.55, longitude: 114.05 } }]));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      province: '广东省',
      city: '深圳市',
      district: '南山区',
      road: 'B插件大道',
      formattedAddress: '深圳市南山区B插件大道',
      confidence: 0.91,
      roads: [{ name: 'B插件大道', distanceMeters: 8 }],
      intersections: [{ name: 'B插件大道与科技路', distanceMeters: 30 }],
      pois: [{ name: 'B大厦', distanceMeters: 18 }],
    }));
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;

  const geoBDir = join(root, 'geo-b');
  await mkdir(geoBDir);
  const geoBManifest: DesktopPluginManifest = {
    id: 'local.geo.cityb',
    name: '第三方地图 B',
    version: '1.0.0',
    hostApi: '^1.0',
    runtime: 'quickjs-wasm',
    provides: ['geo.provider@1'],
    capabilities: ['place-search', 'reverse-geocode'],
    coordinateSystem: 'GCJ-02',
    allowedOrigins: [origin],
    secretSlots: [{ key: 'geo_b_key', label: '地图 B 密钥', required: true }],
    secretBindings: [{ slot: 'geo_b_key', origin, in: 'header', name: 'X-Geo-B-Key', prefix: 'Token ' }],
    entry: 'index.js',
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { city: { type: 'string', title: '城市编码', default: '310000' } },
    },
  };
  await writeFile(join(geoBDir, 'manifest.json'), JSON.stringify(geoBManifest));
  await writeFile(join(geoBDir, 'index.js'), `
    module.exports = {
      async placeSearch(input, config, host) {
        const res = await host.request({ url: '${origin}/search?city=' + encodeURIComponent(config.city) + '&q=' + encodeURIComponent(input.query) });
        return JSON.parse(res.body);
      },
      async reverseGeocode(input, config, host) {
        const res = await host.request({ url: '${origin}/regeo?city=' + encodeURIComponent(config.city) });
        return JSON.parse(res.body);
      }
    };
  `);

  const amap = createAmapPlugin(async request => {
    const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
    if (url.pathname.endsWith('/text')) return Response.json({ status: '1', pois: [{ name: '高德地标', location: '113.9,22.6' }] });
    return Response.json({ status: '1', regeocode: { formatted_address: '高德道路', roads: [{ name: '高德路', distance: '12' }] } });
  });
  const apple = builtinPlugins.find(p => p.manifest.id === 'builtin.geo.apple')!;
  const appleMock: PluginDefinition = {
    ...apple,
    apply: () => ({ extensions: { 'geo.provider@1': {
      async reverseGeocode() {
        return { province: '系统省', city: '系统市', district: '', road: 'Apple回退路', nearbyIntersection: '', confidence: 0.5, provider: 'apple-geocoder' };
      },
    } } }),
  };

  const registry = await PluginRegistry.open({
    profile: join(root, 'profile'),
    builtins: [
      amap,
      appleMock,
      builtinPlugins.find(p => p.manifest.id === 'builtin.plate.hyperlpr3')!,
      builtinPlugins.find(p => p.manifest.id === 'builtin.plate.aux-onnx')!,
    ],
    platform: 'darwin',
    allowLoopbackForTest: true,
    testCa: tls.ca,
  });

  try {
    // Configure Amap & Plate plugins independently
    await registry.update(amap.manifest.id, { secrets: { amap_web_key: 'amap-secret-aaa' }, config: { city: '440300' } });
    await registry.update('builtin.plate.hyperlpr3', { config: { modelDir: '/tmp/hyper-models', confidence: 0.85 } });
    await registry.update('builtin.plate.aux-onnx', { config: { pythonPath: '/tmp/py-aux', modelDir: '/tmp/aux-dir', confidence: 0.92 } });

    const previewB = await registry.preview(geoBDir);
    await registry.install(geoBDir, previewB.contentHash);
    await registry.update(geoBManifest.id, { enabled: true, secrets: { geo_b_key: 'geo-b-secret-zzz' }, config: { city: '310000' } });

    // AC-3: independent config & secrets did not overwrite each other
    const amapEntry = registry.list().find(p => p.id === amap.manifest.id)!;
    const geoBEntry = registry.list().find(p => p.id === geoBManifest.id)!;
    const hyperEntry = registry.list().find(p => p.id === 'builtin.plate.hyperlpr3')!;
    const auxEntry = registry.list().find(p => p.id === 'builtin.plate.aux-onnx')!;
    assert.equal(amapEntry.config.city, '440300');
    assert.equal(geoBEntry.config.city, '310000');
    assert.equal(hyperEntry.config.modelDir, '/tmp/hyper-models');
    assert.equal(hyperEntry.config.confidence, 0.85);
    assert.equal(auxEntry.config.pythonPath, '/tmp/py-aux');
    assert.equal(auxEntry.config.modelDir, '/tmp/aux-dir');

    // Order: [Amap, Apple, GeoB] -> move GeoB to first
    await registry.order('geo.provider@1', [geoBManifest.id, amap.manifest.id, appleMock.manifest.id]);
    const searchB = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).placeSearch('测试'));
    assert.equal(searchB.provider?.id, geoBManifest.id);
    // Secret injected on wire by host, and echoed secret redacted before sandbox received it!
    assert.ok(seenHeaders.includes('Token geo-b-secret-zzz'));
    assert.ok(searchB.choices[0].name.includes('[REDACTED]'));
    assert.equal(searchB.choices[0].name.includes('geo-b-secret-zzz'), false);

    // Structured candidates preserved by externalReverseGeocode
    const revB = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).reverseGeocode({ latitude: 22.55, longitude: 114.05 }));
    assert.equal(revB.location.provider, geoBManifest.id);
    assert.equal(revB.location.roadAlternatives?.length, 1);
    assert.equal(revB.location.intersectionCandidates?.length, 1);
    assert.equal(revB.location.landmarkCandidates?.length, 1);

    // GeoB fails -> automatic fallback to Amap with trace
    failGeoB = true;
    const fallback = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).reverseGeocode({ latitude: 22.55, longitude: 114.05 }));
    assert.equal(fallback.location.provider, 'amap-reverse-geocode');
    assert.deepEqual(fallback.location.providerTrace?.map(t => [t.pluginId, t.outcome]), [
      [geoBManifest.id, 'error'],
      [amap.manifest.id, 'hit'],
    ]);

    // AC-4: Disable Amap + GeoB -> reverseGeocode falls back to Apple, placeSearch returns empty with uncertainty
    await registry.update(amap.manifest.id, { enabled: false });
    await registry.update(geoBManifest.id, { enabled: false });
    const appleFallback = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).reverseGeocode({ latitude: 22.55, longitude: 114.05 }));
    assert.equal(appleFallback.location.provider, 'apple-geocoder');
    const emptySearch = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).placeSearch('测试'));
    assert.equal(emptySearch.choices.length, 0);
    assert.ok(emptySearch.uncertainty.length > 0);

    // Uninstall GeoB -> Amap secret & config remain intact, GeoB secrets cleared
    await registry.uninstall(geoBManifest.id);
    assert.equal(registry.list().some(p => p.id === geoBManifest.id), false);
    assert.deepEqual(registry.list().find(p => p.id === amap.manifest.id)?.configuredSecrets, ['amap_web_key']);
    assert.equal(registry.list().find(p => p.id === amap.manifest.id)?.config.city, '440300');
  } finally {
    await registry.close();
    server.closeAllConnections?.();
    await new Promise<void>(r => server.close(() => r()));
    await rm(root, { recursive: true, force: true });
  }
});

void test('AC-4 legacy compatibility: unbound Vantrue Event/ + Normal/ history case splices 3-segment context chain and falls back to generic when Vantrue is disabled', async () => {
  const root = await tempRoot();
  const profile = join(root, 'profile');
  const cardDir = join(root, 'card');
  await mkdir(join(cardDir, 'Normal'), { recursive: true });
  await mkdir(join(cardDir, 'Event'), { recursive: true });
  await mkdir(join(cardDir, 'Photo'), { recursive: true });

  const prevPath = join(cardDir, 'Normal', '20261210_082648_01095_N_A.MP4');
  const eventPath = join(cardDir, 'Event', '20261210_082650_01096_E_A.MP4');
  const nextPath = join(cardDir, 'Normal', '20261210_082652_01097_N_A.MP4');
  const photoPath = join(cardDir, 'Photo', '20261210_082651_01096_E_A.JPG');
  for (const video of [prevPath, eventPath, nextPath]) {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=15:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  }
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', eventPath, '-frames:v', '1', photoPath]);

  const index = new MediaIndex(join(root, 'v7.sqlite'));
  const registry = await PluginRegistry.open({ profile, builtins: builtinPlugins, platform: 'darwin' });
  try {
    const scan = await buildScanApiResponse(index, await scanMediaDirectory(index, cardDir));
    const event = scan.events[0];
    assert.ok(event.match?.video);
    // Clear auto-bound source (if any) to simulate a legacy upgraded history case without case_plugin_bindings.source
    index.saveReview(event.id, 0, {
      sourceKey: index.reviewSourceKey(event.id, event.match.video.id, 0),
      videoId: event.match.video.id,
      videoStartTime: event.match.video.startTime,
      videoDurationSeconds: event.match.video.durationSeconds,
      originalPhotoTime: event.originalPhotoTime,
      timeOffsetSeconds: 0,
      eventTime: event.eventTime,
      fields: { plate: '粤B12345', road: '', direction: '', nearbyIntersection: '', violationType: '压实线', violationCode: '1117' },
      dirty: {},
      analysis: null,
      status: 'unreviewed',
      gps: { source: 'manual', confirmed: false, sourceCoordinateSystem: 'WGS-84', latitude: '', longitude: '' },
      evidence: [],
    });
    const historyRow = index.getHistoryCase(event.id);
    assert.ok(historyRow?.review, 'historical reviewed row should exist without source_plugin_id binding');
    assert.equal(registry.casePlugins(event.id).source, undefined);

    const resolveDevice = () => registry.use(async snapshot => {
      const photo = index.getMediaById(event.id)!;
      return resolveSourceForCase(snapshot, registry.casePlugins(event.id).source, () => [photo, ...index.listMediaByRoot(photo.rootPath!)]);
    });

    const reconstructedVantrue = await reconstructHistoryEvent(index, historyRow, await resolveDevice());
    assert.equal(reconstructedVantrue?.relatedVideos?.length, 3);
    assert.deepEqual(
      reconstructedVantrue?.relatedVideos?.map(v => v.relativePath),
      ['Normal/20261210_082648_01095_N_A.MP4', 'Event/20261210_082650_01096_E_A.MP4', 'Normal/20261210_082652_01097_N_A.MP4'],
    );

    // When Vantrue plugin is disabled by user, unbound case falls back cleanly to generic (single Event segment).
    await registry.update('builtin.source.vantrue', { enabled: false });
    const reconstructedGeneric = await reconstructHistoryEvent(index, historyRow, await resolveDevice());
    assert.equal(reconstructedGeneric?.relatedVideos?.length, 1);
    assert.equal(reconstructedGeneric?.relatedVideos?.[0].relativePath, 'Event/20261210_082650_01096_E_A.MP4');
  } finally {
    index.close();
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});
