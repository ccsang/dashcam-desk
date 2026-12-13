import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import yazl from 'yazl';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { sourceCandidates } from '../lib/plugins/source-router.ts';
import { emptyConfig, type DesktopPluginManifest, type PluginDefinition } from '../lib/plugins/contracts.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { scanMediaDirectory } from '../lib/scanner/media-scanner.ts';
import { buildScanApiResponse } from '../vite/scan-events.ts';
import { exportCase } from '../lib/export/case-exporter.ts';
import { evidenceRoles } from '../lib/review/evidence.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { localSubmissionAdapter, SubmissionQueue } from '../lib/submission/queue.ts';

async function workspace() {
  const tmp = resolve('tmp/mygo-plugins');
  process.env.LOCAL_OCR_CACHE_DIR ??= join(tmp, 'ocr-test-cache');
  process.env.LOCAL_MEDIA_CACHE_DIR ??= join(tmp, 'media-test-cache');
  await mkdir(tmp, {recursive: true});
  return realpath(await mkdtemp(join(tmp, 'market-test-')));
}
const sampleId = 'local.source.sample-cam';
async function sample(parent: string, version: string, year: number, changes: Partial<DesktopPluginManifest> = {}) {
  const path = join(parent, version);
  await mkdir(path);
  const manifest: DesktopPluginManifest = {id: sampleId, name: '合成记录仪', hostApi: '^1.0', version,
    runtime: 'quickjs-wasm', provides: ['source.device@1'], defaultPriority: 1, configSchema: emptyConfig, entry: 'index.js', ...changes};
  const source = `module.exports = {
    detect({entries}) { return entries.includes('sample-marker'); },
    filenameTime() { return '${year}-01-02T03:04:05.000Z'; },
    contextKey() { return 'test-camera'; },
    healthCheck() { return {ok: typeof process === 'undefined' && typeof fetch === 'undefined' && typeof require === 'undefined' && typeof Bun === 'undefined'}; },
  };`;
  await writeFile(join(path, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(path, 'index.js'), source);
  return path;
}

void test('offline market imports ZIP and directories, verifies exact hashes and drains exercised old versions', async () => {
  const root = await workspace();
  const options = {profile: join(root, 'profile'), builtins: builtinPlugins};
  let registry = await PluginRegistry.open(options);
  try {
    const first = await sample(root, '1.0.0', 2025);
    const second = await sample(root, '1.1.0', 2026);
    const sourceRoot = join(root, 'camera');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, 'sample-marker'), 'synthetic');
    const zip = join(root, 'camera.zip');
    const archive = new yazl.ZipFile();
    for (const file of ['manifest.json', 'index.js']) archive.addBuffer(await readFile(join(first, file)), file);
    archive.end();
    await pipeline(archive.outputStream, createWriteStream(zip));
    const preview = await registry.preview(zip);
    assert.equal(preview.contentHash, (await registry.preview(first)).contentHash);
    await assert.rejects(registry.install(zip, 'wrong'), /包内容已变化/);
    await registry.install(zip, preview.contentHash);
    assert.equal(registry.list().find(entry => entry.id === sampleId)?.status, 'disabled');
    await registry.update(sampleId, {enabled: true});
    assert.equal((await registry.health(sampleId)).ok, true);
    const lease = registry.capture();
    const old = (await sourceCandidates(lease.snapshot, sourceRoot)).source;
    const input = {name: 'sample.jpg', relativePath: 'sample.jpg'};
    assert.equal(old.ref.id, sampleId);
    assert.equal((await old.capability.filenameTime(input))?.getUTCFullYear(), 2025);
    registry.bindCase('sample-case', {source: old.ref});
    const upgrade = await registry.preview(second);
    await registry.install(second, upgrade.contentHash);
    const current = () => registry.use(snapshot => sourceCandidates(snapshot, sourceRoot));
    assert.equal((await (await current()).source.capability.filenameTime(input))?.getUTCFullYear(), 2026);
    assert.equal((await old.capability.filenameTime(input))?.getUTCFullYear(), 2025);
    lease.release();
    await registry.update(sampleId, {contentHash: preview.contentHash});
    assert.equal((await current()).source.ref.version, '1.0.0');
    assert.deepEqual(registry.casePlugins('sample-case').source, old.ref);
    await registry.update(sampleId, {enabled: false});
    assert.equal((await current()).source.ref.id, 'builtin.source.generic');
    await registry.close();
    registry = await PluginRegistry.open(options);
    assert.equal(registry.list().find(entry => entry.id === sampleId)?.status, 'disabled');
    assert.equal(registry.list().find(entry => entry.id === sampleId)?.version, '1.0.0');
    await symlink(join(first, 'index.js'), join(second, 'link.js'));
    await assert.rejects(registry.preview(second), /链接/);
    await writeFile(join(first, 'index.js'), 'module.exports={};');
    await assert.rejects(registry.install(first, (await registry.preview(first)).contentHash), /哈希不同/);
  } finally {await registry.close(); await rm(root, {recursive: true, force: true});}
});

