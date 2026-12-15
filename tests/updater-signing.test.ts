import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildGoLdflags,
  resolveUpdaterConfig,
  resolveUpdaterTarget,
} from '../desktop/mygo/package-options.mjs';
import {
  generateUpdateKeypair,
  injectReleaseNotes,
  packageAndSignUpdate,
  signSha256Digest,
  verifySha256Digest,
  verifyUpdateManifest,
} from '../scripts/sign-mygo-update.mjs';

void test('Ed25519 updater keypair signs and verifies SHA-256 digests and rejects tampering', () => {
  const { publicKey, privateKey } = generateUpdateKeypair();
  assert.equal(Buffer.from(publicKey, 'base64').length, 32);
  assert.equal(Buffer.from(privateKey, 'base64').length, 64);

  const digest = createHash('sha256').update('dashcam-desk-payload').digest();
  const sig = signSha256Digest(digest, privateKey);
  assert.equal(verifySha256Digest(digest, sig, publicKey), true);

  // Also accept 32-byte seed Base64 private keys.
  const seedOnly = Buffer.from(privateKey, 'base64').subarray(0, 32).toString('base64');
  assert.equal(verifySha256Digest(digest, signSha256Digest(digest, seedOnly), publicKey), true);

  const tampered = createHash('sha256').update('dashcam-desk-tampered').digest();
  assert.equal(verifySha256Digest(tampered, sig, publicKey), false);
});

