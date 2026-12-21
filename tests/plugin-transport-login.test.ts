import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  authRecoveryFor,
  authRecoveryMessage,
  LOCAL_ONLY_TARGET,
  loginTransport,
  resolveSubmissionTransportTarget,
  showTransportLogin,
  type TransportCandidate,
} from '../lib/submission/transport-target.ts';

const root = join(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

const transportA: TransportCandidate = { pluginId: 'provider.a.transport', materialId: 'provider.a.material' };
const transportB: TransportCandidate = { pluginId: 'provider.b.transport', materialId: 'provider.b.material' };

void test('resolves login transport from default material or falls back to first active transport', () => {
  assert.deepEqual(loginTransport([transportA, transportB], 'provider.b.material'), transportB);
  assert.deepEqual(loginTransport([transportA, transportB], 'missing.material'), transportA);
  assert.deepEqual(loginTransport([transportA, transportB]), transportA);
  assert.equal(loginTransport([]), undefined);
});

void test('resolves submission transport targets without falling back to another provider', () => {
  // 1) Bound A while A is the active login channel -> ready
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      boundTransportId: transportA.pluginId,
    }),
    { pluginId: transportA.pluginId, status: 'ready' },
  );

  // 2) Bound A when only B is active -> unavailable (never reroutes to B)
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportB],
      defaultMaterialId: transportB.materialId,
      boundTransportId: transportA.pluginId,
    }),
    { pluginId: transportA.pluginId, status: 'unavailable' },
  );

  // 3) Target material has no active transport -> null pluginId + unavailable
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: 'matB',
    }),
    { pluginId: null, materialId: 'matB', status: 'unavailable' },
  );

  // 4) Both active, default matA, target matB -> B with other_login
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: transportB.materialId,
    }),
    { pluginId: transportB.pluginId, materialId: transportB.materialId, status: 'other_login' },
  );

  // 5) No target -> default login transport; missing default -> first active transport
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportB.materialId,
    }),
    { pluginId: transportB.pluginId, status: 'ready' },
  );
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: 'missing.material',
    }),
    { pluginId: transportA.pluginId, status: 'ready' },
  );

  // 6) local-only sentinel keeps existing default login channel routing
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: LOCAL_ONLY_TARGET,
    }),
    { pluginId: transportA.pluginId, status: 'ready' },
  );

  // 7) Persisted binding takes precedence over later draft target change
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: transportB.materialId,
      boundTransportId: transportA.pluginId,
    }),
    { pluginId: transportA.pluginId, materialId: transportB.materialId, status: 'ready' },
  );

  // 8) No active transports -> unavailable
  assert.deepEqual(
    resolveSubmissionTransportTarget({ transports: [] }),
    { pluginId: null, status: 'unavailable' },
  );

  // 9) Export snapshot overrides mutable draft; unknown export snapshot pauses
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: transportB.materialId,
      exportSnapshot: { transportId: transportA.pluginId },
    }),
    { pluginId: transportA.pluginId, status: 'ready' },
  );
  assert.deepEqual(
    resolveSubmissionTransportTarget({
      transports: [transportA, transportB],
      defaultMaterialId: transportA.materialId,
      targetMaterialId: transportA.materialId,
      exportSnapshot: 'unknown',
    }),
    { pluginId: null, status: 'unavailable' },
  );
});

void test('maps target status to auth recovery action and distinct non-empty guidance', () => {
  assert.deepEqual(authRecoveryFor({ pluginId: transportA.pluginId, status: 'ready' }), { kind: 'login' });
  assert.equal(authRecoveryMessage({ kind: 'login' }), '');

  const unavailable = authRecoveryFor({ pluginId: transportA.pluginId, status: 'unavailable' });
  const missing = authRecoveryFor(undefined);
  const otherLogin = authRecoveryFor({ pluginId: transportB.pluginId, status: 'other_login' });

  assert.deepEqual(unavailable, { kind: 'plugin_settings', reason: 'unavailable' });
  assert.deepEqual(missing, { kind: 'plugin_settings', reason: 'unavailable' });
  assert.deepEqual(otherLogin, { kind: 'plugin_settings', reason: 'other_login' });

  const unavailableMsg = authRecoveryMessage(unavailable);
  const otherLoginMsg = authRecoveryMessage(otherLogin);
  assert.ok(unavailableMsg.length > 0);
  assert.ok(otherLoginMsg.length > 0);
  assert.notEqual(unavailableMsg, otherLoginMsg);
});

void test('scopes plugin login entry strictly to active login transport provider and keeps secret-free view', () => {
  assert.equal(
    showTransportLogin({
      pluginId: transportA.pluginId,
      provides: ['platform.transport@1'],
      transportAvailable: true,
      loginTransportId: transportA.pluginId,
    }),
    true,
  );
  assert.equal(
    showTransportLogin({
      pluginId: transportA.pluginId,
      provides: ['platform.transport@1'],
      transportAvailable: false,
      loginTransportId: transportA.pluginId,
    }),
    false,
  );
  assert.equal(
    showTransportLogin({
      pluginId: transportB.pluginId,
      provides: ['platform.transport@1'],
      transportAvailable: true,
      loginTransportId: transportA.pluginId,
    }),
    false,
  );
  assert.equal(
    showTransportLogin({
      pluginId: transportA.pluginId,
      provides: ['platform.material@1'],
      transportAvailable: true,
      loginTransportId: transportA.pluginId,
    }),
    false,
  );

  // Target view only contains routing IDs and status, never secret/token fields.
  const target = resolveSubmissionTransportTarget({
    transports: [transportA, transportB],
    defaultMaterialId: transportA.materialId,
    targetMaterialId: transportB.materialId,
  });
  const allowedKeys = new Set(['pluginId', 'materialId', 'status']);
  assert.ok(Object.keys(target).every((key) => allowedKeys.has(key)));
});

void test('dashboard settings card links to plugin settings without duplicating login or token view', () => {
  const dashboard = read('components/dashboard.tsx');
  assert.doesNotMatch(dashboard, /平台提交登录/u);
  assert.doesNotMatch(dashboard, /submissions\.(login|viewToken)/u);
  const settingsCard = dashboard.match(/<h2[^>]*>插件设置<\/h2>[\s\S]*?<\/section>/u)?.[0] ?? '';
  assert.ok(settingsCard.length > 0, 'expected generic 插件设置 navigation card');
  assert.doesNotMatch(settingsCard, /更新登录|查看 token/u);

  const login = read('components/plugin-transport-login.tsx');
  assert.doesNotMatch(login, /viewToken|查看 token/u);
});
