import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { emptyConfig, type PluginDefinition } from '../lib/plugins/contracts.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { scanMediaDirectory } from '../lib/scanner/media-scanner.ts';
import { buildScanApiResponse } from '../vite/scan-events.ts';
import { evidenceRoles } from '../lib/review/evidence.ts';
import { exportCase } from '../lib/export/case-exporter.ts';
import { openExportMetadata, openExportEvidence } from '../lib/history/preview.ts';
import type { ReviewDraft } from '../lib/review/document.ts';

async function withFixture(callback: (root: string) => Promise<void>) {
  const dir = resolve('tmp/mygo-plugins');
  await mkdir(dir, {recursive:true});
  const root = await realpath(await mkdtemp(join(dir, 'v7-compat-')));
  try {await callback(root);} finally {await rm(root, {recursive:true, force:true});}
}
function shape(path: string) {
  const db = new DatabaseSync(path, {readOnly:true});
  try {return {version: db.prepare('PRAGMA user_version').get()?.user_version,
    schema: db.prepare('SELECT name,type,tbl_name,sql FROM sqlite_schema ORDER BY name').all()};}
  finally {db.close();}
}

void test('unchanged 46d8d5c reads a new export and writes a newer one on the same v7 fixture', async () => withFixture(async root => {
  const previous = join(root, 'baseline');
  const src = join(root, 'source');
  await mkdir(previous); await mkdir(src);
  const archive = join(root, 'baseline.tar');
  execFileSync('git', ['archive', `--output=${archive}`, '46d8d5c', 'lib', 'config']);
  execFileSync('tar', ['-xf', archive, '-C', previous]);
  const dbPath = join(root, 'copy.sqlite');
  function old(code: string, args: string[] = []) {
    return execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import {MediaIndex} from './lib/storage/media-index.ts';
      import {exportCase} from './lib/export/case-exporter.ts';
      import {openExportMetadata, openExportEvidence} from './lib/history/preview.ts';
      const [database, ...args] = process.argv.slice(1);
      ${code}
    `, dbPath, ...args], {cwd:previous, env:{...process.env, TMPDIR:root, LOCAL_MEDIA_CACHE_DIR:join(root,'baseline-cache')}, encoding:'utf8'});
  }
  old('new MediaIndex(database).close();');
  const originalShape = shape(dbPath);
  assert.equal(originalShape.version, 7);
  const profile = join(root, 'profile');
  const registry = await PluginRegistry.open({profile, builtins:builtinPlugins});
  const videoPath = join(src, '20261203_120000.mp4');
  execFileSync('ffmpeg', ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=black:s=160x90:r=30:d=4','-c:v','libx264',videoPath]);
  await writeFile(join(src, '20261203_120002.jpg'), Buffer.from([0xff,0xd8,0xff,0xd9]));
  let current = new MediaIndex(dbPath, {sharedExisting:true});
  try {
    const scan = await buildScanApiResponse(current, await scanMediaDirectory(current, src));
    const event = scan.events[0], video = event.match!.video;
    const draft: ReviewDraft = {sourceKey:event.sourceKey!, videoId:video.id, videoStartTime:video.startTime,
      videoDurationSeconds:video.durationSeconds, originalPhotoTime:event.originalPhotoTime, timeOffsetSeconds:0,
      eventTime:event.eventTime, fields:{plate:'粤B12345', road:'新版合成道路', direction:'东', nearbyIntersection:'',
        violationType:'违反禁止标线（压实线）', violationCode:'1117'}, dirty:{road:true}, analysis:null, status:'confirmed',
      gps:{latitude:'22.61', longitude:'113.91', source:'manual', sourceCoordinateSystem:'WGS-84', confirmed:true},
      evidence:evidenceRoles.map((role, index) => ({role, videoId:video.id, sourceFingerprint:video.fingerprint,
        offsetSeconds:index + 1, manualConfirmed:true, plateReadable:role === 'during'}))};
    const reviewed = current.saveReview(event.id, 0, draft);
    const material = await registry.use(snapshot => snapshot.providers('platform.material@1').find(entry => entry.capability.channel === 'offline')!);
    const source = await registry.use(snapshot => snapshot.providers('source.device@1').find(entry => entry.ref.id === 'builtin.source.generic')!.ref);
    const frozen = registry.bindCase(event.id, {source, material:material.ref});
    const first = await exportCase(current, {photoId:event.id, videoId:video.id, eventTime:draft.eventTime, eventOffsetSeconds:2,
      videoDurationSeconds:video.durationSeconds, gps:{latitude:22.61,longitude:113.91}, evidence:draft.evidence, ...draft.fields},
    {outputRoot:join(root,'exports'),plugins:frozen,material:material.capability});
    const {plugins, ...result} = first;
    current.recordReviewExport(event.id, reviewed.revision, result);
    current.recordCasePluginSnapshot(event.id, plugins!, first.caseId);
    current.close();
    assert.deepEqual(shape(dbPath), originalShape);
    old(`
      const [caseId, priorId, outputRoot, checksum] = args;
      const old = new MediaIndex(database, {sharedExisting:true});
      try {
        const row = old.getHistoryCase(caseId);
        assert.equal(row.review.draft.fields.road,'新版合成道路');
        assert.equal(row.exports[0].uploadSha256,checksum);
        const metadata = await openExportMetadata(old,caseId,priorId);
        assert.equal(metadata.schemaVersion,1);
        assert.ok((await openExportEvidence(old,caseId,priorId,'during')).sizeBytes > 0);
        const edited = old.saveReview(caseId,row.review.revision,{...row.review.draft, fields:{...row.review.draft.fields,road:'旧版写回道路'}});
        const draft=edited.draft;
        const next=await exportCase(old,{photoId:caseId,videoId:draft.videoId,eventTime:draft.eventTime,eventOffsetSeconds:2,
          videoDurationSeconds:draft.videoDurationSeconds,gps:{latitude:22.61,longitude:113.91},evidence:draft.evidence,...draft.fields},{outputRoot});
        old.recordReviewExport(caseId,edited.revision,next);
      } finally {old.close();}
    `, [event.id, first.caseId, join(root,'exports'), first.uploadSha256]);
    current = new MediaIndex(dbPath, {sharedExisting:true});
    const updated = current.getHistoryCase(event.id)!;
    assert.equal(updated.review?.draft.fields.road, '旧版写回道路');
    assert.equal(updated.exports.length, 2);
    assert.notEqual(updated.exports.at(-1)?.caseId, first.caseId);
    assert.equal((await openExportMetadata(current, event.id, first.caseId) as {plugins:unknown}).plugins &&
      (await openExportEvidence(current, event.id, first.caseId, 'during')).sizeBytes > 0, true);
    assert.deepEqual(registry.casePlugins(event.id), frozen);
    current.close();
    assert.deepEqual(shape(dbPath), originalShape);
  } finally {
    try {current.close();} catch { /* Already closed between versions. */ }
    await registry.close();
  }
}));

void test('a bundled transport rebuild with the same version opens an existing profile and preserves rollback', async () => withFixture(async root => {
  const id = 'test.transport.demo';
  const demoTransport: PluginDefinition = {
    manifest: {
      id,
      name: '示例提交适配器',
      version: '1.0.0',
      hostApi: '^1.0',
      runtime: 'builtin',
      provides: ['platform.transport@1'],
      configSchema: emptyConfig,
    },
    apply() {
      return {
        extensions: {
          'platform.transport@1': {
            materialId: 'builtin.platform.offline',
            displayName: '示例提交适配器',
            channel: 'demo',
            maxBytes: null,
            profileNamespace: id,
            client: (session) => ({ session, async post() { return {}; } }),
            upload: async () => ({}),
          },
        },
      };
    },
  };
  const previousHash = 'a'.repeat(64);
  const currentHash = 'b'.repeat(64);
  const profile = join(root, 'profile');
  const options = {profile, builtins: [...builtinPlugins, demoTransport], platform: 'darwin' as const};
  const previous = {...options, builtinHashes: {[id]: previousHash}};
  const current = {...options, builtinHashes: {[id]: currentHash}};
  const database = join(profile, 'plugins/plugins.sqlite');
  let registry = await PluginRegistry.open(previous);
  try {
    const ref = await registry.use(snapshot => snapshot.providers('platform.transport@1').find(plugin => plugin.ref.id === id)!.ref);
    assert.equal(ref.contentHash, previousHash);
    registry.bindSubmission('synthetic-job', {transport: ref});
    await registry.update(id, {enabled: false});
    await registry.close();
    const schema = shape(database);

    registry = await PluginRegistry.open(current);
    const plugin = registry.list().find(entry => entry.id === id);
    assert.equal(plugin?.contentHash, currentHash);
    assert.equal(plugin?.version, ref.version);
    assert.equal(plugin?.status, 'disabled');
    assert.deepEqual(plugin?.versions.map(entry => entry.contentHash), [currentHash]);
    assert.deepEqual(registry.submissionPlugins('synthetic-job')?.transport, ref);
    await registry.update(id, {enabled: true});
    await registry.close();

    registry = await PluginRegistry.open(previous);
    assert.equal(registry.list().find(entry => entry.id === id)?.contentHash, previousHash);
    await registry.close();
    registry = await PluginRegistry.open(current);
    assert.equal(registry.list().find(entry => entry.id === id)?.contentHash, currentHash);
    assert.deepEqual(registry.submissionPlugins('synthetic-job')?.transport, ref);
    assert.deepEqual(shape(database), schema);
  } finally {await registry.close();}
}));

void test('isolated side database replaces corruption and reaps abandoned installs without touching private keys or v7', async () => withFixture(async root => {
  const dbPath = join(root, 'main.sqlite');
  new MediaIndex(dbPath).close();
  const before = shape(dbPath);
  const profile = join(root, 'profile');
  const options = {profile, builtins:builtinPlugins};
  let registry = await PluginRegistry.open(options);
  const pluginRoot = join(profile, 'plugins'), privatePath = join(profile, 'private/plugin-secrets.json');
  try {
    await registry.update('builtin.source.vantrue',{enabled:false});
    await registry.saveSecrets('builtin.geo.amap',{amap_web_key:'mock-v7-key'});
    await registry.close();
    await mkdir(join(pluginRoot,'staging/orphan'));
    await writeFile(join(pluginRoot,'staging/orphan/index.js'),'partial');
    await writeFile(`${privatePath}.tmp`, 'partial');
    registry = await PluginRegistry.open(options);
    await assert.rejects(access(join(pluginRoot,'staging/orphan')));
    await assert.rejects(access(`${privatePath}.tmp`));
    assert.equal(registry.list().find(entry => entry.id === 'builtin.source.vantrue')?.status, 'disabled');
    assert.deepEqual(registry.list().find(entry => entry.id === 'builtin.geo.amap')?.configuredSecrets,['amap_web_key']);
    await registry.close();
    await writeFile(join(pluginRoot,'plugins.sqlite'), 'synthetic damaged sqlite');
    registry = await PluginRegistry.open(options);
    assert.equal(registry.list().find(entry => entry.id === 'builtin.source.vantrue')?.status, 'active');
    assert.match(await readFile(privatePath,'utf8'),/mock-v7-key/);
    assert.deepEqual(shape(dbPath),before);
  } finally {await registry.close();}
}));
