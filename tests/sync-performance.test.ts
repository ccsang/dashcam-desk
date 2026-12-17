import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyConfig, type PlatformTransport, type PlatformTransportClient } from '../lib/plugins/contracts.ts';
import { signedHelperDefinition } from '../lib/plugins/signed-helper.ts';
import { reportEvidenceIdentity, sameReportEvidence } from '../lib/submission/report-evidence.ts';
import { findRemoteReport } from '../lib/submission/sync.ts';
import type { SubmissionJob, SubmissionSession } from '../lib/submission/types.ts';

const dummySession: SubmissionSession = {
  token: 'tok-test',
  name: '测试用户',
  mobile: '13800000000',
  id_card: '440300199001010000',
  wechat_unionid: 'union-1',
  wechat_openid: 'open-1',
  wechat_mini_openid: 'mini-1',
  is_real_name: 1,
};

void test('reportEvidenceIdentity accepts relative object paths while rejecting unsafe schemes and credentials', () => {
  const relative = reportEvidenceIdentity({
    img_url_list: ['/obs/2026/01_before.jpg', '/obs/2026/02_during.jpg', '/obs/2026/03_after.jpg'],
    video_url_list: ['obs/2026/clip.mp4'],
  });
  assert.ok(relative);
  assert.equal(
    sameReportEvidence(
      {
        img_list: ['/obs/2026/03_after.jpg', '/obs/2026/01_before.jpg', '/obs/2026/02_during.jpg'],
        video_url: 'obs/2026/clip.mp4',
      },
      relative,
    ),
    true,
  );
  assert.equal(
    reportEvidenceIdentity({
      img_url_list: ['javascript:alert(1)'],
      video_url_list: ['obs/2026/clip.mp4'],
    }),
    undefined,
  );
  assert.equal(
    reportEvidenceIdentity({
      img_url_list: ['https://user:pass@cdn.example/a.jpg'],
      video_url_list: ['https://cdn.example/v.mp4'],
    }),
    undefined,
  );
  assert.equal(
    reportEvidenceIdentity({
      img_url_list: ['not a path'],
      video_url_list: ['obs/2026/clip.mp4'],
    }),
    undefined,
  );
});

void test(
  'signedHelperDefinition caches online license verification across repeated post calls while healthCheck forces verify',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'signed-helper-verify-ttl-'));
    try {
      const helperPath = join(dir, 'helper.mjs');
      writeFileSync(
        helperPath,
        `#!${process.execPath}
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  const req = JSON.parse(raw);
  const verifiedOnline = Boolean(req.licenseVerifyUrl);
  if (req.action === 'health') {
    process.stdout.write(JSON.stringify({ ok: true, health: { ok: true, status: 'ready', message: verifiedOnline ? 'online' : 'offline' } }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ ok: true, data: { verifiedOnline, page: req.post?.body?.current_page ?? null } }) + '\\n');
});
`,
        'utf8',
      );
      chmodSync(helperPath, 0o700);

      const plugin = signedHelperDefinition({
        manifest: {
          id: 'test.signed.ttl',
          name: 'TTL Test Plugin',
          version: '1.0.0',
          hostApi: '^1.0',
          runtime: 'trusted-signed',
          provides: ['platform.transport@1'],
          configSchema: emptyConfig,
        },
        binaryPath: helperPath,
        getLicenseToken: () => 'v1.token.sig',
        getDeviceHash: () => 'dev-1',
        getLicenseVerifyUrl: () => 'https://127.0.0.1/verify',
        onlineVerifyTtlMs: 60_000,
      });
      const pluginContext = {
        config: {},
        configHash: '0',
        ref: { id: plugin.manifest.id, version: plugin.manifest.version, contentHash: '0', name: plugin.manifest.name },
        secret: () => undefined,
      };
      const activation = await plugin.apply(pluginContext);
      const transport = activation.extensions['platform.transport@1'] as PlatformTransport;
      const client = transport.client(dummySession);

      const results: Array<{ verifiedOnline: boolean }> = [];
      for (let page = 1; page <= 5; page++) {
        results.push((await client.post('report/pageQueryList', { current_page: page })) as { verifiedOnline: boolean });
      }
      assert.deepEqual(
        results.map((r) => r.verifiedOnline),
        [true, false, false, false, false],
      );

      // healthCheck always forces an online verification check.
      const health = await plugin.healthCheck!(pluginContext);
      assert.equal(health.ok, true);
      assert.equal(health.message, 'online');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

void test('findRemoteReport fetches full report list pages concurrently after page 2 verification', async () => {
  const total = 100;
  const pageSize = 10;
  let inFlight = 0;
  let maxInFlight = 0;
  const requestedPages: number[] = [];

  const rows = Array.from({ length: total }, (_, idx) => ({
    id: 10_000 + idx,
    car_num: idx === 95 ? '粤BTEST99' : `粤B00${String(idx).padStart(4, '0')}`,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status: 3,
    report_num: `RP-${10_000 + idx}`,
    report_time: '2026-09-20 08:05:00',
  }));

  const client: PlatformTransportClient = {
    session: dummySession,
    async post(path, body) {
      const payload = body as Record<string, unknown>;
      if (path === 'report/pageQueryList') {
        const page = Number(payload.current_page);
        requestedPages.push(page);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight -= 1;
        const start = (page - 1) * pageSize;
        return { total, rows: rows.slice(start, start + pageSize) };
      }
      if (path === 'report/queryById') {
        const id = Number(payload.id);
        return rows.find((r) => r.id === id);
      }
      throw new Error(`Unexpected path: ${path}`);
    },
  };

  const job: SubmissionJob = {
    id: 'sync-concurrent-1',
    caseId: 'case-1',
    exportId: 'exp-1',
    fingerprint: 'fp-1',
    plate: '粤B·TEST99',
    eventTime: '2026-09-20T00:00:10.000Z',
    type: 4,
    carType: '02',
    action: 'sync',
    state: 'queued',
    progress: 0,
    message: '',
    createdAt: '2026-09-20T00:05:00.000Z',
    updatedAt: '2026-09-20T00:05:00.000Z',
  };

  const progressSeen: number[] = [];
  const detail = await findRemoteReport(client, job, (read) => progressSeen.push(read));
  assert.equal(detail.id, 10_095);
  assert.equal(requestedPages.length, 10);
  assert.equal(requestedPages[0], 1);
  assert.equal(requestedPages[1], 2);
  assert.ok(maxInFlight >= 2 && maxInFlight <= 4, `expected bounded concurrency 2..4, got ${maxInFlight}`);
  assert.equal(progressSeen.at(-1), total);
  for (let i = 1; i < progressSeen.length; i++) {
    assert.ok(progressSeen[i] >= progressSeen[i - 1], 'progress should stay monotonic');
  }
});
