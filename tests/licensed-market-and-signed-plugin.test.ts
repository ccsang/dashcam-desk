import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import yazl from 'yazl';
import { exportCase } from '../lib/export/case-exporter.ts';
import { PluginCatalogService, resolveLicenseApplyUrl } from '../lib/plugins/catalog.ts';
import { emptyConfig, type DesktopPluginManifest } from '../lib/plugins/contracts.ts';
import { currentBinaryPlatformKey } from '../lib/plugins/manifest.ts';
import { packageHash } from '../lib/plugins/package-files.ts';
import { PluginRegistry } from '../lib/plugins/registry.ts';
import { canonicalCatalogPayload, canonicalPackagePayload } from '../lib/plugins/signature.ts';
import { evidenceRoles } from '../lib/review/evidence.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';

async function tempDir(prefix: string) {
  const base = resolve('tmp/mygo-plugins');
  process.env.LOCAL_OCR_CACHE_DIR ??= join(base, 'ocr-cache');
  process.env.LOCAL_MEDIA_CACHE_DIR ??= join(base, 'media-cache');
  await mkdir(base, { recursive: true });
  return realpath(await mkdtemp(join(base, prefix)));
}

async function createLoopbackTls(dir: string) {
  const caKey = join(dir, 'ca.key');
  const caCert = join(dir, 'ca.crt');
  const srvKey = join(dir, 'srv.key');
  const srvCsr = join(dir, 'srv.csr');
  const srvCert = join(dir, 'srv.crt');
  const ext = join(dir, 'ext.cnf');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCert, '-days', '2', '-subj', '/CN=MyGo Licensed Market Test CA'],
    { stdio: 'ignore' },
  );
  execFileSync(
    'openssl',
    ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', srvKey, '-out', srvCsr, '-subj', '/CN=127.0.0.1'],
    { stdio: 'ignore' },
  );
  await writeFile(ext, 'subjectAltName=IP:127.0.0.1,DNS:localhost\n');
  execFileSync(
    'openssl',
    ['x509', '-req', '-in', srvCsr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-out', srvCert, '-days', '2', '-extfile', ext],
    { stdio: 'ignore' },
  );
  return { ca: await readFile(caCert), key: await readFile(srvKey), cert: await readFile(srvCert) };
}

async function buildSignedZip(
  outZipPath: string,
  manifest: DesktopPluginManifest,
  extraFiles: Record<string, Buffer>,
  signWith: { keyId: string; privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'] },
) {
  const files = new Map<string, Buffer>();
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  for (const [rel, buf] of Object.entries(extraFiles)) {
    files.set(rel, buf);
  }
  const contentHash = packageHash(files);
  const signature = sign(
    null,
    Buffer.from(canonicalPackagePayload({ id: manifest.id, version: manifest.version, contentHash }), 'utf8'),
    signWith.privateKey,
  ).toString('base64');

  const zip = new yazl.ZipFile();
  for (const [rel, buf] of files.entries()) {
    zip.addBuffer(buf, rel, rel.startsWith('bin/') ? { mode: 0o100755 } : undefined);
  }
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(outZipPath));
  const archiveBytes = await readFile(outZipPath);
  const archiveSha256 = createHash('sha256').update(archiveBytes).digest('hex');
  return { contentHash, signature, archiveBytes, archiveSha256 };
}

