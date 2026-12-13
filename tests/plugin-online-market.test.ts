import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer as createHttpsServer } from 'node:https';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import yazl from 'yazl';
import type { DesktopPluginManifest } from '../lib/plugins/contracts.ts';
import { PluginCatalogService } from '../lib/plugins/catalog.ts';
import { isDeniedAddress } from '../lib/plugins/host-transport.ts';
import { publicHttpsOrigin } from '../lib/plugins/manifest.ts';
import { packageHash, readPackageFiles } from '../lib/plugins/package-files.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { canonicalCatalogPayload, canonicalPackagePayload } from '../lib/plugins/signature.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';

async function tempDir() {
  const base = resolve('tmp/mygo-plugins');
  await mkdir(base, { recursive: true });
  return realpath(await mkdtemp(join(base, 'online-market-')));
}

async function generateTlsFixture(dir: string) {
  const caKey = join(dir, 'ca.key');
  const caCert = join(dir, 'ca.crt');
  const srvKey = join(dir, 'srv.key');
  const srvCsr = join(dir, 'srv.csr');
  const srvCert = join(dir, 'srv.crt');
  const ext = join(dir, 'ext.cnf');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '2', '-subj', '/CN=MyGo Test CA'], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', srvKey, '-out', srvCsr, '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  await writeFile(ext, 'subjectAltName=IP:127.0.0.1,DNS:localhost\n');
  execFileSync('openssl', ['x509', '-req', '-in', srvCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-out', srvCert, '-days', '2', '-extfile', ext], { stdio: 'ignore' });
  return {
    ca: await readFile(caCert),
    key: await readFile(srvKey),
    cert: await readFile(srvCert),
  };
}

async function buildSignedArchive(
  dir: string,
  tag: string,
  manifest: DesktopPluginManifest,
  code: string,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  tamperArchive = false,
) {
  const folder = join(dir, `pkg-${tag}`);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(folder, manifest.entry!), code);
  const files = await readPackageFiles(folder);
  const contentHash = packageHash(files);
  const zipPath = join(dir, `${tag}.zip`);
  const zip = new yazl.ZipFile();
  zip.addBuffer(await readFile(join(folder, 'manifest.json')), 'manifest.json');
  zip.addBuffer(Buffer.from(tamperArchive ? `${code}\n// tampered` : code), manifest.entry!);
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(zipPath));
  const zipBytes = await readFile(zipPath);
  const archiveSha256 = createHash('sha256').update(zipBytes).digest('hex');
  const pkgSig = sign(null, Buffer.from(canonicalPackagePayload({
    id: manifest.id,
    version: manifest.version,
    contentHash,
  }), 'utf8'), privateKey).toString('base64');
  return { folder, zipPath, zipBytes, archiveSha256, contentHash, pkgSig };
}