void test('packageAndSignUpdate packages macOS and Windows payloads cleanly and verifies manifests', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dashcam-updater-sign-'));
  try {
    const { publicKey, privateKey } = generateUpdateKeypair();

    const appBundle = join(work, 'mac-in', 'Dashcam Desk.app');
    await mkdir(join(appBundle, 'Contents', 'MacOS'), { recursive: true });
    await writeFile(join(appBundle, 'Contents', 'MacOS', 'evidence-mygo'), 'binary-stub');

    const macOut = join(work, 'mac-out');
    const macRes = await packageAndSignUpdate({
      target: 'darwin-arm64',
      version: '0.2.2',
      inputPath: appBundle,
      outputDir: macOut,
      downloadBaseUrl: 'https://github.com/ccsang/dashcam-desk/releases/download/v0.2.2',
      privateKeyBase64: privateKey,
      notes: 'Initial signed update',
    });

    const verifiedMac = await verifyUpdateManifest({
      manifestPath: macRes.manifestPath,
      archivePath: macRes.archivePath,
      publicKeyBase64: publicKey,
    });
    assert.equal(verifiedMac.version, '0.2.2');
    assert.equal(
      verifiedMac.url,
      'https://github.com/ccsang/dashcam-desk/releases/download/v0.2.2/dashcam-desk-v0.2.2-darwin-arm64.tar.gz',
    );
    const macTarList = execFileSync('tar', ['-tzf', macRes.archivePath], { encoding: 'utf8' });
    assert.match(macTarList, /^Dashcam Desk\.app\//mu);

    const winDir = join(work, 'win-in', 'Dashcam Desk');
    await mkdir(join(winDir, 'resources'), { recursive: true });
    await mkdir(join(winDir, 'Dashcam Desk-data'), { recursive: true });
    await writeFile(join(winDir, 'dashcam-desk.exe'), 'exe-stub');
    await writeFile(join(winDir, 'portable.flag'), '1');
    await writeFile(join(winDir, '.mygo-files'), 'dashcam-desk.exe');
    await writeFile(join(winDir, 'Dashcam Desk-data', 'secret.db'), 'keep-user-data');
    await writeFile(join(winDir, 'resources', 'server.mjs'), 'console.log(1);');

    const winOut = join(work, 'win-out');
    const winRes = await packageAndSignUpdate({
      target: 'windows-amd64',
      version: '0.2.2',
      inputPath: winDir,
      outputDir: winOut,
      downloadBaseUrl: 'https://github.com/ccsang/dashcam-desk/releases/download/v0.2.2',
      privateKeyBase64: privateKey,
    });
    await verifyUpdateManifest({
      manifestPath: winRes.manifestPath,
      archivePath: winRes.archivePath,
      publicKeyBase64: publicKey,
    });

    const winTarList = execFileSync('tar', ['-tzf', winRes.archivePath], { encoding: 'utf8' });
    assert.match(winTarList, /^dashcam-desk\.exe$/mu);
    assert.doesNotMatch(winTarList, /portable\.flag/u);
    assert.doesNotMatch(winTarList, /Dashcam Desk-data/u);
    assert.doesNotMatch(winTarList, /\.mygo-files/u);

    // Inject release notes afterwards and confirm manifest stays valid for archive signature.
    await injectReleaseNotes({ dir: winOut, notes: '## What Changed\n- Online updater' });
    const updatedManifest = JSON.parse(await readFile(winRes.manifestPath, 'utf8'));
    assert.equal(updatedManifest.notes, '## What Changed\n- Online updater');
    await verifyUpdateManifest({
      manifestPath: winRes.manifestPath,
      archivePath: winRes.archivePath,
      publicKeyBase64: publicKey,
    });

    // Tampered archive fails verification.
    await writeFile(winRes.archivePath, 'corrupted-bytes');
    await assert.rejects(() =>
      verifyUpdateManifest({
        manifestPath: winRes.manifestPath,
        archivePath: winRes.archivePath,
        publicKeyBase64: publicKey,
      }),
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

void test('resolveUpdaterConfig and buildGoLdflags inject MyGo feed/key for production only', async () => {
  const repoRoot = join(import.meta.dirname, '..');
  assert.equal(resolveUpdaterTarget('darwin', 'x64'), 'darwin-amd64');
  assert.equal(resolveUpdaterTarget('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(resolveUpdaterTarget('win32', 'x64'), 'windows-amd64');

  const disabled = await resolveUpdaterConfig({
    root: repoRoot,
    target: 'darwin-arm64',
    production: false,
    env: {},
  });
  assert.equal(disabled.enabled, false);

  const enabled = await resolveUpdaterConfig({
    root: repoRoot,
    target: 'windows-amd64',
    production: true,
    env: {},
  });
  assert.equal(enabled.enabled, true);
  assert.equal(
    enabled.feedUrl,
    'https://github.com/ccsang/dashcam-desk/releases/latest/download/update-windows-amd64.json',
  );
  assert.equal(Buffer.from(enabled.publicKey, 'base64').length, 32);

  const ldflags = buildGoLdflags({
    production: true,
    platform: 'darwin',
    shortVersion: '0.2.2',
    bundleId: 'com.accidant.desktop.mygo',
    updater: enabled,
  });
  assert.match(ldflags, /-X main\.appChannel=production/);
  assert.match(ldflags, /-X github\.com\/egoist\/mygo\.production=1/);
  assert.match(ldflags, /-X github\.com\/egoist\/mygo\.packageVersion=0\.2\.2/);
  assert.match(ldflags, /-X github\.com\/egoist\/mygo\.packageUpdateFeed=https:\/\/github\.com\/ccsang\/dashcam-desk\/releases\/latest\/download\/update-windows-amd64\.json/);
  assert.match(ldflags, /-X github\.com\/egoist\/mygo\.packageUpdateKey=/);
  assert.match(ldflags, /-X main\.appUpdateFeed=/);
  assert.match(ldflags, /-X main\.appUpdatePublicKey=/);

  const devLdflags = buildGoLdflags({
    production: false,
    platform: 'darwin',
    shortVersion: '0.2.2',
    bundleId: 'com.accidant.desktop.mygo',
    updater: disabled,
  });
  assert.doesNotMatch(devLdflags, /github\.com\/egoist\/mygo\.production=1/);
});