void test('licensed online market enforces official signing boundary, device activation, Bearer download, verification, revocation, and offline compatibility', async () => {
  const root = await tempDir('licensed-market-');
  const tls = await createLoopbackTls(root);
  const platKey = currentBinaryPlatformKey(process.platform);
  assert.ok(platKey, 'current platform must support binary key');

  const officialKeys = generateKeyPairSync('ed25519');
  const officialSpki = officialKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const thirdPartyKeys = generateKeyPairSync('ed25519');
  const thirdPartySpki = thirdPartyKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const officialKeyId = 'xxstudio-test-official';
  const thirdPartyKeyId = 'thirdparty-test-key';
  const licensedPluginId = 'xxstudio.demo-licensed';
  const thirdPartyPluginId = 'thirdparty.unsigned-native';

  const helperScript = Buffer.from(
    [
      '#!/bin/sh',
      `"${process.execPath}" -e "`,
      'let raw = \'\';',
      'process.stdin.setEncoding(\'utf8\');',
      'process.stdin.on(\'data\', c => raw += c);',
      'process.stdin.on(\'end\', () => {',
      '  const req = JSON.parse(raw);',
      '  if (!req.licenseToken) {',
      '    process.stdout.write(JSON.stringify({ ok: false, error: { kind: \'auth\', message: \'missing license\' } }));',
      '    return;',
      '  }',
      '  process.stdout.write(JSON.stringify({ ok: true, health: { ok: true, status: \'ready\', message: \'signed helper ready\' } }));',
      '});',
      '"',
    ].join('\n'),
    'utf8',
  );

  const officialManifest: DesktopPluginManifest = {
    id: licensedPluginId,
    name: '受控示例传输插件',
    version: '1.0.0',
    description: '受控授权演示插件',
    hostApi: '^1.0',
    platforms: ['darwin', 'win32'],
    runtime: 'trusted-signed',
    access: 'licensed',
    publisher: { id: 'xxstudio', keyId: officialKeyId },
    provides: ['platform.material@1', 'platform.transport@1'],
    configSchema: emptyConfig,
    binary: { [platKey]: 'bin/helper' },
    materialSpec: {
      channel: 'demo-licensed',
      requireReadablePlate: true,
      maxBytes: 50_000_000,
      maxFps: 30,
      codecs: ['h264', 'hevc'],
      coordinates: 'GCJ-02',
    },
  };

  const rogueManifest: DesktopPluginManifest = {
    ...officialManifest,
    id: thirdPartyPluginId,
    name: '未授权第三方原生插件',
    access: 'public',
    publisher: { id: 'thirdparty', keyId: thirdPartyKeyId },
  };

  const officialPkg = await buildSignedZip(
    join(root, 'official.zip'),
    officialManifest,
    { 'bin/helper': helperScript },
    { keyId: officialKeyId, privateKey: officialKeys.privateKey },
  );
  const roguePkg = await buildSignedZip(
    join(root, 'rogue.zip'),
    rogueManifest,
    { 'bin/helper': helperScript },
    { keyId: thirdPartyKeyId, privateKey: thirdPartyKeys.privateKey },
  );

  let revoked = false;
  let issuedToken = '';
  const downloadAuthHeaders: string[] = [];
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'https://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');

    if (reqUrl.pathname === '/catalog.json') {
      const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
      const unsignedCatalog = {
        schemaVersion: 1,
        catalogId: 'xxstudio-test-catalog',
        generatedAt: '2026-12-13T00:00:00Z',
        expiresAt: '2099-01-01T00:00:00Z',
        publisher: { id: 'xxstudio', keyId: officialKeyId },
        packages: [
          {
            id: licensedPluginId,
            name: officialManifest.name,
            description: officialManifest.description,
            access: 'licensed',
            licenseUrl: `${origin}/v1/applications`,
            latestVersion: '1.0.0',
            versions: [
              {
                version: '1.0.0',
                hostApi: '^1.0',
                runtime: 'trusted-signed',
                access: 'licensed',
                licenseUrl: `${origin}/v1/applications`,
                platforms: ['darwin', 'win32'],
                provides: officialManifest.provides,
                archiveUrl: `${origin}/packages/${licensedPluginId}/1.0.0.zip`,
                archiveBytes: officialPkg.archiveBytes.length,
                archiveSha256: officialPkg.archiveSha256,
                contentHash: officialPkg.contentHash,
                permissionsSummary: {},
                signature: officialPkg.signature,
                publisher: { id: 'xxstudio', keyId: officialKeyId },
              },
            ],
          },
          {
            id: thirdPartyPluginId,
            name: rogueManifest.name,
            access: 'public',
            latestVersion: '1.0.0',
            versions: [
              {
                version: '1.0.0',
                hostApi: '^1.0',
                runtime: 'trusted-signed',
                access: 'public',
                platforms: ['darwin', 'win32'],
                provides: rogueManifest.provides,
                archiveUrl: `${origin}/packages/${thirdPartyPluginId}/1.0.0.zip`,
                archiveBytes: roguePkg.archiveBytes.length,
                archiveSha256: roguePkg.archiveSha256,
                contentHash: roguePkg.contentHash,
                permissionsSummary: {},
                signature: roguePkg.signature,
                publisher: { id: 'thirdparty', keyId: thirdPartyKeyId },
              },
            ],
          },
        ],
      };
      const catalogSig = sign(
        null,
        Buffer.from(canonicalCatalogPayload(unsignedCatalog), 'utf8'),
        officialKeys.privateKey,
      ).toString('base64');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...unsignedCatalog, signature: catalogSig }));
      return;
    }

    if (reqUrl.pathname === '/v1/applications' && req.method === 'POST') {
      const parsed = JSON.parse(bodyText) as { pluginId: string; contact: string; purpose: string };
      assert.equal(parsed.pluginId, licensedPluginId);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, applicationId: 'app-001', status: 'pending' }));
      return;
    }

    if (reqUrl.pathname === '/v1/licenses/activate' && req.method === 'POST') {
      const parsed = JSON.parse(bodyText) as { pluginId: string; code: string; deviceHash: string };
      if (parsed.code !== 'ACT-TEST-VALID') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: '激活码无效。' }));
        return;
      }
      issuedToken = `v1.test.${parsed.deviceHash.slice(0, 8)}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          token: issuedToken,
          expiresAt: '2099-01-01T00:00:00Z',
          licenseExpiresAt: '2099-01-01T00:00:00Z',
          codePrefix: 'ACT-TEST',
          maxDevices: 2,
        }),
      );
      return;
    }

    if (reqUrl.pathname === '/v1/licenses/verify' && req.method === 'POST') {
      if (revoked) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: '授权已被管理员吊销。' }));
        return;
      }
      assert.equal(req.headers.authorization, `Bearer ${issuedToken}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ token: issuedToken, expiresAt: '2099-01-01T00:00:00Z', maxDevices: 2 }));
      return;
    }

    if (reqUrl.pathname === `/packages/${licensedPluginId}/1.0.0.zip`) {
      downloadAuthHeaders.push(String(req.headers.authorization ?? ''));
      if (req.headers.authorization !== `Bearer ${issuedToken}` || !issuedToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: '需要有效的授权票据。' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(officialPkg.archiveBytes);
      return;
    }

    if (reqUrl.pathname === `/packages/${thirdPartyPluginId}/1.0.0.zip`) {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(roguePkg.archiveBytes);
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  const profile = join(root, 'profile');

  let registry = await PluginRegistry.open({
    profile,
    builtins: builtinPlugins,
    platform: process.platform,
    trustedPublishers: {
      [officialKeyId]: officialSpki,
      [thirdPartyKeyId]: thirdPartySpki,
    },
    officialSignedKeyIds: [officialKeyId],
    allowLoopbackForTest: true,
    testCa: tls.ca,
  });
  let catalog = new PluginCatalogService(registry);

  try {
    // Offline/open-source host works with zero online submission plugins installed.
    assert.equal(registry.list().some(p => p.manifest.provides.includes('platform.transport@1')), false);
    const defaultChannels = await registry.use(snapshot => snapshot.providers('platform.material@1').map(p => p.capability.channel));
    assert.deepEqual(defaultChannels, ['offline']);

    const index = new MediaIndex(join(root, 'offline.sqlite'));
    try {
      const videoPath = join(root, 'clip.mp4');
      const photoPath = join(root, 'frame.jpg');
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath]);
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', videoPath, '-frames:v', '1', photoPath]);
      const [vidStat, phoStat] = await Promise.all([stat(videoPath), stat(photoPath)]);
      const scanId = index.beginScan(root);
      const vidFile = index.upsertMediaFile({
        path: videoPath, rootPath: root, relativePath: 'clip.mp4', name: 'clip.mp4',
        extension: 'mp4', kind: 'video', mimeType: 'video/mp4', size: vidStat.size, mtimeMs: vidStat.mtimeMs, scanId,
      }).file;
      const phoFile = index.upsertMediaFile({
        path: photoPath, rootPath: root, relativePath: 'frame.jpg', name: 'frame.jpg',
        extension: 'jpg', kind: 'photo', mimeType: 'image/jpeg', size: phoStat.size, mtimeMs: phoStat.mtimeMs, scanId,
      }).file;
      index.setMediaMetadata(vidFile.id, { capturedAt: '2026-12-13T00:00:00.000Z', durationMs: 4000 });
      const draft: ReviewDraft = {
        sourceKey: index.reviewSourceKey(phoFile.id, vidFile.id, 0),
        videoId: vidFile.id,
        videoStartTime: '2026-12-13T00:00:00.000Z',
        videoDurationSeconds: 4,
        originalPhotoTime: '2026-12-13T00:00:01.000Z',
        timeOffsetSeconds: 0,
        eventTime: '2026-12-13T00:00:01.000Z',
        fields: { plate: '京A00001', road: '示例路', direction: '北', nearbyIntersection: '', violationType: '压实线', violationCode: '1117' },
        dirty: { road: true },
        analysis: null,
        status: 'confirmed',
        gps: { source: 'manual', confirmed: true, sourceCoordinateSystem: 'WGS-84', latitude: '39.9087', longitude: '116.3975' },
        evidence: evidenceRoles.map((role, idx) => ({
          role, videoId: vidFile.id, sourceFingerprint: index.fingerprint(vidFile), offsetSeconds: idx + 0.5, manualConfirmed: true, plateReadable: true,
        })),
      };
      index.saveReview(phoFile.id, 0, draft);
      const exported = await exportCase(index, {
        photoId: phoFile.id, videoId: vidFile.id, ...draft.fields,
        eventTime: draft.eventTime, eventOffsetSeconds: 1, videoDurationSeconds: 4,
        gps: { latitude: 39.9087, longitude: 116.3975 }, evidence: draft.evidence,
      }, { outputRoot: join(root, 'exports') });
      assert.equal(exported.files.includes('upload.mp4'), true);
    } finally {
      index.close();
    }

    catalog.upsertSource({
      id: 'xxstudio-test',
      name: 'XX Studio 测试源',
      url: `${origin}/catalog.json`,
      trustedKeyIds: [officialKeyId, thirdPartyKeyId],
      enabled: true,
    });
    await catalog.refresh('xxstudio-test');

    // Non-official key cannot install trusted-signed even if present in trustedPublishers.
    await assert.rejects(
      catalog.previewRemote({ sourceId: 'xxstudio-test', pluginId: thirdPartyPluginId, version: '1.0.0' }),
      /官方签名原生扩展仅允许受信任的官方发布者密钥安装/,
    );

    // Unlicensed download rejected before fetch.
    await assert.rejects(
      catalog.previewRemote({ sourceId: 'xxstudio-test', pluginId: licensedPluginId, version: '1.0.0' }),
      /需要输入有效的授权激活码/,
    );

    // Apply -> invalid code rejected -> valid code activates & binds device.
    const appRes = await catalog.submitApplication({
      sourceId: 'xxstudio-test',
      pluginId: licensedPluginId,
      contact: 'dev@example.invalid',
      purpose: '回归测试',
    });
    assert.equal(appRes.ok, true);

    await assert.rejects(
      catalog.activateLicense({ sourceId: 'xxstudio-test', pluginId: licensedPluginId, code: 'WRONG' }),
      /激活码无效/,
    );
    const license = await catalog.activateLicense({
      sourceId: 'xxstudio-test',
      pluginId: licensedPluginId,
      code: 'ACT-TEST-VALID',
    });
    assert.equal(license.activated, true);
    assert.equal(license.codePrefix, 'ACT-TEST');
    assert.equal(license.maxDevices, 2);

    // Bearer token sent automatically on download -> Ed25519 signature verified -> binary helper executes.
    const preview = await catalog.previewRemote({ sourceId: 'xxstudio-test', pluginId: licensedPluginId, version: '1.0.0' });
    await catalog.installRemote({
      sourceId: 'xxstudio-test',
      pluginId: licensedPluginId,
      version: '1.0.0',
      expectedContentHash: preview.contentHash,
    });
    assert.ok(downloadAuthHeaders.includes(`Bearer ${issuedToken}`));

    await registry.update(licensedPluginId, { enabled: true });
    const health = await registry.health(licensedPluginId);
    assert.equal(health.ok, true);
    assert.equal(health.message, 'signed helper ready');

    // Online verify passes, then server revocation clears local token.
    const verified = await catalog.verifyLicense({ sourceId: 'xxstudio-test', pluginId: licensedPluginId });
    assert.equal(verified.activated, true);

    revoked = true;
    await assert.rejects(
      catalog.verifyLicense({ sourceId: 'xxstudio-test', pluginId: licensedPluginId }),
      /吊销/,
    );
    assert.equal(registry.licenseMeta(licensedPluginId)?.activated ?? false, false);

    // Reactivate & clear explicitly.
    await catalog.activateLicense({ sourceId: 'xxstudio-test', pluginId: licensedPluginId, code: 'ACT-TEST-VALID' });
    await catalog.clearLicense(licensedPluginId);
    assert.equal(registry.licenseMeta(licensedPluginId)?.activated ?? false, false);

    // Tampered on-disk helper binary fails reload integrity verification.
    await registry.close();
    const pkgBin = join(profile, 'plugins/packages', officialPkg.contentHash, 'bin/helper');
    await writeFile(pkgBin, Buffer.concat([helperScript, Buffer.from('\n# tampered\n')]));
    registry = await PluginRegistry.open({
      profile,
      builtins: builtinPlugins,
      platform: process.platform,
      trustedPublishers: { [officialKeyId]: officialSpki },
      officialSignedKeyIds: [officialKeyId],
      allowLoopbackForTest: true,
      testCa: tls.ca,
    });
    const listItem = registry.list().find(item => item.id === licensedPluginId);
    assert.equal(listItem?.status, 'error');
    assert.match(listItem?.reason ?? '', /插件包内容损坏|哈希不匹配|签名/);
  } finally {
    await registry.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('resolveLicenseApplyUrl supports third-party publisher portals, legacy API fallback, and rejects unsafe schemes', () => {
  // Legacy catalog pointing licenseUrl at POST API path maps to web /apply?plugin=...
  assert.equal(
    resolveLicenseApplyUrl('xxstudio.sz-suishoupai', 'https://plugins.xxstudio.xyz/v1/applications', 'https://plugins.xxstudio.xyz/catalog.json'),
    'https://plugins.xxstudio.xyz/apply?plugin=xxstudio.sz-suishoupai',
  );

  // Third-party publisher's own license / checkout page is preserved verbatim
  assert.equal(
    resolveLicenseApplyUrl('acme.custom-adapter', 'https://acme.example.com/license-portal?sku=pro', 'https://cdn.acme.example.com/catalog.json'),
    'https://acme.example.com/license-portal?sku=pro',
  );

  // Missing licenseUrl falls back to the plugin's own catalog source origin (never hardcodes official domain)
  assert.equal(
    resolveLicenseApplyUrl('acme.custom-adapter', undefined, 'https://market.acme.example.com/catalog.json'),
    'https://market.acme.example.com/apply?plugin=acme.custom-adapter',
  );

  // Unsafe schemes or credentials are rejected and do not bypass to arbitrary URLs
  assert.equal(resolveLicenseApplyUrl('acme.bad', 'javascript:alert(1)', undefined), undefined);
  assert.equal(resolveLicenseApplyUrl('acme.bad', 'http://acme.example.com/apply', undefined), undefined);
  assert.equal(resolveLicenseApplyUrl('acme.bad', 'https://user:pass@acme.example.com/apply', undefined), undefined);
});

void test('signed helper host pre-refreshes expired short-lived token, persists refreshedToken from post, and clears revoked license', async () => {
  const root = await tempDir('licensed-autorenew-');
  const tls = await createLoopbackTls(root);
  const platKey = currentBinaryPlatformKey(process.platform);
  assert.ok(platKey, 'current platform must support binary key');

  const officialKeys = generateKeyPairSync('ed25519');
  const officialSpki = officialKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const officialKeyId = 'xxstudio-test-autorenew';
  const pluginId = 'xxstudio.demo-autorenew';

  const makeToken = (deviceHash: string, expIso: string) => {
    const payloadObj = {
      ver: 1,
      lid: 'lic-auto-1',
      pid: pluginId,
      dev: deviceHash,
      iat: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
      exp: expIso,
      kid: officialKeyId,
    };
    const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = sign(null, Buffer.from(`v1.${encoded}`, 'utf8'), officialKeys.privateKey).toString('base64url');
    return `v1.${encoded}.${sig}`;
  };

  // Simulate legacy helper binary that strictly rejects expired short-lived tokens offline.
  // Also supports returning a newer `refreshedToken` on `post` to verify host persistence.
  const helperScript = Buffer.from(
    [
      '#!/bin/sh',
      `"${process.execPath}" -e "`,
      'let raw = \'\';',
      'process.stdin.setEncoding(\'utf8\');',
      'process.stdin.on(\'data\', c => raw += c);',
      'process.stdin.on(\'end\', () => {',
      '  const req = JSON.parse(raw);',
      '  const parts = String(req.licenseToken || \'\').split(\'.\');',
      '  if (parts.length !== 3) { process.stdout.write(JSON.stringify({ ok: false, error: { kind: \'failed\', message: \'invalid token\' } })); return; }',
      '  const payload = JSON.parse(Buffer.from(parts[1], \'base64url\').toString(\'utf8\'));',
      '  if (Date.parse(payload.exp) <= Date.now()) {',
      '    process.stdout.write(JSON.stringify({ ok: false, error: { kind: \'failed\', message: \'授权票据已过期，请在插件市场续期或重新激活。\' } }));',
      '    return;',
      '  }',
      '  if (req.action === \'post\') {',
      '    const out = { ok: true, data: { echoedPath: req.post.path } };',
      '    if (req.post.body && req.post.body.emitRefreshedToken) out.refreshedToken = req.post.body.emitRefreshedToken;',
      '    process.stdout.write(JSON.stringify(out));',
      '    return;',
      '  }',
      '  process.stdout.write(JSON.stringify({ ok: true, health: { ok: true, status: \'ready\', message: \'ok\' } }));',
      '});',
      '"',
    ].join('\n'),
    'utf8',
  );

  const manifest: DesktopPluginManifest = {
    id: pluginId,
    name: '自动续期演示插件',
    version: '1.0.0',
    description: '测试短期票据自动续期',
    hostApi: '^1.0',
    platforms: ['darwin', 'win32'],
    runtime: 'trusted-signed',
    access: 'licensed',
    publisher: { id: 'xxstudio', keyId: officialKeyId },
    provides: ['platform.material@1', 'platform.transport@1'],
    configSchema: emptyConfig,
    binary: { [platKey]: 'bin/helper' },
    materialSpec: {
      channel: 'demo-autorenew',
      requireReadablePlate: true,
      maxBytes: 50_000_000,
      maxFps: 30,
      codecs: ['h264', 'hevc'],
      coordinates: 'GCJ-02',
    },
  };

  const pkg = await buildSignedZip(
    join(root, 'autorenew.zip'),
    manifest,
    { 'bin/helper': helperScript },
    { keyId: officialKeyId, privateKey: officialKeys.privateKey },
  );

  let revoked = false;
  let verifyCalls = 0;
  let latestIssuedExp = '';
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'https://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const port = (server.address() as { port: number }).port;
    const origin = `https://127.0.0.1:${port}`;

    if (reqUrl.pathname === '/catalog.json') {
      const unsignedCatalog = {
        schemaVersion: 1,
        catalogId: 'xxstudio-test-autorenew-catalog',
        generatedAt: '2026-12-13T00:00:00Z',
        expiresAt: '2099-01-01T00:00:00Z',
        publisher: { id: 'xxstudio', keyId: officialKeyId },
        packages: [
          {
            id: pluginId,
            name: manifest.name,
            access: 'licensed',
            licenseUrl: `${origin}/v1/applications`,
            latestVersion: '1.0.0',
            versions: [
              {
                version: '1.0.0',
                hostApi: '^1.0',
                runtime: 'trusted-signed',
                access: 'licensed',
                licenseUrl: `${origin}/v1/applications`,
                platforms: ['darwin', 'win32'],
                provides: manifest.provides,
                archiveUrl: `${origin}/packages/${pluginId}/1.0.0.zip`,
                archiveBytes: pkg.archiveBytes.length,
                archiveSha256: pkg.archiveSha256,
                contentHash: pkg.contentHash,
                permissionsSummary: {},
                signature: pkg.signature,
                publisher: { id: 'xxstudio', keyId: officialKeyId },
              },
            ],
          },
        ],
      };
      const catalogSig = sign(
        null,
        Buffer.from(canonicalCatalogPayload(unsignedCatalog), 'utf8'),
        officialKeys.privateKey,
      ).toString('base64');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...unsignedCatalog, signature: catalogSig }));
      return;
    }

    if (reqUrl.pathname === '/v1/licenses/activate' && req.method === 'POST') {
      const parsed = JSON.parse(bodyText) as { deviceHash: string };
      const exp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        token: makeToken(parsed.deviceHash, exp),
        expiresAt: exp,
        licenseExpiresAt: '2099-01-01T00:00:00Z',
        codePrefix: 'MYGO-****-AUTO',
        maxDevices: 2,
      }));
      return;
    }

    if (reqUrl.pathname === '/v1/licenses/verify' && req.method === 'POST') {
      verifyCalls += 1;
      if (revoked) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: '授权已被管理员吊销。' }));
        return;
      }
      const parsed = JSON.parse(bodyText) as { deviceHash: string };
      latestIssuedExp = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        token: makeToken(parsed.deviceHash, latestIssuedExp),
        expiresAt: latestIssuedExp,
        licenseExpiresAt: '2099-01-01T00:00:00Z',
        maxDevices: 2,
      }));
      return;
    }

    if (reqUrl.pathname === `/packages/${pluginId}/1.0.0.zip`) {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(pkg.archiveBytes);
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
    platform: process.platform,
    trustedPublishers: { [officialKeyId]: officialSpki },
    officialSignedKeyIds: [officialKeyId],
    allowLoopbackForTest: true,
    testCa: tls.ca,
  });
  const catalog = new PluginCatalogService(registry);

  try {
    catalog.upsertSource({
      id: 'xxstudio-autorenew',
      name: 'XX Studio 自动续期测试源',
      url: `${origin}/catalog.json`,
      trustedKeyIds: [officialKeyId],
      enabled: true,
    });
    await catalog.refresh('xxstudio-autorenew');
    await catalog.activateLicense({ sourceId: 'xxstudio-autorenew', pluginId, code: 'MYGO-AUTO-TEST-0001' });
    const preview = await catalog.previewRemote({ sourceId: 'xxstudio-autorenew', pluginId, version: '1.0.0' });
    await catalog.installRemote({ sourceId: 'xxstudio-autorenew', pluginId, version: '1.0.0', expectedContentHash: preview.contentHash });
    await registry.update(pluginId, { enabled: true });

    // 1. Replace stored token with an expired short-lived token (while licenseExpiresAt is still 2099).
    const expiredExp = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    registry.saveLicenseRecord(pluginId, {
      token: makeToken(registry.deviceHash(), expiredExp),
      expiresAt: expiredExp,
      licenseExpiresAt: '2099-01-01T00:00:00Z',
      codePrefix: 'MYGO-****-AUTO',
      sourceId: 'xxstudio-autorenew',
      maxDevices: 2,
    });
    const metaBefore = registry.licenseMeta(pluginId);
    assert.equal(metaBefore?.activated, true);
    assert.equal(metaBefore?.tokenExpired, true);

    const dummySession = {
      token: 't', name: 'u', mobile: '1', id_card: '1', wechat_unionid: 'u',
      wechat_openid: '', wechat_mini_openid: 'm', is_real_name: 0, queryToken: 'q',
    };

    // Host pre-refreshes expired token before invoking legacy helper binary -> succeeds transparently.
    const postResult = await registry.use(async snapshot => {
      const tr = snapshot.providers('platform.transport@1').find(p => p.ref.id === pluginId);
      assert.ok(tr);
      return tr.capability.client(dummySession).post('report/pageQueryList', { current_page: 1 });
    });
    assert.deepEqual(postResult, { echoedPath: 'report/pageQueryList' });
    assert.equal(verifyCalls, 1);
    const metaAfterRenew = registry.licenseMeta(pluginId);
    assert.equal(metaAfterRenew?.activated, true);
    assert.equal(metaAfterRenew?.tokenExpired, undefined);
    assert.equal(metaAfterRenew?.expiresAt, latestIssuedExp);

    // 2. When helper emits refreshedToken during post, host persists token and syncs meta.expiresAt.
    const rotatedExp = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
    const rotatedToken = makeToken(registry.deviceHash(), rotatedExp);
    await registry.use(async snapshot => {
      const tr = snapshot.providers('platform.transport@1').find(p => p.ref.id === pluginId);
      assert.ok(tr);
      return tr.capability.client(dummySession).post('report/submit', { emitRefreshedToken: rotatedToken });
    });
    assert.equal(registry.readLicenseToken(pluginId), rotatedToken);
    assert.equal(registry.licenseMeta(pluginId)?.expiresAt, rotatedExp);

    // 3. When short-lived token is expired and server reports 403 revoked, post fails and clears local license.
    revoked = true;
    registry.saveLicenseRecord(pluginId, {
      token: makeToken(registry.deviceHash(), expiredExp),
      expiresAt: expiredExp,
      licenseExpiresAt: '2099-01-01T00:00:00Z',
      codePrefix: 'MYGO-****-AUTO',
      sourceId: 'xxstudio-autorenew',
      maxDevices: 2,
    });
    await assert.rejects(
      registry.use(async snapshot => {
        const tr = snapshot.providers('platform.transport@1').find(p => p.ref.id === pluginId);
        assert.ok(tr);
        return tr.capability.client(dummySession).post('report/pageQueryList', { current_page: 1 });
      }),
      /吊销/,
    );
    assert.equal(registry.licenseMeta(pluginId)?.activated ?? false, false);
  } finally {
    await registry.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});