void test('Vantrue imports calibrated footage and platform transport plugin uploads and syncs only through the injected mock', async () => {
  const root = await workspace();
  const mockCalls: string[] = [];
  const demoMaterialId = 'test.platform.demo-city';
  const demoTransportId = 'test.transport.demo-city';
  const demoPlugins: PluginDefinition[] = [
    {
      manifest: {
        id: demoMaterialId,
        name: '示例城市渠道',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'builtin',
        defaultPriority: 10,
        provides: ['platform.material@1'],
        configSchema: emptyConfig,
        materialSpec: {
          channel: 'demo-city',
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
              channel: 'demo-city',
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
        id: demoTransportId,
        name: '示例城市上传通道',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'builtin',
        requires: { [demoMaterialId]: '^1.0' },
        provides: ['platform.transport@1'],
        configSchema: emptyConfig,
      },
      apply() {
        return {
          extensions: {
            'platform.transport@1': {
              materialId: demoMaterialId,
              displayName: '示例城市上传通道',
              channel: 'demo-city',
              maxBytes: 150_000_000,
              profileNamespace: demoTransportId,
              client: (session, req = fetch) => ({
                session,
                async post(path, body) {
                  const res = await req(`https://mock-platform.invalid/${path}`, {
                    method: 'POST',
                    body: typeof body === 'string' || body instanceof FormData ? body : JSON.stringify(body),
                  });
                  const json = await res.json() as { data?: unknown; extend?: unknown };
                  return json.data ?? json.extend ?? json;
                },
              }),
              async upload(_idx, _job, _draft, client) {
                await client.post('file/upload/video/check', {});
                await client.post('file/upload/video/chunk', {});
                await client.post('file/upload/video/merge', {});
                await client.post('file/upload', {});
                await client.post('file/upload', {});
                await client.post('file/upload', {});
                return { ok: true };
              },
            },
          },
        };
      },
    },
  ];
  const mockFetch: typeof fetch = async (input) => {
    const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname.replace(/^\/+/u, '');
    mockCalls.push(path);
    if (path === 'file/upload/video/check') return Response.json({code: 0, extend: {exist: false, uploadId: 'mock-video', chunkSize: 1024 * 1024, totalChunks: 1, uploadedChunks: []}});
    if (path === 'file/upload/video/chunk') return Response.json({code: 0, extend: {uploadedChunks: [0]}});
    if (path === 'file/upload/video/merge') return Response.json({code: 0, extend: {videoUrl: 'https://example.invalid/video'}});
    if (path === 'file/upload') return Response.json({code: 0, extend: {picUrl: 'https://example.invalid/photo'}});
    if (path === 'report/submit') return Response.json({code: '0000', data: {}});
    return Response.json({code: '0000', data: {rows: [], total: 0}});
  };
  const registry = await PluginRegistry.open({
    profile: join(root, 'profile'),
    builtins: [...builtinPlugins, ...demoPlugins],
    platform: 'darwin',
  });
  const index = new MediaIndex(join(root, 'v7.sqlite'));
  let queue: SubmissionQueue | undefined;
  try {
    const card = join(root, 'card');
    for (const folder of ['Normal', 'Event', 'GPS']) await mkdir(join(card, folder), {recursive: true});
    const source = join(card, 'Normal/20261203_120000_N_F.mp4');
    const next = join(card, 'Event/20261203_120004_E_F.mp4');
    for (const path of [source, next]) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'testsrc2=s=320x180:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path]);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', source, '-frames:v', '1', join(card, 'Event/20261203_120002.jpg')]);
    await writeFile(join(card, 'GPS/20261203.dat'), '20261203120001,22.60,N,113.90,E,0,12\n20261203120003,22.62,N,113.92,E,0,12\n');
    const result = await registry.use(async snapshot => {
      const {source} = await sourceCandidates(snapshot, card);
      assert.equal(source.ref.id, 'builtin.source.vantrue');
      const scan = await scanMediaDirectory(index, card);
      const response = await buildScanApiResponse(index, scan, {device: source.capability});
      for (const event of response.events) registry.bindCase(event.id, {source: source.ref});
      return response;
    });
    const event = result.events[0];
    assert.ok(event.match && event.sourceKey);
    assert.equal(event.gpsSource, 'gps-dat');
    assert.ok(Math.abs(event.gps!.latitude - 22.61) < 1e-6);
    assert.equal(event.relatedVideos?.length, 2);
    const {id: videoId, fingerprint, startTime, durationSeconds} = event.match.video;
    const draft: ReviewDraft = {sourceKey: event.sourceKey, videoId, videoStartTime: startTime, videoDurationSeconds: durationSeconds,
      originalPhotoTime: event.originalPhotoTime, timeOffsetSeconds: 0, eventTime: event.eventTime, fields: {
        plate: '京A12345', road: '合成道路', direction: '西', nearbyIntersection: '合成路口', violationType: '违反禁止标线（压实线）', violationCode: '1117',
      }, dirty: {road: true}, analysis: null, status: 'confirmed', gps: {source: 'manual', confirmed: true,
        sourceCoordinateSystem: 'WGS-84', latitude: '22.61', longitude: '113.91'},
      evidence: evidenceRoles.map((role, index) => ({role, videoId, sourceFingerprint: fingerprint, offsetSeconds: index + 1,
        manualConfirmed: true, plateReadable: role === 'during'}))};
    const reviewed = index.saveReview(event.id, 0, draft);
    const exportFor = (channel: 'offline' | 'demo-city') => registry.use(async snapshot => {
      const material = snapshot.providers('platform.material@1').find(plugin => plugin.capability.channel === channel)!;
      const plugins = {...registry.casePlugins(event.id), material: material.ref,
        transport: snapshot.providers('platform.transport@1').find(plugin => plugin.capability.materialId === material.ref.id)?.ref};
      const output = await exportCase(index, {photoId: event.id, videoId, ...draft.fields, eventTime: event.eventTime,
        eventOffsetSeconds: event.match!.eventOffsetSeconds, videoDurationSeconds: durationSeconds, gps: event.gps, evidence: draft.evidence},
      {outputRoot: join(root, 'export'), material: material.capability, plugins});
      const metadata = JSON.parse(await readFile(join(output.casePath, 'metadata.json'), 'utf8'));
      assert.equal(metadata.schemaVersion, 1);
      assert.equal(metadata.reportingChannel, channel);
      assert.equal(metadata.plugins.source.id, 'builtin.source.vantrue');
      assert.equal(metadata.plugins.material.id, material.ref.id);
      assert.equal(output.sourceSha256, createHash('sha256').update(await readFile(source)).digest('hex'));
      assert.ok((await readFile(join(output.casePath, 'source.sha256'), 'utf8')).includes(output.sourceSha256));
      assert.ok(output.files.includes('03_after.jpg'));
      const {plugins: frozen, ...common} = output;
      index.recordReviewExport(event.id, reviewed.revision, common);
      index.recordCasePluginSnapshot(event.id, frozen!, output.caseId);
      return output;
    });
    index.caseCommand(event.id, index.workflowRevision(event.id), 'offline-command-id', 'transfer_offline');
    await exportFor('offline');
    index.caseCommand(event.id, index.workflowRevision(event.id), 'online-command-id', 'offline_online');
    assert.deepEqual(index.getReview(event.id)?.draft.evidence, draft.evidence);
    await registry.update('builtin.source.vantrue', {enabled: false});
    assert.equal((await registry.use(snapshot => sourceCandidates(snapshot, card))).source.ref.id, 'builtin.source.generic');
    await exportFor('demo-city');
    const capture = () => {
      const {snapshot, release} = registry.capture();
      const plugin = snapshot.providers('platform.transport@1')[0];
      if (!plugin) {release(); return;}
      return {adapter: plugin.capability, release, record: (job: {id: string}) => registry.bindSubmission(job.id, {transport: plugin.ref})};
    };
    queue = new SubmissionQueue(index, localSubmissionAdapter(index, async () => {throw Error('missing export');}), mockFetch, null, undefined, undefined, capture);
    const session = {token: '0'.repeat(32), name: 'mock', mobile: 'mock', id_card: 'mock', wechat_unionid: 'mock',
      wechat_openid: '', wechat_mini_openid: 'mock', is_real_name: 0 as const, queryToken: 'mock'};
    queue.setSession(session);
    await registry.update(demoMaterialId, {enabled: false});
    assert.equal(registry.list().find(entry => entry.id === demoTransportId)?.status, 'pending');
    assert.throws(() => queue!.enqueue([event.id], 'submit', '01'), /已停用/);
    await registry.update(demoMaterialId, {enabled: true});
    const [job] = queue.enqueue([event.id], 'submit', '01');
    await queue.drain();
    for (let attempts = 0; attempts < 100 && !mockCalls.includes('report/pageQueryList'); attempts++)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(mockCalls.filter(path => path === 'report/submit').length, 1, `${mockCalls.join(', ')} / ${queue.list().map(job => job.message).join(', ')}`);
    assert.equal(mockCalls.filter(path => path === 'file/upload').length, 3);
    assert.ok(mockCalls.includes('file/upload/video/chunk'));
    assert.ok(mockCalls.includes('file/upload/video/merge'));
    assert.ok(mockCalls.includes('report/pageQueryList'));
    assert.equal(registry.submissionPlugins(job.id)?.transport?.id, demoTransportId);
    assert.throws(() => queue!.enqueue([event.id], 'submit', '01'), /已|重复/);
  } finally {queue?.stop(); index.close(); await registry.close(); await rm(root, {recursive: true, force: true});}
});

