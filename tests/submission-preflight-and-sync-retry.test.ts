import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { emptyConfig, type PlatformTransport, type PlatformTransportClient } from '../lib/plugins/contracts.ts';
import { signedHelperDefinition } from '../lib/plugins/signed-helper.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { caseSubmissionBlock } from '../lib/submission/case-lock.ts';
import { SubmissionQueue, type SubmissionAdapter, type SubmissionStore } from '../lib/submission/queue.ts';
import { findRemoteReport } from '../lib/submission/sync.ts';
import { SubmissionError, type SubmissionJob, type SubmissionSession } from '../lib/submission/types.ts';

const dummySession: SubmissionSession = {
  token: '0'.repeat(32),
  name: '测试员',
  mobile: '13800000000',
  id_card: '440300199001010000',
  wechat_unionid: 'union-test',
  wechat_openid: '',
  wechat_mini_openid: 'mini-test',
  is_real_name: 1,
};

const dummyDraft: ReviewDraft = {
  sourceKey: 'src-key-1',
  videoId: 'vid-1',
  videoStartTime: '2026-12-29T10:00:00.000Z',
  videoDurationSeconds: 20,
  originalPhotoTime: '2026-12-29T10:00:05.000Z',
  timeOffsetSeconds: 0,
  eventTime: '2026-12-29T10:00:05.000Z',
  fields: {
    province: '广东省',
    city: '深圳市',
    district: '南山区',
    plate: '粤BTEST0',
    road: '示例路',
    direction: '东',
    nearbyIntersection: '示例路口',
    violationType: '不按规定使用转向灯',
    violationCode: '81001',
  },
  dirty: {},
  analysis: null,
  status: 'confirmed',
  gps: {
    source: 'manual',
    confirmed: true,
    sourceCoordinateSystem: 'WGS-84',
    latitude: '22.54',
    longitude: '113.94',
  },
  evidence: [
    { role: 'before', videoId: 'vid-1', sourceFingerprint: 'fp-1', offsetSeconds: 1, manualConfirmed: true, plateReadable: true },
    { role: 'during', videoId: 'vid-1', sourceFingerprint: 'fp-1', offsetSeconds: 5, manualConfirmed: true, plateReadable: true },
    { role: 'after', videoId: 'vid-1', sourceFingerprint: 'fp-1', offsetSeconds: 9, manualConfirmed: true, plateReadable: true },
  ],
};

function memoryStore(): { store: SubmissionStore; rows: Map<string, SubmissionJob> } {
  const rows = new Map<string, SubmissionJob>();
  const store: SubmissionStore = {
    listAutomaticSubmissions: () => [...rows.values()],
    saveAutomaticSubmission: (job) => {
      rows.set(job.id, structuredClone(job));
    },
    applyAutomaticSubmission: (job) => {
      rows.set(job.id, { ...structuredClone(job), applied: true });
    },
  };
  return { store, rows };
}

function mockAdapter(): SubmissionAdapter {
  return {
    snapshot: () => ({ draft: structuredClone(dummyDraft), exportId: 'exp-1' }),
    prepare: async () => 'exp-1',
    upload: async () => ({
      car_num: '粤BTEST0',
      car_type: '01',
      illegal_time: '2026-12-29 18:00:05',
      location: '示例路',
      type: 8,
    }),
  };
}

async function waitForQueue(queue: SubmissionQueue) {
  for (let i = 0; i < 40; i++) {
    await queue.drain();
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!queue.list().some((job) => ['queued', 'preparing', 'uploading', 'submitting', 'syncing'].includes(job.state))) {
      break;
    }
  }
}