void test('AC-5/AC-6/D6-INV-2: signed HTTPS catalog, signature & permission gates, revocation, offline fallback, rollback, and GC', async () => {
  const root = await tempDir();
  const tls = await generateTlsFixture(root);
  const keyPair = generateKeyPairSync('ed25519');
  const roguePair = generateKeyPairSync('ed25519');
  const pubSpki = keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const publisherId = 'acme';
  const keyId = 'acme-ed25519-1';
  const pluginId = 'acme.source.dashcam';

  const makeManifest = (version: string, extra: Partial<DesktopPluginManifest> = {}): DesktopPluginManifest => ({
    id: pluginId,
    name: 'Acme 记录仪适配',
    version,
    description: '在线目录测试记录仪适配器',
    hostApi: '^1.0',
    runtime: 'quickjs-wasm',
    provides: ['source.device@1'],
    entry: 'index.js',
    publisher: { id: publisherId, keyId },
    configSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tag: { type: 'string', title: '设备标签', default: `tag-${version}` },
        ...(version === '1.0.0' ? { legacyFlag: { type: 'boolean', title: '旧版开关', default: true } } : {}),
      },
    },
    ...extra,
  });

  const v1 = await buildSignedArchive(
    root,
    'v1',
    makeManifest('1.0.0'),
    `module.exports = { detect({entries}) { return entries.includes('ACME'); }, filenameTime() { return '2026-01-01T00:00:00.000Z'; }, contextKey(f) { return f.name; } };`,
    keyPair.privateKey,
  );
  // V2 adds network origin (permission expansion)
  const v2 = await buildSignedArchive(
    root,
    'v2',
    makeManifest('1.1.0', {
      provides: ['geo.provider@1'],
      capabilities: ['place-search'],
      coordinateSystem: 'GCJ-02',
      allowedOrigins: ['https://geo.example.com'],
      secretSlots: [{ key: 'api_key', label: '地图密钥', required: true }],
      secretBindings: [{ slot: 'api_key', origin: 'https://geo.example.com', in: 'header', name: 'X-Api-Key' }],
    }),
    `module.exports = { placeSearch() { return []; } };`,
    keyPair.privateKey,
  );
  // V2 broken package that throws during $probe / apply() to trigger automatic rollback
  const v2Broken = await buildSignedArchive(
    root,
    'v2-broken',
    makeManifest('1.2.0'),
    `throw new Error('broken plugin startup');`,
    keyPair.privateKey,
  );
  // V3 valid upgrade
  const v3 = await buildSignedArchive(
    root,
    'v3',
    makeManifest('1.3.0'),
    `module.exports = { detect({entries}) { return entries.includes('ACME3'); }, filenameTime() { return '2026-03-03T00:00:00.000Z'; }, contextKey(f) { return f.name; } };`,
    keyPair.privateKey,
  );
  // Tampered archive (bytes changed after contentHash/signature)
  const vTampered = await buildSignedArchive(
    root,
    'tampered',
    makeManifest('1.4.0'),
    `module.exports = { detect() { return false; }, filenameTime() { return null; }, contextKey(f) { return f.name; } };`,
    keyPair.privateKey,
    true,
  );
  // Untrusted key signature
  const vRogue = await buildSignedArchive(
    root,
    'rogue',
    makeManifest('1.5.0', { publisher: { id: publisherId, keyId: 'rogue-key' } }),
    `module.exports = { detect() { return false; }, filenameTime() { return null; }, contextKey(f) { return f.name; } };`,
    roguePair.privateKey,
  );

  let mode: 'normal' | 'tampered-pkg' | 'rogue-pkg' | 'expired-cat' | 'revoked-v1' = 'normal';
  const routes = new Map<string, Buffer>();
  routes.set('/pkgs/v1.zip', v1.zipBytes);
  routes.set('/pkgs/v2.zip', v2.zipBytes);
  routes.set('/pkgs/v2-broken.zip', v2Broken.zipBytes);
  routes.set('/pkgs/v3.zip', v3.zipBytes);
  routes.set('/pkgs/tampered.zip', vTampered.zipBytes);
  routes.set('/pkgs/rogue.zip', vRogue.zipBytes);

  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'https://127.0.0.1');
    if (reqUrl.pathname === '/catalog.json') {
      const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
      const versions = [
        {
          version: '1.0.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['source.device@1' as const],
          archiveUrl: `${origin}/pkgs/v1.zip`,
          archiveBytes: v1.zipBytes.length,
          archiveSha256: v1.archiveSha256,
          contentHash: v1.contentHash,
          permissionsSummary: { allowedOrigins: [], secretSlots: [] },
          publisher: { id: publisherId, keyId },
          signature: v1.pkgSig,
        },
        {
          version: '1.1.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['geo.provider@1' as const],
          archiveUrl: `${origin}/pkgs/v2.zip`,
          archiveBytes: v2.zipBytes.length,
          archiveSha256: v2.archiveSha256,
          contentHash: v2.contentHash,
          permissionsSummary: {
            allowedOrigins: ['https://geo.example.com'],
            secretSlots: [{ key: 'api_key', label: '地图密钥', required: true }],
          },
          publisher: { id: publisherId, keyId },
          signature: v2.pkgSig,
        },
        {
          version: '1.2.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['source.device@1' as const],
          archiveUrl: `${origin}/pkgs/v2-broken.zip`,
          archiveBytes: v2Broken.zipBytes.length,
          archiveSha256: v2Broken.archiveSha256,
          contentHash: v2Broken.contentHash,
          permissionsSummary: { allowedOrigins: [], secretSlots: [] },
          publisher: { id: publisherId, keyId },
          signature: v2Broken.pkgSig,
        },
        {
          version: '1.3.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['source.device@1' as const],
          archiveUrl: `${origin}/pkgs/v3.zip`,
          archiveBytes: v3.zipBytes.length,
          archiveSha256: v3.archiveSha256,
          contentHash: v3.contentHash,
          permissionsSummary: { allowedOrigins: [], secretSlots: [] },
          publisher: { id: publisherId, keyId },
          signature: v3.pkgSig,
        },
      ];
      if (mode === 'tampered-pkg') {
        versions.push({
          version: '1.4.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['source.device@1' as const],
          archiveUrl: `${origin}/pkgs/tampered.zip`,
          archiveBytes: vTampered.zipBytes.length,
          archiveSha256: vTampered.archiveSha256,
          contentHash: vTampered.contentHash,
          permissionsSummary: { allowedOrigins: [], secretSlots: [] },
          publisher: { id: publisherId, keyId },
          signature: vTampered.pkgSig,
        });
      }
      if (mode === 'rogue-pkg') {
        versions.push({
          version: '1.5.0',
          hostApi: '^1.0' as const,
          runtime: 'quickjs-wasm' as const,
          provides: ['source.device@1' as const],
          archiveUrl: `${origin}/pkgs/rogue.zip`,
          archiveBytes: vRogue.zipBytes.length,
          archiveSha256: vRogue.archiveSha256,
          contentHash: vRogue.contentHash,
          permissionsSummary: { allowedOrigins: [], secretSlots: [] },
          publisher: { id: publisherId, keyId: 'rogue-key' },
          signature: vRogue.pkgSig,
        });
      }
      const unsignedCatalog = {
        schemaVersion: 1 as const,
        catalogId: 'acme-catalog',
        generatedAt: new Date().toISOString(),
        expiresAt: mode === 'expired-cat'
          ? new Date(Date.now() - 60_000).toISOString()
          : new Date(Date.now() + 3600_000).toISOString(),
        publisher: { id: publisherId, keyId },
        revokedHashes: mode === 'revoked-v1' ? [{ contentHash: v1.contentHash, reason: '安全漏洞已撤销' }] : [],
        packages: [{
          id: pluginId,
          name: 'Acme 记录仪适配',
          description: '在线目录测试记录仪适配器',
          latestVersion: '1.3.0',
          versions,
        }],
      };
      const signature = sign(null, Buffer.from(canonicalCatalogPayload(unsignedCatalog), 'utf8'), keyPair.privateKey).toString('base64');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...unsignedCatalog, signature }));
      return;
    }
    const payload = routes.get(reqUrl.pathname);
    if (payload) {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(payload);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  const profile = join(root, 'profile');
  const registry = await PluginRegistry.open({
    profile,
    builtins: builtinPlugins,
    trustedPublishers: { [keyId]: pubSpki },
    allowLoopbackForTest: true,
    testCa: tls.ca,
  });
  const catalog = new PluginCatalogService(registry);

  try {
    // Default official catalog source points to xxstudio market and is enabled
    const officialSource = catalog.sources().find(s => s.id === 'official');
    assert.equal(officialSource?.enabled, true);
    assert.equal(officialSource?.url, 'https://plugins.xxstudio.xyz/catalog.json');
    catalog.upsertSource({
      id: 'acme-test',
      name: 'Acme 本地测试源',
      url: `${origin}/catalog.json`,
      trustedKeyIds: [keyId],
      enabled: true,
    });

    // 1. Refresh & query
    const refreshed = await catalog.refresh('acme-test');
    assert.equal(refreshed.offline, false);
    assert.equal(refreshed.packages.length, 1);
    assert.equal(catalog.query({ q: 'Acme' }).packages.length, 1);
    assert.equal(catalog.query({ point: 'geo.provider@1' }).packages.length, 0);
    assert.equal(catalog.query({ point: 'source.device@1' }).packages.length, 1);

    // 2. Preview & install signed V1 (default disabled -> enable)
    const previewV1 = await catalog.previewRemote({ sourceId: 'acme-test', pluginId, version: '1.0.0' });
    assert.equal(previewV1.sourceKind, 'registry');
    assert.equal(previewV1.contentHash, v1.contentHash);
    await catalog.installRemote({ sourceId: 'acme-test', pluginId, version: '1.0.0', expectedContentHash: v1.contentHash });
    assert.equal(registry.list().find(p => p.id === pluginId)?.status, 'disabled');
    await registry.update(pluginId, { enabled: true, config: { tag: 'custom-v1', legacyFlag: false } });
    assert.equal(registry.list().find(p => p.id === pluginId)?.status, 'active');

    // Bind a historical case to V1 to verify read-only compatibility after revocation
    registry.bindCase('hist-case-1', { source: { id: pluginId, version: '1.0.0', contentHash: v1.contentHash, name: 'Acme 记录仪适配' } });

    // 3. Tampered archive rejected and staging cleaned
    mode = 'tampered-pkg';
    await catalog.refresh('acme-test');
    await assert.rejects(catalog.previewRemote({ sourceId: 'acme-test', pluginId, version: '1.4.0' }), /内容哈希与目录声明不一致/);
    assert.deepEqual(await readdir(join(profile, 'plugins/staging')), []);

    // 4. Untrusted publisher key rejected
    mode = 'rogue-pkg';
    await catalog.refresh('acme-test');
    await assert.rejects(catalog.previewRemote({ sourceId: 'acme-test', pluginId, version: '1.5.0' }), /签名校验失败|未受目录源信任/);

    // 5. Permission expansion in V2 requires matching expectedContentHash
    mode = 'normal';
    await catalog.refresh('acme-test');
    const previewV2 = await catalog.previewRemote({ sourceId: 'acme-test', pluginId, version: '1.1.0' });
    assert.deepEqual(previewV2.permissions.allowedOrigins, ['https://geo.example.com']);
    assert.equal(previewV2.permissions.secretSlots[0].key, 'api_key');
    await assert.rejects(
      catalog.installRemote({ sourceId: 'acme-test', pluginId, version: '1.1.0', expectedContentHash: v1.contentHash }),
      /内容已变化/,
    );

    // 6. Broken V2 (1.2.0) fails apply() -> V1 stays active with intact config, staging clean
    await assert.rejects(
      catalog.installRemote({ sourceId: 'acme-test', pluginId, version: '1.2.0', expectedContentHash: v2Broken.contentHash }),
      /沙箱执行失败|broken/,
    );
    assert.equal(registry.list().find(p => p.id === pluginId)?.version, '1.0.0');
    assert.equal(registry.list().find(p => p.id === pluginId)?.config.tag, 'custom-v1');
    assert.deepEqual(await readdir(join(profile, 'plugins/staging')), []);

    // 7. Upgrade to V3 with new config, then rollback to V1 restoring V1 config
    await catalog.installRemote({ sourceId: 'acme-test', pluginId, version: '1.3.0', expectedContentHash: v3.contentHash });
    await registry.update(pluginId, { config: { tag: 'custom-v3' } });
    assert.equal(registry.list().find(p => p.id === pluginId)?.version, '1.3.0');
    await registry.rollback(pluginId);
    const rolledBack = registry.list().find(p => p.id === pluginId)!;
    assert.equal(rolledBack.version, '1.0.0');
    assert.equal(rolledBack.config.tag, 'custom-v1');
    assert.equal(rolledBack.config.legacyFlag, false);

    // 8. Expired catalog fails validation & retains prior valid cache
    mode = 'expired-cat';
    const expiredResult = await catalog.refresh('acme-test');
    assert.equal(expiredResult.offline, true);
    assert.match(expiredResult.staleReason ?? '', /过期/);
    assert.equal(expiredResult.packages.length, 1);

    // 9. Revocation list disables V1 and blocks reinstall while keeping historical binding
    mode = 'revoked-v1';
    await catalog.refresh('acme-test');
    const revokedEntry = registry.list().find(p => p.id === pluginId)!;
    assert.equal(revokedEntry.status, 'error');
    assert.equal(revokedEntry.revoked, true);
    assert.match(revokedEntry.reason ?? '', /撤销/);
    assert.equal(registry.casePlugins('hist-case-1').source?.contentHash, v1.contentHash);
    await assert.rejects(
      catalog.installRemote({ sourceId: 'acme-test', pluginId, version: '1.0.0', expectedContentHash: v1.contentHash }),
      /撤销/,
    );

    // 10. Offline fallback after closing HTTPS server
    server.closeAllConnections?.();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    const offlineResult = await catalog.refresh('acme-test');
    assert.equal(offlineResult.offline, true);
    assert.ok(offlineResult.cachedAt);
    assert.equal(offlineResult.packages.length, 1);

    // 11. D6-INV-2 + GC: uninstall local plugin, then reinstall same version with fixed hash
    const localPluginDir1 = join(root, 'local-v1');
    const localPluginDir2 = join(root, 'local-v1-fixed');
    const localManifest: DesktopPluginManifest = {
      id: 'local.source.reinstall-test',
      name: '可重装本地插件',
      version: '1.0.0',
      hostApi: '^1.0',
      runtime: 'quickjs-wasm',
      provides: ['source.device@1'],
      entry: 'index.js',
      configSchema: { type: 'object', properties: {}, additionalProperties: false },
    };
    await mkdir(localPluginDir1);
    await writeFile(join(localPluginDir1, 'manifest.json'), JSON.stringify(localManifest));
    await writeFile(join(localPluginDir1, 'index.js'), 'module.exports={detect(){return false;},filenameTime(){return null;},contextKey(f){return f.name;}};');
    await mkdir(localPluginDir2);
    await writeFile(join(localPluginDir2, 'manifest.json'), JSON.stringify(localManifest));
    await writeFile(join(localPluginDir2, 'index.js'), 'module.exports={detect(){return true;},filenameTime(){return null;},contextKey(f){return f.name;}};');

    const lp1 = await registry.preview(localPluginDir1);
    await registry.install(localPluginDir1, lp1.contentHash);
    await registry.uninstall(localManifest.id);
    // Unreferenced package directory is garbage-collected after uninstall
    assert.equal((await readdir(join(profile, 'plugins/packages'))).includes(lp1.contentHash), false);

    // Reinstalling same id + same version with fixed hash succeeds (D6-INV-2)
    const lp2 = await registry.preview(localPluginDir2);
    assert.notEqual(lp2.contentHash, lp1.contentHash);
    await registry.install(localPluginDir2, lp2.contentHash);
    assert.equal(registry.list().find(p => p.id === localManifest.id)?.contentHash, lp2.contentHash);
  } finally {
    await registry.close();
    server.closeAllConnections?.();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('SSRF guard keeps private/loopback/link-local ranges blocked while permitting TUN Fake-IP resolution', () => {
  assert.equal(isDeniedAddress('1.1.1.1'), false);
  assert.equal(isDeniedAddress('198.18.16.183'), false);
  assert.equal(isDeniedAddress('2606:4700:4700::1111'), false);
  assert.equal(isDeniedAddress('127.0.0.1'), true);
  assert.equal(isDeniedAddress('10.0.0.1'), true);
  assert.equal(isDeniedAddress('169.254.169.254'), true);
  assert.equal(isDeniedAddress('172.16.0.1'), true);
  assert.equal(isDeniedAddress('192.168.1.1'), true);
  assert.equal(isDeniedAddress('::1'), true);
  assert.equal(isDeniedAddress('fc00::1'), true);
  assert.equal(isDeniedAddress('::ffff:127.0.0.1'), true);
  assert.equal(isDeniedAddress('::ffff:1.1.1.1'), true);
  assert.throws(() => publicHttpsOrigin('https://198.18.16.183'), /公网 HTTPS origin/);
});