void test('geo routing uses the active order, validated city, and one-hop coordinate conversion', async () => {
  const {createAmapPlugin} = await import('../plugins/builtin/geo-amap/index.ts');
  const {GeoRouter} = await import('../lib/plugins/geo-router.ts');
  const {wgs84ToGcj02} = await import('../lib/recognition/coordinates.ts');
  const root = await workspace();
  const visits: URL[] = [];
  let reachable = true;
  const amap = createAmapPlugin(async request => {
    const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url);
    visits.push(url);
    if (!reachable) throw Error('mock network unavailable');
    if (url.searchParams.get('key') === 'bad-synthetic') return Response.json({status: '0', infocode: '10001'});
    if (url.pathname.endsWith('/text')) return Response.json({status: '1', pois: [{name:'合成地址', location:'113.9,22.6'}]});
    return Response.json({status: '1', regeocode: {formatted_address:'合成地址', roads:[{name:'合成道路', distance:'10'}]}});
  });
  const apple = builtinPlugins.find(plugin => plugin.manifest.id === 'builtin.geo.apple')!;
  const point = {latitude: 22.6, longitude: 113.9};
  const registry = await PluginRegistry.open({profile: join(root, 'profile'), platform: 'darwin', builtins: [amap, {...apple,
    apply: () => ({extensions: {'geo.provider@1': {async reverseGeocode(input) {
      assert.deepEqual(input.point, point);
      return {province:'合成省', city:'合成市', district:'', road:'第二路', nearbyIntersection:'', confidence:0.5,
        provider: reachable ? 'apple-geocoder' : 'unavailable'};
    }}}}),
  }]});
  try {
    const route = () => registry.use(snapshot => new GeoRouter(snapshot, registry.list()).reverseGeocode(point));
    assert.equal(registry.list().find(entry => entry.id === amap.manifest.id)?.status, 'pending');
    assert.deepEqual((await route()).location.providerTrace?.map(entry => entry.outcome), ['skipped', 'hit']);
    const values = {amap_web_key: 'synthetic-map-key'};
    await registry.update(amap.manifest.id, {secrets: values, config: {city:'310000', citylimit:false}});
    const keyPath = join(root, 'profile/private/plugin-secrets.json');
    const {stat} = await import('node:fs/promises');
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
    assert.equal((await registry.health(amap.manifest.id, {secrets:{amap_web_key:''}})).ok, true, 'blank draft uses stored key');
    const failure = await registry.health(amap.manifest.id, {secrets:{amap_web_key:'bad-synthetic'}});
    assert.equal(failure.ok, false);
    assert.match(failure.message, /拒绝/);
    assert.ok(!JSON.stringify(failure).includes('bad-synthetic'));
    await registry.update(amap.manifest.id, {secrets:{amap_web_key:''}});
    const high = await route();
    assert.deepEqual(high.location.providerTrace?.map(entry => entry.outcome), ['hit']);
    const converted = wgs84ToGcj02(point.latitude, point.longitude);
    assert.equal(visits.at(-1)?.searchParams.get('location'), `${converted.longitude.toFixed(6)},${converted.latitude.toFixed(6)}`);
    const search = await registry.use(snapshot => new GeoRouter(snapshot, registry.list()).placeSearch('合成地址'));
    assert.equal(search.choices[0].name, '合成地址');
    assert.equal(visits.at(-1)?.searchParams.get('city'), '310000');
    assert.equal(visits.at(-1)?.searchParams.get('citylimit'), 'false');
    assert.ok(!JSON.stringify(registry.list()).includes(values.amap_web_key));
    await registry.order('geo.provider@1', [apple.manifest.id, amap.manifest.id]);
    assert.equal((await route()).location.provider, 'apple-geocoder');
    reachable = false;
    const offline = await route();
    assert.equal(offline.location.provider, 'unavailable');
    assert.deepEqual(offline.location.providerTrace?.map(entry => entry.outcome), ['empty', 'error']);
    assert.equal(offline.location.uncertainty?.length, 2);
  } finally {await registry.close(); await rm(root, {recursive:true, force:true});}
});