void test(
  'preflight helper error during submitting marks job failed (not uncertain), keeps case unlocked, and permits retry',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sub-preflight-'));
    const helperPath = join(dir, 'helper.mjs');
    const stateFile = join(dir, 'mode.txt');
    writeFileSync(stateFile, 'preflight-expired', 'utf8');
    writeFileSync(
      helperPath,
      `#!${process.execPath}
import { readFileSync } from 'node:fs';
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  const req = JSON.parse(raw);
  const mode = readFileSync(${JSON.stringify(stateFile)}, 'utf8').trim();
  if (mode === 'preflight-expired') {
    process.stdout.write(JSON.stringify({ ok: false, error: { kind: 'failed', message: '授权票据已过期，请在插件市场续期或重新激活。' } }) + '\\n');
    return;
  }
  if (mode === 'explicit-not-sent') {
    process.stdout.write(JSON.stringify({ ok: false, error: { kind: 'failed', notSent: true, message: '前置检查失败。' } }) + '\\n');
    return;
  }
  if (mode === 'network-error') {
    process.stdout.write(JSON.stringify({ ok: false, error: { kind: 'failed', message: '平台未确认提交成功（HTTP 500），请在小程序核对。' } }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ ok: true, data: { accepted: req.post?.path } }) + '\\n');
});
`,
      'utf8',
    );
    chmodSync(helperPath, 0o700);

    const plugin = signedHelperDefinition({
      manifest: {
        id: 'test.signed.preflight',
        name: 'Preflight Test Plugin',
        version: '1.0.0',
        hostApi: '^1.0',
        runtime: 'trusted-signed',
        provides: ['platform.transport@1'],
        configSchema: emptyConfig,
      },
      binaryPath: helperPath,
      getLicenseToken: () => 'v1.mock.sig',
      getDeviceHash: () => 'dev-1',
    });
    const activation = await plugin.apply({
      config: {},
      configHash: '0',
      ref: { id: plugin.manifest.id, version: plugin.manifest.version, contentHash: '0', name: plugin.manifest.name },
      secret: () => undefined,
    });
    const transport = activation.extensions['platform.transport@1'] as PlatformTransport;

    const { store } = memoryStore();
    const queue = new SubmissionQueue(
      store,
      mockAdapter(),
      fetch,
      undefined,
      undefined,
      undefined,
      () => ({
        adapter: transport,
        release() {},
      }),
    );

    try {
      queue.setSession(dummySession);
      const [job] = queue.enqueue(['case-preflight'], 'submit', '01');
      await waitForQueue(queue);

      let current = queue.list().find((item) => item.id === job.id)!;
      assert.equal(current.state, 'failed');
      assert.equal(caseSubmissionBlock(queue.list(), 'case-preflight'), undefined);

      // Explicit notSent flag also keeps job failed rather than uncertain.
      writeFileSync(stateFile, 'explicit-not-sent', 'utf8');
      queue.action(job.id, 'retry');
      await waitForQueue(queue);
      current = queue.list().find((item) => item.id === job.id)!;
      assert.equal(current.state, 'failed');
      assert.equal(caseSubmissionBlock(queue.list(), 'case-preflight'), undefined);

      // Once license recovers, retry submits successfully.
      writeFileSync(stateFile, 'ok', 'utf8');
      queue.action(job.id, 'retry');
      await waitForQueue(queue);
      current = queue.list().find((item) => item.id === job.id)!;
      assert.equal(current.state, 'succeeded');

      // Contrast: non-preflight error during submitting stays uncertain and blocks retry.
      writeFileSync(stateFile, 'network-error', 'utf8');
      const [job2] = queue.enqueue(['case-uncertain'], 'submit', '01');
      await waitForQueue(queue);
      const uncertain = queue.list().find((item) => item.id === job2.id)!;
      assert.equal(uncertain.state, 'uncertain');
      assert.equal(caseSubmissionBlock(queue.list(), 'case-uncertain')?.id, job2.id);
      assert.throws(() => queue.action(job2.id, 'retry'), /先同步/);
    } finally {
      queue.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

void test('findRemoteReport retries transient pageQueryList failures and fails after 3 consecutive failures on the same page', async () => {
  const total = 150;
  const pageSize = 10;
  const baseJob: SubmissionJob = {
    id: 'sync-retry-1',
    caseId: 'case-1',
    exportId: 'exp-1',
    fingerprint: 'fp-1',
    action: 'sync',
    carType: '01',
    type: 8,
    state: 'syncing',
    plate: '粤BTEST0',
    eventTime: '2026-12-29T10:00:05.000Z',
    progress: 20,
    message: '',
    createdAt: '2026-12-29T10:05:00.000Z',
    updatedAt: '2026-12-29T10:05:00.000Z',
  };

  const rows = Array.from({ length: total }, (_, idx) => ({
    id: 50_000 + idx,
    car_num: idx === 142 ? '粤BTEST0' : `粤B0${String(idx).padStart(4, '0')}`,
    illegal_time: '2026-12-29 18:00:05',
    type: 8,
    status: 3,
    report_num: `RP-${50_000 + idx}`,
    report_time: '2026-12-29 18:05:00',
  }));

  const pageAttempts = new Map<number, number>();
  const clientWithFlakyPages: PlatformTransportClient = {
    session: dummySession,
    async post(path, body) {
      if (path === 'report/queryById') {
        const id = Number((body as Record<string, unknown>).id);
        return rows.find((r) => r.id === id)!;
      }
      const page = Number((body as Record<string, unknown>).current_page);
      const count = (pageAttempts.get(page) ?? 0) + 1;
      pageAttempts.set(page, count);
      if ((page === 4 || page === 11) && count === 1) {
        throw new SubmissionError('transient', '平台连接失败，请稍后重试。');
      }
      const start = (page - 1) * pageSize;
      return { rows: rows.slice(start, start + pageSize), total };
    },
  };

  const matched = await findRemoteReport(clientWithFlakyPages, baseJob);
  assert.equal(matched.id, 50_142);
  assert.equal(pageAttempts.get(4), 2);
  assert.equal(pageAttempts.get(11), 2);

  let failingPageCalls = 0;
  const alwaysFailingClient: PlatformTransportClient = {
    session: dummySession,
    async post(_path, body) {
      const page = Number((body as Record<string, unknown>).current_page);
      if (page === 5) {
        failingPageCalls += 1;
        throw new SubmissionError('transient', '平台连接失败，请稍后重试。');
      }
      const start = (page - 1) * pageSize;
      return { rows: rows.slice(start, start + pageSize), total };
    },
  };

  await assert.rejects(
    findRemoteReport(alwaysFailingClient, baseJob),
    /平台连接失败/,
  );
  assert.equal(failingPageCalls, 3);
});
