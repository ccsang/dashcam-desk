import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DesktopPluginManifest, PlatformTransportClient } from '../lib/plugins/contracts.ts';
import { validateManifest } from '../lib/plugins/manifest.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { maskProfilePreview } from '../lib/submission/check-session.ts';
import { LocalSubmissionProfileStore } from '../lib/submission/profile-store.ts';
import { localSubmissionAdapter, SubmissionQueue } from '../lib/submission/queue.ts';
import type { SubmissionSession } from '../lib/submission/types.ts';

function validTransportManifest(overrides: Partial<DesktopPluginManifest> = {}): DesktopPluginManifest {
  return {
    id: 'xxstudio.mock-transport',
    name: 'Mock Transport',
    version: '1.1.0',
    hostApi: '^1.0',
    minHostVersion: '0.2.1',
    platforms: ['darwin', 'win32'],
    runtime: 'trusted-signed',
    provides: ['platform.material@1', 'platform.transport@1'],
    binary: {
      'darwin-arm64': 'bin/helper-darwin-arm64',
      'win32-x64': 'bin/helper-win32-x64.exe',
    },
    publisher: { id: 'xxstudio', keyId: 'xxstudio-official-2026' },
    configSchema: { type: 'object', properties: {}, additionalProperties: false },
    materialSpec: {
      channel: 'mock',
      requireReadablePlate: true,
      maxFps: 30,
      codecs: ['h264'],
      coordinates: 'GCJ-02',
    },
    onboarding: {
      prereqTitle: 'Trigger login state first',
      prereqSteps: [
        { title: 'Sign in', detail: 'Open desktop client and sign in.' },
        { title: 'Flush storage', detail: 'Exit mini program so storage flushes.' },
      ],
      prereqWarnings: ['Viewing history list alone does not write a token.'],
      pathHints: [
        { platform: 'darwin', label: 'macOS Path', path: '~/Library/Containers/example' },
        { platform: 'win32', label: 'Windows Path', path: '%APPDATA%\\Tencent\\xwechat' },
      ],
      postSuccessTips: ['Do not reopen the form page after capturing token.'],
      supportsDirectoryPick: true,
      supportsAutoProfile: true,
    },
    ...overrides,
  };
}

test('validateManifest validates transport onboarding metadata and rejects non-transport onboarding', () => {
  const manifest = validateManifest(validTransportManifest(), '0.2.1', true, false, true);
  assert.equal(manifest.onboarding?.prereqSteps.length, 2);
  assert.equal(manifest.onboarding?.supportsAutoProfile, true);

  assert.throws(
    () =>
      validateManifest(
        {
          id: 'local.geo.bad',
          name: 'Bad Geo',
          version: '1.0.0',
          hostApi: '^1.0',
          runtime: 'quickjs-wasm',
          entry: 'index.js',
          provides: ['geo.provider@1'],
          capabilities: ['reverse-geocode'],
          coordinateSystem: 'WGS-84',
          configSchema: { type: 'object', properties: {}, additionalProperties: false },
          onboarding: {
            prereqSteps: [{ title: 'Invalid', detail: 'Geo plugins cannot declare onboarding.' }],
          },
        },
        '0.2.1',
        true,
      ),
    /扩展点声明不匹配/u,
  );
});

test('maskProfilePreview masks Chinese names, phone numbers, and ID cards safely', () => {
  const masked = maskProfilePreview({
    name: '陈测试',
    mobile: '13800138000',
    id_card: '440300199001011234',
    is_real_name: 1,
  });
  assert.deepEqual(masked, {
    nameMasked: '陈**',
    mobileMasked: '138****8000',
    idCardMasked: '440***********1234',
    isRealName: 1,
  });
});

test('SubmissionQueue extracts auto-discovered profile from local-check and saves session without manual JSON', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'onboarding-queue-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const profileStore = new LocalSubmissionProfileStore(join(root, 'profile.json'));
  const validToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

  const makeClient = (session: SubmissionSession): PlatformTransportClient => ({
    session,
    async post(path) {
      assert.equal(path, 'report/pageQueryList');
      return { rows: [], total: 0 };
    },
  });

  const queue = new SubmissionQueue(
    index,
    localSubmissionAdapter(index, async () => ''),
    fetch,
    profileStore,
    undefined,
    undefined,
    () => ({
      adapter: {
        materialId: 'xxstudio.mock',
        client: makeClient,
        async upload() {
          return {};
        },
      },
      release() {},
    }),
  );

  let restoredQueue: SubmissionQueue | undefined;
  try {
    const partial = await queue.checkLocalToken(validToken, { name: '缺字段' });
    assert.equal(partial.status, 'valid');
    assert.equal(partial.profileReady, false);
    assert.equal(partial.autoProfileReady, false);
    assert.equal(profileStore.load(), null);

    const discovered = await queue.checkLocalToken(validToken, {
      id: '999',
      name: '陈测试',
      mobile: '13800138000',
      id_card: '440300199001011234',
      wechat_unionid: 'union_synthetic_123',
      wechat_openid: null,
      wechat_mini_openid: 'mini_synthetic_456',
      is_real_name: 1,
    });
    assert.equal(discovered.status, 'valid');
    assert.equal(discovered.profileReady, false);
    assert.equal(discovered.autoProfileReady, true);
    assert.equal(discovered.profilePreview?.nameMasked, '陈**');
    // Profile is staged only until explicit confirmation.
    assert.equal(profileStore.load(), null);

    const updated = await queue.updateToken(undefined, { useDiscoveredProfile: true });
    assert.equal(updated.status, 'valid');
    assert.equal(queue.auth().ready, true);
    assert.equal(queue.auth().profileReady, true);
    assert.equal(queue.auth().profilePreview?.mobileMasked, '138****8000');
    assert.equal(profileStore.load()?.name, '陈测试');
    assert.equal(profileStore.loadSession()?.token, validToken);

    restoredQueue = new SubmissionQueue(
      index,
      localSubmissionAdapter(index, async () => ''),
      fetch,
      new LocalSubmissionProfileStore(join(root, 'profile.json')),
    );
    assert.equal(restoredQueue.auth().ready, true);
    assert.equal(restoredQueue.tokenForDisplay(), validToken);
    restoredQueue.clearSession();
    assert.equal(profileStore.loadSession(), null);
    assert.equal(profileStore.load(), null);
  } finally {
    restoredQueue?.stop();
    queue.stop();
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});