void test('external plate receives only selected crop bytes and updates require an exact reviewed hash', async () => {
  const {PlateRecognitionCoordinator} = await import('../lib/plugins/plate-coordinator.ts');
  const root = await workspace();
  const registry = await PluginRegistry.open({profile: join(root, 'profile'), platform:'darwin', builtins: []});
  try {
    const external = async (folder: string, manifest: Partial<DesktopPluginManifest> = {}) => {
      const path = join(root, folder);
      await mkdir(path);
      await writeFile(join(path, 'manifest.json'), JSON.stringify({id:'local.plate.mock-http', name:'合成识别', version:'1.0.0', hostApi:'^1.0',
        runtime:'quickjs-wasm', provides:['plate.recognizer@1'], stages:['region-crop'], supportsRangeScan:false, consumesImage:true,
        entry:'index.js', imageAccess:{scope:'selected-crops-only', maxBytesPerFrame:4096}, configSchema:emptyConfig, ...manifest}));
      await writeFile(join(path, 'index.js'), `module.exports = { recognize({frames}) {
        if (typeof process !== 'undefined' || typeof fetch !== 'undefined' || typeof require !== 'undefined') throw Error('isolation');
        return frames.map(frame => {
          if (Object.keys(frame).some(key => !['frameId','jpegBase64','cropBox','width','height'].includes(key))) throw Error('host image shape');
          if (!frame.jpegBase64.startsWith('/9j/') || !frame.cropBox) throw Error('crop');
          return {frameId:frame.frameId, observations:[{text:'粤B12345',confidence:.9,bbox:{x:.2,y:.3,width:.5,height:.3}}]};
        });
      }};`);
      return path;
    };
    const original = await external('plate');
    const preview = await registry.preview(original);
    await registry.install(original, preview.contentHash);
    await registry.update(preview.id, {enabled:true});
    const output = join(root, 'crop.jpg');
    execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=64x48','-frames:v','1',output]);
    const recognized = await registry.use(snapshot => new PlateRecognitionCoordinator(snapshot.providers('plate.recognizer@1'))
      .stage('region-crop', [output], {explicit:true, crops:new Map([[output, {x:.1,y:.1,width:.5,height:.5}]])}));
    assert.equal(recognized.available, true);
    assert.equal(recognized.results[0].observations[0].text, '粤B12345');
    assert.equal(recognized.results[0].pluginId, preview.id);
    const denied = await registry.use(snapshot => new PlateRecognitionCoordinator(snapshot.providers('plate.recognizer@1'))
      .stage('region-crop', [output], {explicit:false}));
    assert.equal(denied.results.length, 0);
    const next = await external('new', {version:'1.1.0', allowedOrigins:['https://plates.example.com']});
    const upgraded = await registry.preview(next);
    assert.deepEqual(upgraded.permissions.allowedOrigins, ['https://plates.example.com']);
    assert.equal(registry.list()[0].version, '1.0.0');
    await assert.rejects(registry.install(next, preview.contentHash), /重新核对权限/);
    assert.equal(registry.list()[0].status, 'active');
    await registry.install(next, upgraded.contentHash);
    assert.equal(registry.list()[0].version, '1.1.0');
    const windowsOnly = await external('win', {version:'2.0.0', platforms:['win32']});
    await registry.install(windowsOnly, (await registry.preview(windowsOnly)).contentHash);
    assert.equal(registry.list()[0].status, 'unsupported_os');
    await registry.update(preview.id, {contentHash:preview.contentHash});
    assert.equal(registry.list()[0].status, 'active');
    for (const origin of ['http://plates.example.com', '*', 'https://192.168.0.4']) {
      await assert.rejects(registry.preview(await external(`denied-${origin.length}`, {allowedOrigins:[origin]})), /HTTPS/);
    }
    await assert.rejects(registry.preview(await external('secret', {secretSlots:[{key:'system_key', label:'密钥'}]})), /不支持密钥槽/);
  } finally {await registry.close(); await rm(root, {recursive:true, force:true});}
});

