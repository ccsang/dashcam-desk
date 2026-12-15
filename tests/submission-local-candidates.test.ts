import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { LocalTokenReadResult, PlatformTransportClient } from '../lib/plugins/contracts.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { collectLocalTokenCandidates, verifyLocalTokenCandidates } from '../lib/submission/local-token-candidates.ts';
import { LocalSubmissionProfileStore } from '../lib/submission/profile-store.ts';
import { localSubmissionAdapter, SubmissionQueue } from '../lib/submission/queue.ts';
import { SubmissionError, type SubmissionSession } from '../lib/submission/types.ts';

test('verifyLocalTokenCandidates falls back to second candidate when first token is expired and preserves discovered profile', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'local-candidates-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const profileStore = new LocalSubmissionProfileStore(join(root, 'profile.json'));
  const expiredToken = '11111111111111111111111111111111';
  const validToken = '22222222222222222222222222222222';

  const makeClient = (session: SubmissionSession): PlatformTransportClient => ({
    session,
    async post() {
      if (session.token === expiredToken) {
        throw new SubmissionError('auth', '登录已失效');
      }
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
        materialId: 'xxstudio.sz-suishoupai',
        client: makeClient,
        async upload() {
          return {};
        },
      },
      release() {},
    }),
  );

  try {
    const rec: LocalTokenReadResult = {
      status: 'found',
      token: expiredToken,
      sourcePath: '/tmp/old-profile',
      candidates: [
        {
          token: expiredToken,
          sourcePath: '/tmp/old-profile',
          userInfo: {
            id: '1',
            name: '旧账号',
            mobile: '13800000001',
            id_card: '440300199001010001',
            wechat_unionid: 'u-old',
            wechat_openid: '',
            wechat_mini_openid: 'm-old',
            is_real_name: 1,
          },
        },
        {
          token: validToken,
          sourcePath: '/tmp/new-profile',
          userInfo: {
            id: '2',
            name: '新账号',
            mobile: '13800000002',
            id_card: '440300199001010002',
            wechat_unionid: 'u-new',
            wechat_openid: '',
            wechat_mini_openid: 'm-new',
            is_real_name: 1,
          },
        },
        {
          token: validToken.toUpperCase(),
          sourcePath: '/tmp/dup-profile',
        },
      ],
    };

    const deduped = collectLocalTokenCandidates(rec);
    assert.equal(deduped.length, 2);

    const verified = await verifyLocalTokenCandidates(rec, (token, userInfo) =>
      queue.checkLocalToken(token, userInfo),
    );
    assert.ok(verified);
    assert.equal(verified.check.status, 'valid');
    assert.equal(verified.matchedCandidate.token, validToken);
    assert.equal(verified.matchedCandidate.sourcePath, '/tmp/new-profile');

    await queue.updateToken(undefined, { useDiscoveredProfile: true });
    assert.equal(queue.tokenForDisplay(), validToken);
    assert.equal(profileStore.load()?.name, '新账号');
  } finally {
    queue.stop();
    index.close();
    await rm(root, { recursive: true, force: true });
  }
});
