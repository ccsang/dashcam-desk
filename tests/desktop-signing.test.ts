import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  assertDesktopUpgradeIdentity,
  desktopSignOptions,
  loadDesktopSigning,
  parseSigningIdentities,
  selectSigningIdentity,
} from '../scripts/desktop-signing.mjs';

const development = { identity: 'A'.repeat(40), name: 'Apple Development: Test (TEAM)' };
const distribution = { identity: 'B'.repeat(40), name: 'Developer ID Application: Test (TEAM)' };
const ios = { identity: 'C'.repeat(40), name: 'iPhone Distribution: Test (TEAM)' };

void test('signing identity discovery excludes invalid certificates and prefers Mac distribution identities', () => {
  const parsed = parseSigningIdentities([
    `  1) ${development.identity} "${development.name}"`,
    `  2) ${distribution.identity} "${distribution.name}"`,
    `  3) ${ios.identity} "${ios.name}"`,
    `  4) ${'D'.repeat(40)} "Expired certificate" (CSSMERR_TP_CERT_EXPIRED)`,
    '     3 valid identities found',
  ].join('\n'));
  assert.deepEqual(parsed, [development, distribution, ios]);
  assert.deepEqual(selectSigningIdentity(parsed), { ...distribution, type: 'distribution' });
  assert.deepEqual(selectSigningIdentity([development, ios]), { ...development, type: 'development' });
});

void test('signing never silently changes a configured certificate or uses an ambiguous identity', () => {
  assert.throws(() => selectSigningIdentity([development], '-'), /临时签名/u);
  assert.throws(() => selectSigningIdentity([development], distribution.identity), /不可用/u);
  assert.throws(() => selectSigningIdentity([development, { ...development, identity: 'D'.repeat(40) }]), /唯一/u);
  assert.throws(() => selectSigningIdentity([ios], ios.identity), /iOS/u);
  assert.throws(() => selectSigningIdentity([]), /证书/u);
  assert.deepEqual(selectSigningIdentity([development, distribution], development.identity.toLowerCase()),
    { ...development, type: 'development' });
  const local = { identity: 'E'.repeat(40), name: 'Evidence Desk Local Signing' };
  assert.deepEqual(selectSigningIdentity([local], local.identity), { ...local, type: 'development' });
});

void test('sign options use certificate validation and hardened runtime without provisioning unrelated identities', () => {
  const options = desktopSignOptions({ ...development, type: 'development' });
  assert.equal(options.identity, development.identity);
  assert.equal(options.identityValidation, true);
  assert.equal(options.preAutoEntitlements, false);
  assert.equal(options.preEmbedProvisioningProfile, false);
  assert.deepEqual(options.optionsForFile(), { hardenedRuntime: true, timestamp: 'none' });
  const release = desktopSignOptions({ ...distribution, type: 'distribution' });
  assert.deepEqual(release.optionsForFile(), { hardenedRuntime: true });
});

void test('missing signing configuration fails instead of falling back to ad hoc signing', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'missing-signing-'));
  try {
    await assert.rejects(loadDesktopSigning({ ACCIDANT_DESKTOP_SIGNING_CONFIG: join(temporary, 'missing.json') }), /desktop:signing/u);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('old ad hoc identities require an explicit one-time migration', () => {
  const signature = { adHoc: true, requirement: `cdhash H"${'a'.repeat(40)}"` };
  assert.throws(() => assertDesktopUpgradeIdentity(signature, '/unused.app'), /allow-signing-migration/u);
  assert.deepEqual(assertDesktopUpgradeIdentity(signature, '/unused.app', true), { migration: true });
  assert.deepEqual(assertDesktopUpgradeIdentity(null, '/unused.app'), { migration: false });
});