void test('range coverage depends on captured capable engines and reverse-order disposal waits for leases', async () => {
  const {recognizePlateRange} = await import('../lib/recognition/event-analyzer.ts');
  const {PlateRecognitionCoordinator} = await import('../lib/plugins/plate-coordinator.ts');
  const root = await workspace();
  const template = builtinPlugins.find(plugin => plugin.manifest.id === 'builtin.plate.apple-vision')!.manifest;
  const captures: string[] = [];
  const vision = {...template, id:'builtin.test.vision', name:'合成 OCR'};
  const unavailable = {...template, id:'builtin.test.unavailable', name:'合成故障', requires:{[vision.id]:'^1.0'}};
  const registry = await PluginRegistry.open({profile: join(root, 'profile'), platform:'darwin', builtins:[
    {manifest: vision, apply: () => ({extensions:{'plate.recognizer@1':{async recognize({frames}) {
      return {results: frames.map(frame => ({path:frame.tempPath, observations:[]}))};
    }}}, onDispose:() => {captures.push(vision.id);}})},
    {manifest: unavailable, apply: () => ({extensions:{'plate.recognizer@1':{async recognize() {throw Error('synthetic');}}},
      onDispose:() => {captures.push(unavailable.id);}})},
  ]});
  try {
    const path = join(root, 'clip.mp4');
    execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=160x90:r=30:d=2','-c:v','libx264',path]);
    const video = {path, id:'test-video', fingerprint:'test-fp', startTime:'2026-12-03T04:00:00Z', durationSeconds:2};
    const segments = [{videoId:video.id, fingerprint:video.fingerprint, startSeconds:0, endSeconds:1}];
    const run = () => registry.use(snapshot => recognizePlateRange([video], segments, undefined,
      new PlateRecognitionCoordinator(snapshot.providers('plate.recognizer@1'))));
    assert.equal((await run()).complete, false);
    await registry.update(unavailable.id, {enabled:false});
    assert.equal((await run()).complete, true);
    await registry.update(unavailable.id, {enabled:true});
    captures.length = 0;
    const lease = registry.capture();
    await registry.update(vision.id, {enabled:false});
    assert.deepEqual(captures, []);
    assert.equal(registry.list().find(entry => entry.id === vision.id)?.status, 'draining');
    assert.equal((await run()).complete, false);
    lease.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(captures, [unavailable.id, vision.id]);
    assert.equal(registry.list().find(entry => entry.id === unavailable.id)?.status, 'pending');
  } finally {await registry.close(); await rm(root, {recursive:true, force:true});}
});
