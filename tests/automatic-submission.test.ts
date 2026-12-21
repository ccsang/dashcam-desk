import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  truncateSync,
  createReadStream,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { contentFingerprint } from '../lib/history/lifecycle-server.ts';
import {
  SubmissionQueue as BaseSubmissionQueue,
  localSubmissionAdapter,
  type SubmissionAdapter,
  type SubmissionStore,
} from '../lib/submission/queue.ts';
import type { PlatformTransportClient } from '../lib/plugins/contracts.ts';
import {
  isPlatformVehicleType,
  platformPlateNumber,
  platformViolationTypes,
} from '../lib/submission/catalog.ts';
import { openExportEvidence, openExportMetadata } from '../lib/history/preview.ts';
import { resolveReviewedGps } from '../lib/review/gps.ts';
import { wgs84ToGcj02 } from '../lib/recognition/coordinates.ts';
import { formatSummaryTime } from '../lib/export/case-summary.ts';
import { parseSubmissionSession, sessionOwner } from '../lib/submission/session.ts';
import { LocalSubmissionProfileStore, submissionProfile, type SubmissionProfileStore } from '../lib/submission/profile-store.ts';
import {
  canUsePendingLookup,
  findRemoteReport,
  reviewResult,
  reportFailureReason,
  sameReport,
} from '../lib/submission/sync.ts';
import {
  AmbiguousReportError,
  SubmissionError,
  type SubmissionJob,
  type SubmissionSession,
} from '../lib/submission/types.ts';
import { reportEvidenceIdentity } from '../lib/submission/report-evidence.ts';
import { DAY_MS } from '../lib/submission/schedule.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { MAX_SUBMISSION_DESCRIPTION_LENGTH, submissionDescription } from '../lib/submission/description.ts';
import { listCaseHistory } from '../lib/history/store.ts';
import { formatReportLocation, suggestHighwayReference } from '../lib/review/report-location.ts';
import { caseSummaryRows } from '../lib/export/case-summary.ts';
import { observeSubmission } from '../lib/telemetry/job-events.ts';
import { buildUsageReport } from '../lib/telemetry/report.ts';
import type { UsageEvent, UsageIdentity } from '../lib/telemetry/schema.ts';

class SubmissionClient implements PlatformTransportClient {
  readonly session: SubmissionSession;
  private readonly reqFn: typeof fetch;
  constructor(sessionArg: SubmissionSession, reqFn: typeof fetch = fetch) {
    this.session = sessionArg;
    this.reqFn = reqFn;
  }
  async post(path: string, body: Record<string, unknown> | FormData, upload = false, _deadline?: number): Promise<unknown> {
    const cleanPath = path.replace(/^\/+/u, '');
    const url = `https://mock-platform.invalid/svr-service/${cleanPath}`;
    let res: Response;
    try {
      res = await this.reqFn(url, {
        method: 'POST',
        headers: body instanceof FormData ? { token: this.session.token } : { 'content-type': 'application/json', token: this.session.token },
        body: body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      throw new SubmissionError(upload || cleanPath !== 'report/submit' ? 'transient' : 'uncertain', '网络请求失败。');
    }
    if (res.status === 401) throw new SubmissionError('auth', '登录已过期。');
    let parsed: { code?: string | number; data?: unknown; extend?: unknown; msg?: string } | null = null;
    try {
      parsed = (await res.json()) as { code?: string | number; data?: unknown; extend?: unknown; msg?: string };
    } catch {
      throw new SubmissionError(upload ? 'transient' : 'uncertain', '平台返回解析失败。');
    }
    if (parsed && (parsed.code === '2100' || parsed.code === 2100 || parsed.code === '401' || parsed.code === 401)) {
      throw new SubmissionError('auth', '登录已过期。');
    }
    if (!parsed || (parsed.code !== '0000' && parsed.code !== 0)) {
      throw new SubmissionError(upload ? 'transient' : cleanPath === 'report/submit' ? 'uncertain' : 'failed', '平台未确认请求成功。');
    }
    return parsed.data ?? parsed.extend ?? parsed;
  }
}

function reportBody(
  draftArg: ReviewDraft,
  job: SubmissionJob,
  clientArg: PlatformTransportClient,
  imgIds: number[],
  imgUrlList: string[],
  videoUrl: string,
): Record<string, unknown> {
  const location = formatReportLocation(draftArg.fields);
  const resolved = resolveReviewedGps(draftArg.gps);
  const coords = resolved ? wgs84ToGcj02(resolved.latitude, resolved.longitude) : null;
  return {
    car_num: platformPlateNumber(draftArg.fields.plate),
    car_type: job.carType ?? '01',
    ...(job.type === 99 ? { description: submissionDescription(draftArg.fields, job.type, job.description) } : {}),
    display_location: location,
    location,
    illegal_time: formatSummaryTime(job.eventTime),
    type: job.type,
    evidence_type: 1,
    source: '1',
    img_ids: imgIds,
    img_url_list: imgUrlList,
    video_url_list: [videoUrl],
    gpsx: coords?.longitude ?? 0,
    gpsy: coords?.latitude ?? 0,
    is_real_name: clientArg.session.is_real_name ?? 0,
  };
}

class SubmissionQueue extends BaseSubmissionQueue {
  constructor(
    store: SubmissionStore,
    adapterArg: SubmissionAdapter,
    requestArg: typeof fetch = fetch,
    profileStore: SubmissionProfileStore | null = null,
    onScheduledIssue?: ConstructorParameters<typeof BaseSubmissionQueue>[4],
    onTransition?: ConstructorParameters<typeof BaseSubmissionQueue>[5],
    captureTransport?: ConstructorParameters<typeof BaseSubmissionQueue>[6],
    defaultChannel?: string,
  ) {
    super(
      store,
      adapterArg,
      requestArg,
      profileStore,
      onScheduledIssue,
      onTransition,
      captureTransport ?? (() => ({
        adapter: {
          materialId: 'test.platform.mock',
          displayName: '测试在线平台',
          channel: 'mock',
          maxBytes: null,
          profileNamespace: 'test.transport.mock',
          client: (s, req) => new SubmissionClient(s, req),
          upload: async (_idx, job, d, c) => reportBody(d, job, c, [], [], 'mock-video'),
        },
        release() {},
      })),
      defaultChannel,
    );
  }
}
const session = {
  token: 'unit-test-secret-token',
  name: '测试',
  mobile: 'test-mobile',
  id_card: 'test-identity',
  wechat_unionid: 'test-union',
  wechat_openid: '',
  wechat_mini_openid: 'test-mini',
  is_real_name: 0,
  queryToken: 'independent-query-token',
};
const draft: ReviewDraft = {
  sourceKey: 'source',
  videoId: 'video',
  videoStartTime: '2026-09-20T00:00:00Z',
  videoDurationSeconds: 60,
  originalPhotoTime: null,
  timeOffsetSeconds: 0,
  eventTime: '2026-09-20T00:00:10Z',
  fields: {
    plate: '粤BTEST1',
    road: '测试路',
    direction: '东',
    nearbyIntersection: '入口',
    violationType: '违反禁止标线（压实线）',
    violationCode: '1117',
  },
  dirty: {},
  analysis: null,
  status: 'confirmed',
  gps: {
    latitude: '22.6',
    longitude: '113.9',
    sourceCoordinateSystem: 'GCJ-02',
    source: 'manual',
    confirmed: true,
  },
};
function memory() {
  const rows = new Map<string, SubmissionJob>();
  const applied: SubmissionJob[] = [];
  const store: SubmissionStore = {
    listAutomaticSubmissions: () => [...rows.values()].map((j) => ({ ...j })),
    saveAutomaticSubmission: (j) => {
      rows.set(j.id, { ...j });
    },
    applyAutomaticSubmission: (j) => {
      applied.push({ ...j });
      rows.set(j.id, { ...j, applied: true });
    },
  };
  return { store, rows, applied };
}
function adapter(): SubmissionAdapter {
  return {
    snapshot: () => ({ draft: structuredClone(draft), exportId: 'export' }),
    prepare: async () => 'export',
    upload: async () => ({ test: 'materials' }),
  };
}
void test('resubmission rejects any previously submitted fingerprint and unresolved attempts across material changes', () => {
  const { store, rows } = memory();
  const ports = adapter();
  const queue = new SubmissionQueue(store, ports, async () => {
    throw Error('No network allowed');
  });
  const [original] = queue.enqueue(['one'], 'submit', '01');
  rows.set(original.id, { ...original, state: 'succeeded', applied: true });
  const edited: ReviewDraft = {
    ...draft,
    fields: { ...draft.fields, road: '另一条路' },
  };
  ports.snapshot = () => ({
    draft: structuredClone(edited),
    exportId: 'new-export',
  });
  const [second] = queue.enqueue(['one'], 'submit', '01');
  rows.set(second.id, { ...second, state: 'succeeded', applied: true });
  ports.snapshot = () => ({
    draft: structuredClone(draft),
    exportId: 'original-export',
  });
  assert.throws(() => queue.enqueue(['one'], 'submit', '01'), /重复提交/);
  rows.set(original.id, { ...original, state: 'uncertain' });
  ports.snapshot = () => ({
    draft: { ...edited, muteAudio: false },
    exportId: 'third-export',
  });
  assert.throws(() => queue.enqueue(['one'], 'submit', '01'), /先同步原任务/);
  assert.equal(rows.size, 2);
  queue.stop();
});
void test('a confirmed receipt locks every version until the original report is verified as rejected', () => {
  const { store, rows } = memory();
  const ports = adapter();
  const queue = new SubmissionQueue(store, ports, async () => { throw Error('No network allowed'); });
  try {
    const [original] = queue.enqueue(['one'], 'submit', '01');
    rows.set(original.id, { ...original, state: 'succeeded', submittedAt: '2026-10-20T01:00:00Z', receipt: 'SYNTHETIC' });
    ports.snapshot = () => ({ draft: { ...draft, muteAudio: false }, exportId: 'v2' });
    assert.throws(() => queue.enqueue(['one'], 'submit', '01'), /已有确认提交/);
    rows.set('unrelated-sync', { ...original, id: 'unrelated-sync', action: 'sync', state: 'succeeded', result: 'rejected' });
    assert.throws(() => queue.enqueue(['one'], 'submit', '01'), /已有确认提交/);
    rows.set('verified-sync', { ...original, id: 'verified-sync', action: 'sync', state: 'succeeded', result: 'rejected', reconciles: original.id });
    assert.equal(queue.enqueue(['one'], 'submit', '01')[0].exportId, 'v2');
  } finally {
    queue.stop();
  }
});

void test('a reviewed output must still be the active export when the submit preview and command run', () => {
  const { store } = memory();
  const ports = adapter();
  const queue = new SubmissionQueue(store, ports, async () => { throw Error('No network allowed'); });
  try {
    assert.equal(queue.preview(['one'], 'export').length, 1);
    ports.snapshot = () => ({ draft, exportId: 'v2' });
    assert.throws(() => queue.preview(['one'], 'export'), /成品版本已变化/);
    assert.throws(() => queue.enqueue(['one'], 'submit', '01', undefined, undefined, undefined, undefined, 'export'), /成品版本已变化/);
    assert.equal(queue.list().length, 0);
    assert.equal(queue.enqueue(['one'], 'submit', '01', undefined, undefined, undefined, undefined, 'v2')[0].exportId, 'v2');
  } finally {
    queue.stop();
  }
});

void test('explicit token display reflects the active session without requests, persistence or status leaks', () => {
  const { store, rows } = memory();
  let requests = 0;
  const queue = new SubmissionQueue(store, adapter(), async () => { requests++; throw Error('Must not request'); });
  const token = 'A'.repeat(32);
  assert.equal(queue.tokenForDisplay(), null);
  queue.setSession({ ...session, token });
  assert.equal(queue.tokenForDisplay(), token);
  assert.ok(!JSON.stringify(queue.auth()).includes(token));
  assert.ok(!JSON.stringify(queue.list()).includes(token));
  assert.equal(rows.size, 0);
  assert.equal(requests, 0);
  queue.clearSession();
  assert.equal(queue.tokenForDisplay(), null);
});

void test('configured categories and per-case overrides become frozen submission snapshots', () => {
  const { store } = memory();
  const ports = adapter();
  let configured: 4 | 99 | undefined = 99;
  ports.violationType = () => ({ type: configured, source: 'manual' });
  const queue = new SubmissionQueue(store, ports, async () => {
    throw Error('Must not submit during this test');
  });
  assert.equal(queue.preview(['configured'])[0].type, 99);
  const [job] = queue.enqueue(['configured'], 'submit', '01');
  assert.equal(job.type, 99);
  assert.equal(job.typeSource, 'manual');
  configured = 4;
  assert.equal(queue.list()[0].type, 99);
  const [overridden] = queue.enqueue(['override'], 'submit', '01', {
    override: 8,
  });
  assert.equal(overridden.type, 8);
  assert.equal(overridden.typeSource, 'manual');
  assert.throws(
    () => queue.enqueue(['invalid'], 'submit', '01', { invalid: 123 }),
    /有效的平台举报类别/,
  );
  configured = undefined;
  assert.throws(() => queue.enqueue(['unset'], 'submit', '01'), /尚未映射/);
});
const remoteRow = {
  id: 123,
  car_num: draft.fields.plate,
  illegal_time: '2026-09-20 08:00:10',
  type: 4,
  status: 0,
  report_num: 'TEST-RECEIPT',
};
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
}
function successFor(row = remoteRow): typeof fetch {
  return async (url) =>
    Response.json({
      code: '0000',
      data: requestUrl(url).endsWith('pageQueryList')
        ? { rows: [row], total: 1 }
        : requestUrl(url).endsWith('queryById')
          ? row
          : '操作成功',
    });
}
const success = successFor();

void test('appointments validate all cases against the actual incident deadline before saving', (t) => {
  const now = new Date('2026-09-22T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store } = memory();
  const ports = adapter();
  ports.snapshot = (caseId) => ({
    draft: structuredClone(draft),
    exportId: 'export',
    eventTime: caseId === 'older' ? '2026-09-20T00:00:00.999Z' : '2026-09-22T00:00:00.000Z',
  });
  const queue = new SubmissionQueue(store, ports);
  try {
    const cutoff = '2026-09-23T00:00:00.000Z';
    assert.equal(queue.preview(['older'])[0].deadline, cutoff);
    assert.throws(() => queue.enqueue(['newer', 'older'], 'submit', '01', undefined, undefined, cutoff), /72 小时内/);
    assert.throws(() => queue.enqueue(['newer'], 'submit', '01', undefined, undefined, '2026-09-31T08:00:00+08:00'), /未来/);
    assert.throws(() => queue.enqueue(['newer'], 'submit', '01', undefined, undefined, now.toISOString()), /未来/);
    assert.throws(() => queue.enqueue(['newer'], 'sync', undefined, undefined, undefined, cutoff), /仅举报提交/);
    assert.equal(queue.list().length, 0);

    const at = '2026-09-22T09:00:00+08:00';
    const [job] = queue.enqueue(['older'], 'submit', '01', undefined, undefined, at);
    assert.deepEqual(job.schedule, { at: '2026-09-22T01:00:00.000Z', deadline: cutoff });
    assert.equal(queue.enqueue(['older'], 'submit', '01', undefined, undefined, at)[0].id, job.id);
    assert.throws(() => queue.enqueue(['older'], 'submit', '01'), /已有提交任务/);
  } finally {
    queue.stop();
  }
});

void test('appointments prepare locally before their time and do not block immediate work', async (t) => {
  const now = new Date(draft.eventTime);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const settled = () => new Promise<void>((done) => setImmediate(done));
  const { store } = memory();
  const ports = adapter();
  let prepared = false;
  const uploads: string[] = [];
  let posts = 0;
  ports.snapshot = (caseId) => ({ draft, exportId: caseId === 'scheduled' && !prepared ? '' : 'export' });
  ports.prepare = async () => { prepared = true; return 'export'; };
  ports.upload = async (job) => { uploads.push(job.caseId); return {}; };
  const queue = new SubmissionQueue(store, ports, async (...args) => {
    if (requestUrl(args[0]).endsWith('/report/submit')) posts++;
    return success(...args);
  });
  try {
    const at = new Date(now.getTime() + 10_000).toISOString();
    const [job] = queue.enqueue(['scheduled'], 'submit', '01', undefined, undefined, at);
    await settled();
    assert.equal(queue.list()[0].exportId, 'export');
    assert.equal(queue.list()[0].state, 'auth_required');
    assert.equal(posts, 0);
    assert.deepEqual(uploads, []);

    queue.setSession(session);
    queue.enqueue(['immediate'], 'submit', '01');
    t.mock.timers.tick(9_999);
    await settled();
    assert.deepEqual(uploads, ['immediate']);
    assert.equal(queue.list()[0].state, 'queued');
    t.mock.timers.tick(1);
    await settled();
    assert.deepEqual(uploads, ['immediate', 'scheduled']);
    assert.equal(posts, 2);
    const sent = queue.list().find((item) => item.id === job.id)!;
    assert.equal(sent.state, 'succeeded');
    assert.equal(sent.submissionWindow?.startedAt, at);
  } finally {
    queue.stop();
  }
});

void test('overdue appointments recover with the same account and retry transient upload failures without repeating a final POST', async (t) => {
  const now = new Date(draft.eventTime);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const settled = () => new Promise<void>((done) => setImmediate(done));
  const root = mkdtempSync(join(tmpdir(), 'scheduled-submission-'));
  const path = join(root, 'index.sqlite');
  const ports = adapter();
  let uploads = 0, posts = 0;
  ports.upload = async (_job, client) => {
    await client.post('file/upload/video/check', {}, true);
    return {};
  };
  const request: typeof fetch = async (url) => {
    if (requestUrl(url).endsWith('/file/upload/video/check')) {
      uploads++;
      if (uploads === 1) throw Error('offline');
      return Response.json({ code: 0, extend: {} });
    }
    if (requestUrl(url).endsWith('/report/submit')) {
      posts++;
      throw Error('response lost');
    }
    throw Error('unexpected request');
  };
  let index = new MediaIndex(path);
  let queue = new SubmissionQueue(index, ports, request);
  try {
    queue.setSession(session);
    const at = new Date(now.getTime() + DAY_MS).toISOString();
    const [saved] = queue.enqueue(['restarted'], 'submit', '01', undefined, undefined, at);
    queue.stop();
    index.close();
    t.mock.timers.tick(DAY_MS + 1000);

    index = new MediaIndex(path);
    queue = new SubmissionQueue(index, ports, request);
    assert.deepEqual(queue.list()[0].schedule, saved.schedule);
    queue.setSession({ ...session, id_card: 'another-person' });
    await settled();
    assert.equal(queue.list()[0].state, 'auth_required');
    assert.equal(uploads, 0);

    queue.setSession(session);
    await settled();
    assert.equal(queue.list()[0].state, 'queued');
    assert.equal(queue.list()[0].schedule?.retryAt, new Date(Date.now() + 60_000).toISOString());
    t.mock.timers.tick(59_999);
    await settled();
    assert.equal(uploads, 1);
    assert.equal(posts, 0);
    t.mock.timers.tick(1);
    await settled();
    assert.equal(uploads, 2);
    assert.equal(posts, 1);
    assert.equal(queue.list()[0].state, 'uncertain');
    assert.throws(() => queue.action(saved.id, 'retry'), /先同步/);
    t.mock.timers.tick(60_000);
    await settled();
    assert.equal(posts, 1);
  } finally {
    queue.stop();
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('an appointment checks login in advance and marks an unsubmitted job expired at its deadline', async (t) => {
  const now = new Date(Date.parse(draft.eventTime) + 3 * DAY_MS - 120_000);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const settled = () => new Promise<void>((done) => setImmediate(done));
  const { store } = memory();
  const issues: string[] = [];
  let posts = 0;
  const queue = new SubmissionQueue(store, adapter(), async (url) => {
    if (requestUrl(url).endsWith('/report/submit')) posts++;
    return Response.json({ code: '2100' });
  }, null, (issue) => issues.push(issue));
  try {
    queue.setSession(session);
    queue.enqueue(['expired'], 'submit', '01', undefined, undefined, new Date(now.getTime() + 60_000).toISOString());
    await settled();
    assert.equal(queue.list()[0].state, 'auth_required');
    t.mock.timers.tick(120_000);
    await settled();
    assert.equal(queue.list()[0].state, 'expired');
    assert.deepEqual(issues, ['auth_required', 'expired']);
    queue.setSession(session);
    await settled();
    assert.equal(posts, 0);
  } finally {
    queue.stop();
  }
});

void test('a slow scheduled upload never starts the final POST at or after its deadline', async (t) => {
  const now = new Date(Date.parse(draft.eventTime) + 3 * DAY_MS - 1000);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const settled = () => new Promise<void>((done) => setImmediate(done));
  const { store } = memory();
  const ports = adapter();
  let finishUpload!: (value: Record<string, unknown>) => void;
  ports.upload = () => new Promise((done) => { finishUpload = done; });
  let posts = 0;
  const queue = new SubmissionQueue(store, ports, async (url) => {
    if (requestUrl(url).endsWith('/report/submit')) posts++;
    return Response.json({ code: '0000' });
  });
  try {
    queue.setSession(session);
    queue.enqueue(['slow'], 'submit', '01', undefined, undefined, new Date(now.getTime() + 500).toISOString());
    await settled();
    t.mock.timers.tick(500);
    await settled();
    assert.equal(queue.list()[0].state, 'uploading');
    t.mock.timers.tick(500);
    finishUpload({});
    await settled();
    assert.equal(queue.list()[0].state, 'expired');
    assert.equal(posts, 0);
  } finally {
    queue.stop();
  }
});

void test('submission uses actual exported key-frame time and sync preserves the submitted time', async () => {
  const { store } = memory();
  const ports = adapter();
  let prepared = false;
  ports.snapshot = () => ({
    draft: structuredClone(draft),
    exportId: prepared ? 'export' : '',
    eventTime: prepared
      ? '2026-09-20T00:00:05.033Z'
      : '2026-09-20T00:00:05.001Z',
  });
  ports.prepare = async () => {
    prepared = true;
    return 'export';
  };
  ports.upload = async (job) => {
    assert.equal(job.eventTime, '2026-09-20T00:00:05.033Z');
    assert.equal(
      reportBody(
        draft,
        job,
        new SubmissionClient(session, success),
        [],
        [],
        'test-video',
      ).illegal_time,
      '2026-09-20 08:00:05',
    );
    return {};
  };
  const queue = new SubmissionQueue(
    store,
    ports,
    successFor({ ...remoteRow, illegal_time: '2026-09-20 08:00:05' }),
  );
  queue.setSession(session);
  queue.enqueue(['one'], 'submit', '05');
  await finish(queue);
  assert.equal(queue.list()[0].state, 'succeeded');
  assert.equal(queue.list()[0].remoteId, '123');
  queue.clearSession();
  ports.snapshot = () => ({
    draft: structuredClone(draft),
    exportId: 'export',
    eventTime: '2026-09-20T00:00:20Z',
  });
  const [sync] = queue.enqueue(['one'], 'sync', '05');
  assert.equal(sync.eventTime, '2026-09-20T00:00:05.033Z');
});
async function finish(queue: SubmissionQueue) {
  await queue.drain();
  for (let n = 0; n < 300; n++) {
    if (
      !queue
        .list()
        .some((j) =>
          [
            'queued',
            'preparing',
            'uploading',
            'submitting',
            'syncing',
          ].includes(j.state),
        )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw Error('queue did not finish');
}

void test('telemetry follows a committed submission through login, retry and automatic audit without exposing its payload', async (t) => {
  const root = mkdtempSync(join(tmpdir(),'submission-usage-'));
  const previousRoot = process.env.LOCAL_TELEMETRY_ROOT;
  process.env.LOCAL_TELEMETRY_ROOT = root;
  const { store, rows } = memory();
  const ports = adapter();
  let uploads = 0, posts = 0;
  ports.upload = async () => {
    if (++uploads === 1) throw new SubmissionError('transient','synthetic private upload failure');
    return {test:'synthetic-material'};
  };
  const mockPlatform = successFor({...remoteRow,status:3});
  const queue = new SubmissionQueue(store,ports,async (input,init) => {
    if (requestUrl(input).endsWith('/report/submit')) posts++;
    return mockPlatform(input,init);
  },null,undefined,(job,previous,reason) => {
    // The observer runs after the write, including for the initial batch.
    assert.equal(rows.get(job.id)?.state,job.state);
    observeSubmission(job,previous,reason);
  });
  t.after(() => {
    queue.stop();
    if (previousRoot === undefined) delete process.env.LOCAL_TELEMETRY_ROOT;
    else process.env.LOCAL_TELEMETRY_ROOT = previousRoot;
    rmSync(root,{recursive:true,force:true});
  });
  const usage: UsageIdentity = {
    source:'workbench',sessionId:'synthetic-session',visitId:'synthetic-visit',clientVersion:'desk-2026.12.2',featureBits:15,
  };
  const [job] = queue.enqueue(['one'],'submit','01',undefined,undefined,undefined,usage);
  assert.equal(queue.enqueue(['one'],'submit','01')[0].id,job.id);
  assert.equal(job.state,'auth_required');
  queue.setSession(session);
  await finish(queue);
  assert.equal(queue.list().find(row=>row.id===job.id)?.state,'failed');
  queue.action(job.id,'retry');
  await finish(queue);
  assert.equal(posts,1);
  const sync = queue.list().find(row=>row.reconciles===job.id);
  assert.equal(sync?.result,'approved');
  let logs: UsageEvent[] = [];
  let raw = '';
  for (let i=0;i<100;i++) {
    raw = readdirSync(root).filter(file=>file.endsWith('.jsonl')).map(file=>readFileSync(join(root,file),'utf8')).join('');
    const through = raw.lastIndexOf('\n');
    logs = through < 0 ? [] : raw.slice(0,through).split('\n').map(line=>JSON.parse(line));
    if (logs.some(row=>row.name==='job_transition' && row.taskState==='approved')) break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  const submitted = logs.filter(row=>row.name==='job_transition' && row.commandId===job.id);
  assert.deepEqual(submitted.map(row=>row.taskState),[
    'auth_required','queued','preparing','uploading','failed','queued','preparing','uploading','submitting','succeeded',
  ]);
  assert.equal(submitted[0].visitId,usage.visitId);
  assert.equal(submitted[4].reason,'network');
  assert.equal(logs.filter(row=>row.name==='submission_committed' && row.commandId===job.id).length,1);
  const audit = logs.find(row=>row.action==='status' && row.taskState==='approved');
  assert.equal(audit?.relatedCommandId,job.id);
  assert.equal(audit?.trigger,'automatic');
  assert.equal(buildUsageReport(logs).optimization.submissionFunnel.audited,1);
  assert.doesNotMatch(raw,/粤BTEST1|测试路|TEST-RECEIPT|synthetic private upload failure|unit-test-secret-token|synthetic-material/);
});
void test('login parser accepts captured real-name=0 without persisting identity, rejects missing session fields', () => {
  assert.equal(parseSubmissionSession({ data: session }).is_real_name, 0);
  assert.throws(() => parseSubmissionSession({ token: 'only-token' }));
  assert.throws(() =>
    parseSubmissionSession({ ...session, token: 'bad\r\nheader' }),
  );
  assert.equal(
    parseSubmissionSession({ ...session, queryToken: undefined }).queryToken,
    undefined,
  );
});
void test('serial queue handles multiple cases exactly once and deduplicates repeated clicks', async () => {
  const { store, applied } = memory();
  let active = 0,
    max = 0,
    calls = 0;
  const ports = adapter();
  ports.upload = async () => {
    active++;
    max = Math.max(max, active);
    await new Promise((resolve) => setTimeout(resolve, 4));
    active--;
    return {};
  };
  const queue = new SubmissionQueue(store, ports, async (...args) => {
    if (requestUrl(args[0]).endsWith('report/submit')) calls++;
    return success(...args);
  });
  queue.setSession(session);
  queue.enqueue(['one', 'two'], 'submit', '05');
  queue.enqueue(['one'], 'submit', '05');
  await finish(queue);
  assert.equal(max, 1);
  assert.equal(calls, 2);
  assert.equal(
    new Set(applied.filter((j) => j.action === 'submit').map((j) => j.id)).size,
    2,
  );
  assert.equal(applied.filter((j) => j.action === 'sync').length, 2);
  assert.ok(queue.list().every((j) => j.state === 'succeeded'));
  assert.throws(() => queue.enqueue(['one'], 'submit', '05'), /重复提交/);
  assert.ok(!JSON.stringify(queue.list()).includes(session.token));
  assert.ok(!JSON.stringify(queue.list()).includes(session.id_card));
});
void test('login expiry pauses all queued reports and resumes once with fresh credentials', async () => {
  const { store } = memory();
  let expired = true,
    calls = 0;
  const ports = adapter();
  ports.upload = async () => {
    if (expired) throw new SubmissionError('auth', '登录失效');
    return {};
  };
  const queue = new SubmissionQueue(store, ports, async (...args) => {
    if (requestUrl(args[0]).endsWith('report/submit')) calls++;
    return success(...args);
  });
  queue.setSession(session);
  queue.enqueue(['one', 'two'], 'submit', '05');
  await finish(queue);
  assert.equal(calls, 0);
  assert.ok(queue.list().every((j) => j.state === 'auth_required'));
  expired = false;
  queue.setSession({ ...session, token: 'renewed' });
  await finish(queue);
  assert.equal(calls, 2);
});
void test('response loss produces uncertain receipt, restart and retry never repeat submit', async () => {
  const { store } = memory();
  let calls = 0;
  const queue = new SubmissionQueue(store, adapter(), async () => {
    calls++;
    throw Error('network failed with secret');
  });
  queue.setSession(session);
  const [job] = queue.enqueue(['one'], 'submit', '05');
  await finish(queue);
  assert.equal(queue.list()[0].state, 'uncertain');
  assert.throws(() => queue.action(job.id, 'retry'));
  assert.equal(calls, 1);
  const restarted = new SubmissionQueue(store, adapter(), success);
  restarted.setSession(session);
  await finish(restarted);
  assert.equal(restarted.list()[0].state, 'uncertain');
  assert.ok(!queue.list()[0].message.includes('secret'));
});
void test('restart while submitting is uncertain; material changes block final POST', async () => {
  const { store } = memory();
  let calls = 0;
  const ports = adapter();
  let changed = false;
  ports.snapshot = () => ({
    draft: changed
      ? { ...draft, fields: { ...draft.fields, plate: 'CHANGED' } }
      : draft,
    exportId: 'export',
  });
  ports.upload = async () => {
    changed = true;
    return {};
  };
  const queue = new SubmissionQueue(store, ports, async (...args) => {
    calls++;
    return success(...args);
  });
  queue.setSession(session);
  queue.enqueue(['one'], 'submit', '05');
  await finish(queue);
  assert.equal(calls, 0);
  assert.equal(queue.list()[0].state, 'failed');
  store.saveAutomaticSubmission({ ...queue.list()[0], state: 'submitting' });
  const restarted = new SubmissionQueue(store, adapter(), success);
  assert.equal(restarted.list()[0].state, 'uncertain');
});
void test('different account cannot resume failed or waiting tasks', async () => {
  const { store } = memory();
  let calls = 0;
  const queue = new SubmissionQueue(store, adapter(), async (...args) => {
    calls++;
    return success(...args);
  });
  queue.setSession(session);
  queue.enqueue(['one'], 'submit', '05');
  queue.clearSession();
  queue.setSession({ ...session, id_card: 'other-account' });
  await finish(queue);
  assert.equal(calls, 0);
  assert.equal(queue.list()[0].state, 'auth_required');
});
void test('confirmed platform outcomes map to mutually exclusive review results', () => {
  assert.equal(reviewResult(3), 'approved');
  assert.equal(reviewResult(4), 'rejected');
  for (const n of [0, 1, 2, 5]) assert.equal(reviewResult(n), undefined);
});
void test('uncertain submission is reconciled through exact list/detail match without submitting again', async () => {
  const { store, applied } = memory();
  let submits = 0;
  const row = {
    id: 123,
    car_num: draft.fields.plate,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status: 3,
    report_num: 'TEST-RECEIPT',
  };
  const request: typeof fetch = async (url, options) => {
    const path = url as string;
    if (path.endsWith('report/submit')) {
      submits++;
      throw Error('offline');
    }
    if (path.endsWith('pageQueryList')) {
      assert.equal(JSON.parse(options?.body as string).queryToken, undefined);
      return Response.json({ code: '0000', data: { rows: [row], total: 1 } });
    }
    return Response.json({ code: '0000', data: row });
  };
  const queue = new SubmissionQueue(store, adapter(), request);
  queue.setSession(session);
  const [job] = queue.enqueue(['one'], 'submit', '05');
  await finish(queue);
  queue.action(job.id, 'sync');
  await finish(queue);
  assert.equal(submits, 1);
  assert.ok(queue.list().every((j) => j.state === 'succeeded'));
  assert.equal(queue.list()[0].remoteId, '123');
  assert.ok(applied.some((job) => job.result === 'approved'));
});
void test('ambiguous list matches fail closed and raw errors never escape', async () => {
  const { store } = memory();
  const row = {
    id: 1,
    car_num: draft.fields.plate,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status: 3,
  };
  const queue = new SubmissionQueue(store, adapter(), async () =>
    Response.json({
      code: '0000',
      data: { rows: [row, { ...row, id: 2 }], total: 2 },
    }),
  );
  queue.setSession(session);
  queue.enqueue(['one'], 'sync', '05');
  await finish(queue);
  assert.equal(queue.list()[0].state, 'failed');
  assert.match(queue.list()[0].message, /选择回执/);
  assert.equal(queue.list()[0].reportCandidateCount, 2);
  assert.equal(queue.list()[0].reportCandidates?.length, 2);
});

const uploadedMedia = {
  img_url_list: ['https://media.example.test/before.jpg?signature=test-only', 'https://media.example.test/during.jpg', 'https://media.example.test/after.jpg'],
  video_url_list: ['https://media.example.test/evidence.mp4'],
};
function duplicateReports() {
  return [
    { ...remoteRow, id: 1, report_num: 'QA-OLDER', report_time: '2026-09-20 08:10:00', location: '合成旧地点',
      img_list: ['https://media.example.test/old.jpg'], video_url_list: ['https://media.example.test/old.mp4'], status: 3 },
    { ...remoteRow, id: 2, report_num: 'QA-NEWER', report_time: '2026-09-20 08:13:30', location: '合成新地点',
      img_list: [...uploadedMedia.img_url_list].reverse(), video_url_list: uploadedMedia.video_url_list, status: 4 },
  ];
}
void test('uploaded material identities are durable before submit and uniquely match duplicates without retaining URLs', async () => {
  const { store } = memory();
  const ports = adapter();
  ports.upload = async () => uploadedMedia;
  let submits = 0;
  const rows = duplicateReports();
  const queue = new SubmissionQueue(store, ports, async (url, options) => {
    if (requestUrl(url).endsWith('report/submit')) {
      submits++;
      const saved = store.listAutomaticSubmissions().find(job => job.action === 'submit')!;
      assert.equal(saved.state, 'submitting');
      assert.deepEqual(saved.reportEvidence, reportEvidenceIdentity(uploadedMedia));
      assert.ok(!JSON.stringify(saved).includes('media.example.test'));
      return Response.json({ code: '0000', data: '操作成功' });
    }
    if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows, total: 2 } });
    assert.equal(JSON.parse(options?.body as string).id, '2', 'the approved but unrelated record must not win');
    return Response.json({ code: '0000', data: rows[1] });
  });
  queue.setSession(session);
  queue.enqueue(['uploaded'], 'submit', '05');
  await finish(queue);
  assert.equal(submits, 1);
  assert.equal(queue.list().find(job => job.action === 'sync')?.remoteId, '2');
  assert.equal(queue.list().find(job => job.action === 'sync')?.result, 'rejected');
  assert.ok(!JSON.stringify(queue.list()).includes('signature='));
  queue.stop();
});

void test('a known receipt distinguishes duplicate reports and verifies the fresh detail again', async () => {
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter());
  const [base] = queue.enqueue(['receipt'], 'sync', undefined);
  queue.stop();
  const rows = duplicateReports();
  let details = 0;
  for (const changed of [false, true]) {
    const client = new SubmissionClient(session, async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows, total: 2 } });
      details++;
      assert.equal(JSON.parse(options?.body as string).id, '2');
      return Response.json({ code: '0000', data: { ...rows[1], report_num: changed ? 'CHANGED' : 'QA-NEWER' } });
    });
    if (changed) await assert.rejects(findRemoteReport(client, { ...base, receipt: 'QA-NEWER' }), /详情与案件不一致/);
    else assert.equal((await findRemoteReport(client, { ...base, receipt: 'QA-NEWER' })).id, 2);
  }
  assert.equal(details, 2);
});

void test('equal media, partial media and changed details never silently pick an ambiguous report', async () => {
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter());
  const [base] = queue.enqueue(['ties'], 'sync', undefined);
  queue.stop();
  for (const mode of ['tie', 'partial', 'detail-changed'] as const) {
    const rows = duplicateReports();
    if (mode === 'tie') { rows[0].img_list = rows[1].img_list; rows[0].video_url_list = rows[1].video_url_list; }
    if (mode === 'partial') rows[1].video_url_list = ['https://media.example.test/different.mp4'];
    let details = 0;
    const client = new SubmissionClient(session, async url => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows, total: 2 } });
      details++;
      return Response.json({ code: '0000', data: { ...rows[1], img_list: ['https://media.example.test/changed.jpg'] } });
    });
    await assert.rejects(findRemoteReport(client, { ...base, reportEvidence: reportEvidenceIdentity(uploadedMedia) }),
      mode === 'detail-changed' ? /详情与案件不一致/ : AmbiguousReportError);
    assert.equal(details, mode === 'detail-changed' ? 1 : 0);
  }
});

void test('candidate selection resumes a failed sync, survives restart and never resubmits', async () => {
  const { store } = memory();
  const rows = duplicateReports();
  let pages = 0, details = 0;
  const request: typeof fetch = async (url, options) => {
    if (requestUrl(url).endsWith('pageQueryList')) {
      pages++;
      return Response.json({ code: '0000', data: { rows: rows.map(row => ({ ...row, token: 'must-not-persist', id_card: 'must-not-persist' })), total: 2 } });
    }
    assert.ok(requestUrl(url).endsWith('queryById'), 'candidate selection is read only');
    details++;
    assert.equal(JSON.parse(options?.body as string).id, '2');
    return Response.json({ code: '0000', data: rows[1] });
  };
  const first = new SubmissionQueue(store, adapter(), request);
  first.setSession(session);
  first.enqueue(['manual-duplicate'], 'sync', undefined);
  await finish(first);
  const failed = first.list()[0];
  assert.equal(failed.reportCandidateCount, 2);
  assert.deepEqual(failed.reportCandidates?.map(candidate => candidate.receipt), ['QA-NEWER', 'QA-OLDER']);
  assert.ok(!JSON.stringify(failed).includes('must-not-persist'));
  assert.ok(!JSON.stringify(failed).includes('media.example.test'));
  first.stop();
  const restarted = new SubmissionQueue(store, adapter(), request);
  restarted.action(failed.id, 'sync', '2');
  assert.equal(restarted.list()[0].state, 'auth_required');
  restarted.setSession({ ...session, id_card: 'another-account' });
  await finish(restarted);
  assert.equal(details, 0, 'candidate selection must retain its original owner');
  restarted.setSession(session);
  await finish(restarted);
  assert.equal(restarted.list()[0].state, 'succeeded');
  assert.equal(restarted.list()[0].result, 'rejected');
  assert.equal(restarted.list()[0].reportCandidates, undefined);
  restarted.enqueue(['manual-duplicate'], 'sync', undefined);
  await finish(restarted);
  assert.equal(pages, 1, 'the chosen binding is reused by later sync jobs');
  assert.equal(details, 2);
  restarted.stop();
});

void test('a wrong manually entered id is rejected and can return to candidate lookup', async () => {
  const { store, applied } = memory();
  const rows = duplicateReports();
  const queue = new SubmissionQueue(store, adapter(), async (url, options) => {
    if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows, total: 2 } });
    const id = JSON.parse(options?.body as string).id;
    return Response.json({ code: '0000', data: { ...rows[1], id: Number(id), car_num: '粤BOTHER' } });
  });
  queue.setSession(session);
  queue.enqueue(['wrong-id'], 'sync', undefined);
  await finish(queue);
  const job = queue.list()[0];
  assert.throws(() => queue.action(job.id, 'sync', 'not-a-number'), /数字形式/);
  queue.action(job.id, 'sync', '999');
  await finish(queue);
  assert.match(queue.list()[0].message, /详情与该案件不一致/);
  assert.equal(applied.length, 0);
  queue.action(job.id, 'sync');
  await finish(queue);
  assert.equal(queue.list()[0].reportCandidates?.length, 2);
  assert.equal(queue.list()[0].remoteId, undefined);
  queue.stop();
});
void test('sync scans beyond 500 reports, including early matches, and caches the verified id', async () => {
  for (const target of [1, 531]) {
    const { store } = memory();
    const pages: number[] = [];
    const row = { ...remoteRow, id: target };
    const request: typeof fetch = async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) {
        const { current_page: page, page_size: size } = JSON.parse(
          options?.body as string,
        );
        pages.push(page);
        assert.equal(size, 10);
        const rows = Array.from(
          { length: Math.min(10, 537 - (page - 1) * 10) },
          (_, i) => {
            const id = (page - 1) * 10 + i + 1;
            return id === target
              ? row
              : { ...remoteRow, id, car_num: '粤BOTHER' };
          },
        );
        return Response.json({ code: '0000', data: { rows, total: 537 } });
      }
      assert.ok(requestUrl(url).endsWith('queryById'));
      assert.equal(JSON.parse(options?.body as string).id, String(target));
      return Response.json({ code: '0000', data: row });
    };
    const queue = new SubmissionQueue(store, adapter(), request);
    queue.setSession(session);
    queue.enqueue(['one'], 'sync', undefined);
    await finish(queue);
    const job = queue.list()[0];
    assert.equal(job.state, 'succeeded');
    assert.equal(job.remoteId, String(target));
    assert.equal(pages.length, 54);
    assert.equal(pages.at(-1), 54);
    await findRemoteReport(new SubmissionClient(session, request), job);
    assert.equal(pages.length, 54, 'a known id skips pagination');
  }
});
void test('a second matching report past 500 prevents association with the early match', async () => {
  const { store } = memory();
  let details = 0;
  const queue = new SubmissionQueue(store, adapter(), async (url, options) => {
    if (!requestUrl(url).endsWith('pageQueryList')) {
      details++;
      return Response.json({ code: '0000', data: remoteRow });
    }
    const page = JSON.parse(options?.body as string).current_page;
    const rows = Array.from({ length: 10 }, (_, i) => {
      const id = (page - 1) * 10 + i + 1;
      return {
        ...remoteRow,
        id,
        car_num: id === 1 || id === 510 ? remoteRow.car_num : '粤BOTHER',
      };
    });
    return Response.json({ code: '0000', data: { rows, total: 510 } });
  });
  queue.setSession(session);
  queue.enqueue(['one'], 'sync', undefined);
  await finish(queue);
  assert.equal(queue.list()[0].state, 'failed');
  assert.match(queue.list()[0].message, /选择回执/);
  assert.equal(details, 0);
  assert.equal(queue.list()[0].remoteId, undefined);
});

void test('manual reports reuse verified bindings after restart and still refresh the detail status', async () => {
  const { store } = memory();
  let pages = 0, details = 0, status = 0;
  const request: typeof fetch = async (url) => {
    assert.ok(!requestUrl(url).endsWith('report/submit'), 'status lookup must never submit');
    const list = requestUrl(url).endsWith('pageQueryList');
    if (list) pages++; else details++;
    const row = { ...remoteRow, status };
    return Response.json({ code: '0000', data: list ? { rows: [row], total: 1 } : row });
  };
  const first = new SubmissionQueue(store, adapter(), request);
  first.setSession(session);
  first.enqueue(['manual'], 'sync', undefined);
  await finish(first);
  assert.equal(first.list()[0].remoteId, '123');
  first.stop();
  status = 3;
  const restarted = new SubmissionQueue(store, adapter(), request);
  restarted.setSession(session);
  restarted.enqueue(['manual'], 'sync', undefined);
  await finish(restarted);
  assert.equal(pages, 1, 'the durable association must survive new query jobs and process restart');
  assert.equal(details, 2, 'cached lists must never serve as fresh audit results');
  assert.equal(restarted.list().at(-1)?.result, 'approved');
  restarted.stop();
});

void test('unbound reports share one complete list per batch, with separate verified details', async () => {
  const { store } = memory();
  const ports = adapter();
  ports.snapshot = caseId => ({ draft: { ...structuredClone(draft), fields: { ...draft.fields,
    plate: caseId === 'first' ? '粤BTEST1' : '粤BTEST2' } }, exportId: `export-${caseId}` });
  let pages = 0, details = 0;
  const rows = Array.from({ length: 23 }, (_, i) => ({ ...remoteRow, id: i + 1,
    car_num: i === 0 ? '粤BTEST1' : i === 22 ? '粤BTEST2' : '粤BOTHER' }));
  const queue = new SubmissionQueue(store, ports, async (url, options) => {
    if (requestUrl(url).endsWith('pageQueryList')) {
      pages++;
      const page = JSON.parse(options?.body as string).current_page;
      return Response.json({ code: '0000', data: { rows: rows.slice((page - 1) * 10, page * 10), total: rows.length } });
    }
    assert.ok(requestUrl(url).endsWith('queryById'));
    details++;
    return Response.json({ code: '0000', data: rows[Number(JSON.parse(options?.body as string).id) - 1] });
  });
  queue.setSession(session);
  queue.enqueue(['first', 'last'], 'sync', undefined);
  await finish(queue);
  assert.equal(pages, 3, 'two cases must not scan the same three pages twice');
  assert.equal(details, 2);
  assert.deepEqual(queue.list().map(job => [job.state, job.remoteId]), [['succeeded', '1'], ['succeeded', '23']]);
  queue.stop();
});

void test('verified report bindings never cross accounts or changed export versions', async () => {
  for (const changed of ['account', 'version'] as const) {
    const { store } = memory();
    const ports = adapter();
    let pages = 0;
    const request: typeof fetch = async url => {
      const list = requestUrl(url).endsWith('pageQueryList');
      if (list) pages++;
      return Response.json({ code: '0000', data: list ? { rows: [remoteRow], total: 1 } : remoteRow });
    };
    const first = new SubmissionQueue(store, ports, request);
    first.setSession(session);
    first.enqueue(['manual'], 'sync', undefined);
    await finish(first);
    first.stop();
    if (changed === 'version') ports.snapshot = () => ({ draft: { ...structuredClone(draft),
      fields: { ...draft.fields, road: '另一版本的道路' } }, exportId: 'another-export' });
    const next = new SubmissionQueue(store, ports, request);
    next.setSession(changed === 'account' ? { ...session, id_card: 'another-test-identity' } : session);
    next.enqueue(['manual'], 'sync', undefined);
    await finish(next);
    assert.equal(pages, 2, `${changed} must not reuse a previous binding`);
    next.stop();
  }
});

void test('a list changing totals during pagination cannot associate a partial match', async () => {
  const { store } = memory();
  let page = 0, details = 0;
  const queue = new SubmissionQueue(store, adapter(), async url => {
    if (!requestUrl(url).endsWith('pageQueryList')) details++;
    page++;
    return Response.json({ code: '0000', data: { rows: [{ ...remoteRow, id: page }], total: page === 1 ? 20 : 21 } });
  });
  queue.setSession(session);
  queue.enqueue(['manual'], 'sync', undefined);
  await finish(queue);
  assert.match(queue.list()[0].message, /查询期间有变化/);
  assert.equal(queue.list()[0].remoteId, undefined);
  assert.equal(details, 0);
  queue.stop();
});
void test('incomplete or repeating pagination stops without associating a partial match', async () => {
  for (const mode of ['empty', 'repeat', 'missing-id'] as const) {
    const { store } = memory();
    let calls = 0;
    const queue = new SubmissionQueue(store, adapter(), async () => {
      calls++;
      const rows =
        calls === 1
          ? [remoteRow]
          : mode === 'empty'
            ? []
            : mode === 'repeat'
              ? [remoteRow]
              : [{ ...remoteRow, id: null }];
      return Response.json({ code: '0000', data: { rows, total: 20 } });
    });
    queue.setSession(session);
    queue.enqueue(['one'], 'sync', undefined);
    await finish(queue);
    assert.equal(calls, 2);
    assert.equal(queue.list()[0].state, 'failed');
    assert.equal(queue.list()[0].remoteId, undefined);
    assert.match(queue.list()[0].message, /分页不完整|分页重复|缺少有效编号/);
  }
});
void test('each submit is durably recorded, then automatically synced before the next submit', async () => {
  const { store } = memory();
  const calls: string[] = [];
  const queue: SubmissionQueue = new SubmissionQueue(
    store,
    adapter(),
    async (url, options) => {
      const path = requestUrl(url).split('/svr-service/')[1];
      calls.push(path);
      if (path === 'report/pageQueryList') {
        const original = queue
          .list()
          .findLast(
            (job) => job.action === 'submit' && job.state === 'succeeded',
          );
        assert.ok(original?.submittedAt);
        assert.equal(original.syncAfterSubmit, true);
        assert.equal(original.applied, true);
      }
      return success(url, options);
    },
  );
  queue.setSession(session);
  queue.enqueue(['one', 'two'], 'submit', '01');
  await finish(queue);
  assert.deepEqual(
    calls,
    Array.from({ length: 2 }, () => [
      'report/submit',
      'report/pageQueryList',
      'report/queryById',
    ]).flat(),
  );
  const submissions = queue.list().filter((job) => job.action === 'submit');
  assert.equal(submissions.length, 2);
  for (const job of submissions) {
    assert.equal(job.remoteId, '123');
    assert.equal(job.receipt, remoteRow.report_num);
    assert.equal(job.remoteStatus, 0);
    assert.equal(job.message, '受理中');
    assert.equal(
      queue.list().filter((sync) => sync.reconciles === job.id).length,
      1,
    );
  }
  queue.action(submissions[0].id, 'sync');
  await finish(queue);
  assert.deepEqual(calls.slice(-1), ['report/queryById']);
  assert.equal(
    calls.filter((path) => path === 'report/pageQueryList').length,
    2,
  );
  assert.equal(calls.filter((path) => path === 'report/submit').length, 2);
});
void test('a not-yet-visible report only fails the sync and can be retried without re-submitting', async () => {
  const { store } = memory();
  let visible = false,
    submits = 0;
  const request: typeof fetch = async (url, options) => {
    if (requestUrl(url).endsWith('report/submit')) submits++;
    if (requestUrl(url).endsWith('pageQueryList') && !visible)
      return Response.json({ code: '0000', data: { rows: [], total: 0 } });
    return success(url, options);
  };
  const queue = new SubmissionQueue(store, adapter(), request);
  queue.setSession(session);
  const [original] = queue.enqueue(['one'], 'submit', '01');
  await finish(queue);
  const sync = queue.list().find((job) => job.reconciles === original.id)!;
  assert.equal(sync.state, 'failed');
  assert.match(sync.message, /尚未找到对应举报/);
  assert.equal(queue.list()[0].state, 'succeeded');
  assert.throws(() => queue.action(original.id, 'retry'));
  assert.throws(() => queue.enqueue(['one'], 'submit', '01'), /重复提交/);
  queue.stop();
  const restarted = new SubmissionQueue(store, adapter(), request);
  assert.equal(
    restarted.list().length,
    2,
    'a failed automatic sync is not duplicated on startup',
  );
  visible = true;
  restarted.setSession(session);
  restarted.action(sync.id, 'retry');
  await finish(restarted);
  assert.equal(restarted.list()[0].remoteId, '123');
  assert.equal(submits, 1);
});
void test('login expiry during automatic sync pauses it and the next submit, without resending the successful one', async () => {
  const { store } = memory();
  let expired = true,
    submits = 0;
  const queue = new SubmissionQueue(store, adapter(), async (url, options) => {
    if (requestUrl(url).endsWith('report/submit')) submits++;
    if (requestUrl(url).endsWith('pageQueryList') && expired)
      return Response.json({ code: '2100' });
    return success(url, options);
  });
  queue.setSession(session);
  queue.enqueue(['one', 'two'], 'submit', '01');
  await finish(queue);
  assert.equal(submits, 1);
  assert.equal(queue.list()[0].state, 'succeeded');
  assert.ok(
    queue
      .list()
      .slice(1)
      .every((job) => job.state === 'auth_required'),
  );
  expired = false;
  queue.setSession({ ...session, token: 'refreshed' });
  await finish(queue);
  assert.equal(submits, 2);
  assert.ok(
    queue
      .list()
      .every((job) => job.state === 'succeeded' && job.remoteId === '123'),
  );
});
void test('restart recovers the post-submit sync intent exactly once without backfilling legacy successes', async () => {
  const { store } = memory();
  const originalQueue = new SubmissionQueue(store, adapter(), success);
  const [original] = originalQueue.enqueue(['one'], 'submit', '01');
  store.saveAutomaticSubmission({
    ...original,
    state: 'succeeded',
    submittedAt: original.createdAt,
    syncAfterSubmit: true,
  });
  originalQueue.stop();
  let submits = 0;
  const request: typeof fetch = async (url, options) => {
    if (requestUrl(url).endsWith('report/submit')) submits++;
    return success(url, options);
  };
  const restarted = new SubmissionQueue(store, adapter(), request);
  assert.equal(restarted.list().length, 2);
  assert.equal(restarted.list()[1].state, 'auth_required');
  assert.equal(restarted.list()[1].reconciles, original.id);
  restarted.stop();
  const again = new SubmissionQueue(store, adapter(), request);
  assert.equal(again.list().length, 2);
  again.setSession(session);
  await finish(again);
  assert.equal(again.list()[0].remoteId, '123');
  assert.equal(submits, 0);
  again.stop();
  store.saveAutomaticSubmission({
    ...original,
    state: 'succeeded',
    syncAfterSubmit: undefined,
    id: 'legacy',
  });
  const legacy = new SubmissionQueue(store, adapter(), request);
  assert.equal(
    legacy.list().filter((job) => job.reconciles === 'legacy').length,
    0,
  );
});
void test('protocol rejects malformed bodies, unauthorized and non-success codes with no credential leakage', async () => {
  for (const [body, status, kind] of [
    [{ msg: 'token expired' }, 401, 'auth'],
    [null, 200, 'uncertain'],
    [{ code: '9999', msg: 'secret-profile' }, 200, 'uncertain'],
  ] as const) {
    const client = new SubmissionClient(session, async () =>
      Response.json(body, { status }),
    );
    await assert.rejects(
      () => client.post('report/submit', {}),
      (e: unknown) =>
        e instanceof SubmissionError &&
        e.kind === kind &&
        !e.message.includes('secret-profile'),
    );
  }
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'automatic-submit-'))),
    index = new MediaIndex(join(root, 'index.sqlite'));
  const scanId = index.beginScan(root);
  function media(name: string, kind: 'photo' | 'video') {
    writeFileSync(join(root, name), 'fixture');
    return index.upsertMediaFile({
      path: join(root, name),
      rootPath: root,
      relativePath: name,
      name,
      extension: kind === 'photo' ? 'jpg' : 'mp4',
      kind,
      mimeType: kind === 'photo' ? 'image/jpeg' : 'video/mp4',
      size: 7,
      mtimeMs: 1,
      scanId,
    }).file;
  }
  const photo = media('test.jpg', 'photo'),
    video = media('video.mp4', 'video');
  index.setMediaMetadata(video.id, {
    capturedAt: draft.videoStartTime,
    durationMs: 60000,
  });
  const reviewed = {
    ...draft,
    evidence: (['before', 'during', 'after'] as const).map((role, i) => ({
      role,
      videoId: video.id,
      sourceFingerprint: index.fingerprint(video),
      offsetSeconds: 7 + i * 3,
      manualConfirmed: true,
      plateReadable: true,
    })),
    videoId: video.id,
    sourceKey: index.reviewSourceKey(photo.id, video.id, 0),
  };
  index.saveReview(photo.id, 0, reviewed);
  const dir = join(root, 'export');
  mkdirSync(dir);
  const bytes = Buffer.from('fake-video-bytes-for-chunk-test');
  writeFileSync(join(dir, 'upload.mp4'), bytes);
  for (const name of ['01_before.jpg', '02_during.jpg', '03_after.jpg'])
    writeFileSync(join(dir, name), Buffer.from([255, 216, 255, 217]));
  index.recordReviewExport(photo.id, 1, {
    caseId: 'export',
    casePath: dir,
    contentFingerprint: contentFingerprint(reviewed),
    uploadSha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return { root, index, photo, video, reviewed, bytes };
}
void test('startup and periodic review sync read pending cases and reuse the bound detail without submitting or archiving', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture();
  const profile = new LocalSubmissionProfileStore(join(f.root, 'private', 'profile.json'));
  profile.save(submissionProfile(session));
  f.index.setCaseSubmission(f.photo.id, { submitted: true, note: '在小程序提交' });
  const submittedAt = f.index.getHistoryCase(f.photo.id)!.submission.submittedAt;
  const ports = localSubmissionAdapter(f.index, async () => { throw Error('must not export'); });
  let archives = 0;
  ports.archive = async () => { archives++; return { deletedBytes: 0, retained: [] }; };
  const token = 'a'.repeat(32);
  const calls: string[] = [];
  let status = 0;
  let expired = false;
  const passes: Array<{outcome:string;reason?:string;counts:{selected:number;checked:number;updated:number}}> = [];
  const queue = new SubmissionQueue(f.index, ports, async (input, init) => {
    const path = new URL(requestUrl(input)).pathname.split('/svr-service/')[1];
    calls.push(path);
    assert.equal(new Headers(init?.headers).get('token'), token);
    if (expired) return Response.json({ code: '2100' });
    const detail = { ...remoteRow, status, failure_reason: '过程不完整', id_card: session.id_card };
    return Response.json({
      code: '0000',
      data: path === 'report/pageQueryList' ? { total: 1, rows: [detail] } : detail,
    });
  }, profile);
  try {
    queue.startReviewSync({ readLocalToken: async () => token, intervalMs: 1000, onPass:pass=>passes.push(pass) });
    await queue.drain();
    assert.deepEqual(calls, ['report/pageQueryList', 'report/queryById']);
    assert.equal(queue.auth().ready, false, 'startup read does not activate the submit queue');
    assert.equal(queue.list()[0].remoteId, String(remoteRow.id));

    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(calls.at(-1), 'report/queryById');
    assert.equal(queue.list().length, 1, 'unchanged pending checks do not add tasks');

    expired = true;
    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(f.index.getHistoryCase(f.photo.id)?.workflowState, 'awaiting_review');

    expired = false;
    status = 4;
    t.mock.timers.tick(1000);
    await queue.drain();
    const row = f.index.getHistoryCase(f.photo.id);
    assert.equal(row?.workflowState, 'rejected');
    assert.equal(row?.platformReview?.note, '审核未通过：过程不完整');
    assert.equal(row?.submission.submittedAt, submittedAt);
    assert.equal(row?.submission.note, '在小程序提交');
    assert.deepEqual(calls, ['report/pageQueryList', ...Array(4).fill('report/queryById')]);
    assert.equal(archives, 0);
    assert.equal(queue.list().some(job => job.archive), false);

    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(calls.length, 5, 'reviewed cases are no longer polled');
    assert.deepEqual(passes.map(pass=>[pass.outcome,pass.reason,pass.counts.selected,pass.counts.checked,pass.counts.updated]),[
      ['success',undefined,1,1,1],['success',undefined,1,1,0],['blocked','auth',1,1,0],['success',undefined,1,1,1],
    ]);
  } finally {
    queue.stop();
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('background review sync skips ambiguous, foreign and older reports and yields to a local review while in flight', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const f = fixture();
  f.index.setCaseSubmission(f.photo.id, { submitted: true });
  const ports = localSubmissionAdapter(f.index, async () => { throw Error('must not export'); });
  let phase: 'ambiguous' | 'foreign' | 'older-export' | 'local-review' = 'ambiguous';
  const queue = new SubmissionQueue(f.index, ports, async (input) => {
    const detail = {
      ...remoteRow,
      status: 4,
      id_card: phase === 'foreign' ? 'another-identity' : session.id_card,
      report_time: phase === 'older-export' ? '2026-09-20 08:05:00' : new Date().toISOString(),
    };
    if (requestUrl(input).endsWith('/pageQueryList')) {
      const rows = phase === 'ambiguous' ? [detail, { ...detail, id: 456 }] : [detail];
      return Response.json({ code: '0000', data: { total: rows.length, rows } });
    }
    if (phase === 'local-review') {
      const revision = f.index.workflowRevision(f.photo.id);
      f.index.caseCommand(f.photo.id, revision, 'manual-approval', 'approved', '已人工核对');
    }
    return Response.json({ code: '0000', data: detail });
  });
  try {
    queue.setSession(session);
    queue.startReviewSync({ readLocalToken: async () => { throw Error('session already active'); }, intervalMs: 1000 });
    await queue.drain();
    assert.equal(queue.list().length, 0);

    phase = 'foreign';
    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(f.index.getHistoryCase(f.photo.id)?.workflowState, 'awaiting_review');
    assert.equal(queue.list().length, 0);

    f.index.recordReviewExport(f.photo.id, 1, { caseId: 're-export', casePath: join(f.root, 'export') });
    f.index.setCaseSubmission(f.photo.id, { submitted: true });
    phase = 'older-export';
    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(f.index.getHistoryCase(f.photo.id)?.workflowState, 'awaiting_review');
    assert.equal(queue.list().length, 0);

    phase = 'local-review';
    t.mock.timers.tick(1000);
    await queue.drain();
    assert.equal(f.index.getHistoryCase(f.photo.id)?.workflowState, 'approved');
    assert.equal(f.index.getHistoryCase(f.photo.id)?.platformReview?.note, '已人工核对');
    assert.equal(queue.list().length, 0);
  } finally {
    queue.stop();
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('legacy package with photo timestamp is regenerated and history follows selected evidence', () => {
  const f = fixture();
  try {
    const current = f.index.getReview(f.photo.id)!;
    const changed = { ...current.draft, eventTime: '2026-09-20T00:00:40Z' };
    const saved = f.index.saveReview(f.photo.id, current.revision, changed);
    f.index.recordReviewExport(f.photo.id, saved.revision, {
      caseId: 'old-photo-time-export',
      casePath: join(f.root, 'export'),
      contentFingerprint: contentFingerprint(changed),
    });
    const ports = localSubmissionAdapter(f.index, async () => 'unused');
    const snapshot = ports.snapshot(f.photo.id, 'submit');
    assert.equal(snapshot.eventTime, '2026-09-20T00:00:10.000Z');
    assert.equal(snapshot.exportId, '');
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.eventTime,
      '2026-09-20T00:00:10.000Z',
    );
    f.index.recordReviewExport(f.photo.id, saved.revision, {
      caseId: 'corrected-export',
      casePath: join(f.root, 'export'),
      contentFingerprint: contentFingerprint(changed),
      evidenceEventTime: '2026-09-20T00:00:10.033Z',
    });
    assert.equal(
      ports.snapshot(f.photo.id, 'submit').eventTime,
      '2026-09-20T00:00:10.033Z',
    );
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.eventTime,
      '2026-09-20T00:00:10.033Z',
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('queued submission reuses the verified export after source index pruning and records the platform receipt', async () => {
  const f = fixture();
  const calls: string[] = [];
  try {
    const eventTime = '2026-09-20T00:00:10.033Z';
    f.index.recordReviewExport(f.photo.id, 1, {
      caseId: 'verified-export',
      casePath: join(f.root, 'export'),
      evidenceEventTime: eventTime,
      uploadSha256: createHash('sha256').update(f.bytes).digest('hex'),
    });
    const request: typeof fetch = async (url, options) => {
      const path = (url as string).split('/svr-service/')[1];
      calls.push(path);
      assert.equal(new Headers(options?.headers).get('token'), session.token);
      let data: unknown;
      if (path === 'file/upload') {
        assert.ok(options?.body instanceof FormData);
        data = { picUrl: 'opaque-image-key' };
      } else if (path === 'report/submit') {
        const body = JSON.parse(options?.body as string);
        assert.equal(body.car_type, '05');
        assert.equal(body.type, 4);
        assert.equal(body.illegal_time, remoteRow.illegal_time);
        assert.equal(Object.hasOwn(body, 'description'), false);
        assert.equal(body.location, '测试路东行入口路段');
        assert.equal(body.display_location, body.location);
        assert.equal(body.is_real_name, 0);
        assert.equal(body.img_ids.length, 3);
        assert.equal(body.video_url_list.length, 1);
        assert.ok(Math.abs(body.gpsx - 113.9) < 1e-6);
        assert.ok(Math.abs(body.gpsy - 22.6) < 1e-6);
        data = '操作成功';
      } else if (path === 'report/pageQueryList')
        data = { rows: [remoteRow], total: 1 };
      else if (path === 'report/queryById') data = remoteRow;
      else data = 'ok';
      return path.startsWith('file/')
        ? Response.json({ code: 0, extend: data })
        : Response.json({ code: '0000', data });
    };
    const queue = new SubmissionQueue(
      f.index,
      localSubmissionAdapter(f.index, async () => {
        throw Error('should reuse export');
      }),
      request,
      null,
      undefined,
      undefined,
      () => ({
        adapter: {
          materialId: 'test.platform.mock',
          displayName: '测试在线平台',
          channel: 'mock',
          maxBytes: null,
          profileNamespace: 'test.transport.mock',
          client: (s, req) => new SubmissionClient(s, req),
          async upload(indexArg, jobArg, draftArg, clientArg) {
            assert.equal(isPlatformVehicleType(jobArg.carType), true);
            const imgs: string[] = [];
            for (const role of ['before', 'during', 'after'] as const) {
              await openExportEvidence(indexArg, jobArg.caseId, jobArg.exportId, role);
              const uploaded = (await clientArg.post('file/upload', new FormData(), true)) as { picUrl?: string };
              imgs.push(uploaded.picUrl ?? 'pic');
            }
            return reportBody(draftArg, jobArg, clientArg, [1, 2, 3], imgs, 'https://example.invalid/video.mp4');
          },
        },
        release() {},
      }),
    );
    queue.setSession(session);
    queue.enqueue([f.photo.id], 'submit', '05');
    const scanId = f.index.beginScan(f.root);
    f.index.finishScan({
      scanId,
      rootPath: f.root,
      status: 'complete',
      discovered: 0,
      inserted: 0,
      updated: 0,
      unchanged: 0,
      pruneMissing: true,
    });
    assert.equal(f.index.getMediaById(f.video.id), null);
    assert.equal(f.index.evidenceTimingForDraft(f.reviewed), null);
    await finish(queue);
    assert.equal(queue.list()[0].state, 'succeeded');
    assert.equal(queue.list()[0].eventTime, eventTime);
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.workflowState,
      'awaiting_review',
    );
    assert.equal(f.index.listSubmissionRecords(f.photo.id).length, 1);
    assert.deepEqual(calls.slice(-3), [
      'report/submit',
      'report/pageQueryList',
      'report/queryById',
    ]);
    assert.equal(queue.list()[0].remoteId, '123');
    assert.equal(
      f.index.listSubmissionRecords(f.photo.id)[0].note,
      remoteRow.report_num,
    );
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.submission.receipt,
      remoteRow.report_num,
    );
    assert.equal(calls.filter((p) => p === 'file/upload').length, 3);
    const restarted = new SubmissionQueue(f.index, adapter(), request);
    assert.equal(restarted.auth().ready, false);
    assert.equal(restarted.list().length, 2);
    assert.ok(
      !readFileSync(f.index.databasePath).includes(Buffer.from(session.token)),
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('a failed case is retried through its task and concurrent duplicate retry is blocked', () => {
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter(), success);
  const [first] = queue.enqueue(['one'], 'submit', '05');
  store.saveAutomaticSubmission({ ...first, state: 'failed' });
  assert.throws(
    () => queue.enqueue(['one'], 'submit', '05'),
    /已有失败的提交任务/,
  );
  store.saveAutomaticSubmission({
    ...first,
    id: 'older-duplicate',
    state: 'failed',
  });
  queue.action(first.id, 'retry');
  assert.throws(() => queue.action('older-duplicate', 'retry'), /请勿重复重试/);
  assert.equal(queue.list().length, 2);
});

void test('a case edited during remote POST keeps receipt on original export and does not mark new version submitted', async () => {
  const f = fixture();
  try {
    const ports = localSubmissionAdapter(f.index, async () => 'export');
    ports.upload = async () => ({});
    const request: typeof fetch = async (url, options) => {
      if (!requestUrl(url).endsWith('report/submit'))
        return success(url, options);
      const current = f.index.getReview(f.photo.id)!;
      f.index.saveReview(f.photo.id, current.revision, {
        ...current.draft,
        fields: { ...current.draft.fields, plate: '粤BOTHER' },
        status: 'unreviewed',
      });
      return Response.json({ code: '0000', data: '操作成功' });
    };
    const queue = new SubmissionQueue(f.index, ports, request);
    queue.setSession(session);
    queue.enqueue([f.photo.id], 'submit', '05');
    await finish(queue);
    assert.equal(queue.list()[0].state, 'succeeded');
    assert.equal(queue.list()[0].remoteId, '123');
    assert.equal(queue.list()[1].state, 'succeeded');
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.submission.status,
      'not_submitted',
    );
    assert.equal(
      f.index.listSubmissionRecords(f.photo.id)[0].exportId,
      'export',
    );
    assert.match(queue.list()[0].message, /案件已修改/);
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('queue recovers a durable successful receipt into local history exactly once', async () => {
  const f = fixture();
  try {
    const job: SubmissionJob = {
      id: 'durable-success',
      caseId: f.photo.id,
      exportId: 'export',
      fingerprint: contentFingerprint(f.index.getReview(f.photo.id)!.draft),
      action: 'submit',
      type: 4,
      carType: '05',
      state: 'succeeded',
      plate: draft.fields.plate,
      eventTime: draft.eventTime,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      message: '已提交',
      progress: 100,
      submittedAt: new Date().toISOString(),
      receipt: 'fallback',
    };
    f.index.saveAutomaticSubmission(job);
    new SubmissionQueue(f.index, adapter(), success);
    new SubmissionQueue(f.index, adapter(), success);
    assert.equal(
      f.index.getHistoryCase(f.photo.id)?.workflowState,
      'awaiting_review',
    );
    assert.equal(f.index.listSubmissionRecords(f.photo.id).length, 1);
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('batch validation is all-or-nothing; unsupported types create no tasks', () => {
  const { store } = memory();
  const ports = adapter();
  ports.snapshot = (id) => ({
    draft:
      id === 'bad'
        ? { ...draft, fields: { ...draft.fields, violationCode: '80315' } }
        : draft,
    exportId: 'export',
  });
  const queue = new SubmissionQueue(store, ports, success);
  assert.throws(
    () => queue.enqueue(['one', 'bad'], 'submit', '05'),
    /尚未映射平台举报类别/,
  );
  assert.equal(queue.list().length, 0);
});
void test('user-confirmed 8003C/D maps to other, while unknown codes require explicit category', () => {
  const { store } = memory();
  const ports = adapter();
  ports.snapshot = (id) => ({
    draft: {
      ...draft,
      fields: {
        ...draft.fields,
        violationCode: id === 'unknown' ? '80315' : '8003C或8003D',
        violationType: id === 'unknown' ? '占用黄方格' : '未交替通行',
      },
    },
    exportId: 'export',
  });
  const queue = new SubmissionQueue(store, ports, success);
  assert.deepEqual(
    queue.preview(['alternating', 'unknown']).map(({ type }) => type),
    [99, undefined],
  );
  assert.throws(
    () => queue.enqueue(['alternating', 'unknown'], 'submit', '05'),
    /80315 尚未映射/,
  );
  assert.equal(queue.list().length, 0);
  assert.throws(
    () => queue.enqueue(['unknown'], 'submit', '05', { unknown: 123 }),
    /有效的平台举报类别/,
  );
  assert.equal(queue.list().length, 0);
  const jobs = queue.enqueue(['alternating', 'unknown'], 'submit', '05', {
    unknown: 99,
  });
  assert.deepEqual(
    jobs.map(({ type, typeSource }) => [type, typeSource]),
    [
      [99, 'verified'],
      [99, 'manual'],
    ],
  );
});

void test('confirmed platform enums preserve exact categories and never guess other or vehicle type', async () => {
  const {
    resolvePlatformViolation,
    platformStatusLabels,
    platformRemoteVehicleTypeLabels,
    platformRemoteViolationTypeLabels,
    suggestPlatformVehicleType,
    plateFormatHint,
    requiredPlatformVehicleType,
    isPlatformVehicleType,
    isBareHongKongPlate,
  } = await import('../lib/submission/catalog.ts');
  assert.equal(platformStatusLabels[0], '受理中');
  assert.equal(platformStatusLabels[3], '审核通过');
  assert.equal(platformStatusLabels[4], '审核未通过');
  assert.equal(platformRemoteVehicleTypeLabels['08'], '警车');
  assert.equal(platformRemoteVehicleTypeLabels['09'], '挂车');
  assert.equal(platformRemoteViolationTypeLabels[1], '违停');
  assert.equal(platformRemoteViolationTypeLabels[6], '客运大巴超员');
  assert.equal(platformRemoteViolationTypeLabels[7], '客运大巴超速');
  for (const [code, expected] of [
    ['86371', 3],
    ['81030', 5],
    ['1117', 4],
    ['81001', 8],
    ['1355', 9],
    ['4312', 9],
    ['6023', 9],
    ['8001C或8001D', 9],
    ['8003C或8003D', 99],
    ['8003C', 99],
    ['8003D', 99],
  ] as const)
    assert.equal(resolvePlatformViolation(code, ''), expected);
  assert.equal(resolvePlatformViolation('80314', ''), 2);
  assert.equal(resolvePlatformViolation('80314', '占用非机动车道或公交车道行驶'), undefined);
  assert.equal(resolvePlatformViolation('', '其他'), 99);
  for (const name of ['占用公交车道', '占公交车道', '占用公交车道行驶'])
    assert.equal(resolvePlatformViolation('', name), 2);
  assert.equal(resolvePlatformViolation('', '占用非机动车道行驶'), undefined);
  assert.equal(resolvePlatformViolation('未知代码', '其他'), undefined);
  assert.equal(resolvePlatformViolation('__proto__', '其他'), undefined);
  assert.equal(resolvePlatformViolation('', '其他未核对行为'), undefined);
  for (const code of ['01', '02', '03', '04', '05', '06'])
    assert.equal(isPlatformVehicleType(code), true);
  assert.equal(isPlatformVehicleType('08'), false);
  assert.equal(suggestPlatformVehicleType('京A·00001'), '01');
  assert.equal(suggestPlatformVehicleType('京A·D12345'), '05');
  assert.equal(suggestPlatformVehicleType('沪A-D54321'), '05');
  assert.equal(suggestPlatformVehicleType('粤Z·0001港'), '04');
  assert.equal(suggestPlatformVehicleType('粤Z·0001澳'), '04');
  assert.equal(suggestPlatformVehicleType('AB2359'), '04');
  assert.equal(suggestPlatformVehicleType('AB 2359'), '04');
  assert.equal(isBareHongKongPlate('AB2359'), true);
  assert.equal(suggestPlatformVehicleType('京A·AB235'), '01');
  assert.equal(suggestPlatformVehicleType('AB235'), undefined);
  assert.equal(suggestPlatformVehicleType('京A·12345D'), '06');
  assert.equal(suggestPlatformVehicleType('京A·1234警'), '01');
  assert.equal(suggestPlatformVehicleType('京A·1234挂'), '02');
  assert.equal(requiredPlatformVehicleType('京A·12345D')?.value, '06');
  assert.equal(requiredPlatformVehicleType('粤Z·0001澳')?.value, '04');
  assert.equal(plateFormatHint('京A·12345D'), undefined);
  assert.equal(suggestPlatformVehicleType('京A·123456'), undefined);
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter(), success);
  assert.throws(
    () => queue.enqueue(['one'], 'submit', {}),
    /选择已核实的平台车型/,
  );
  assert.equal(queue.list().length, 0);
  queue.enqueue(['one', 'two'], 'submit', { one: '01', two: '05' });
  assert.deepEqual(
    queue.list().map((j) => j.carType),
    ['01', '05'],
  );
  assert.ok(queue.list().every((j) => j.vehicleConfirmed));
});
void test('special plate enforces required verified vehicle type', () => {
  const { store } = memory();
  let plate = '粤B·12345D';
  const queue = new SubmissionQueue(
    store,
    {
      ...adapter(),
      snapshot: () => ({
        draft: {
          ...structuredClone(draft),
          fields: { ...draft.fields, plate },
        },
        exportId: 'export',
      }),
    },
    success,
  );
  assert.throws(
    () => queue.enqueue(['large-nev'], 'submit', '01'),
    /大型新能源车必须选择对应平台车型（06）/,
  );
  const [largeNevJob] = queue.enqueue(['large-nev'], 'submit', '06');
  assert.equal(largeNevJob.carType, '06');
  assert.equal(queue.list().length, 1);
  plate = '京A·1234挂';
  assert.throws(
    () => queue.enqueue(['trailer'], 'submit', '01'),
    /黄牌（挂车）必须选择对应平台车型（02）/,
  );
  const [trailerJob] = queue.enqueue(['trailer'], 'submit', '02');
  assert.equal(trailerJob.carType, '02');
});
void test('Hong Kong and Macau plates enforce car_type 04', () => {
  const { store } = memory();
  let plate = '粤Z·1234港';
  const queue = new SubmissionQueue(
    store,
    {
      ...adapter(),
      snapshot: () => ({
        draft: {
          ...structuredClone(draft),
          fields: { ...draft.fields, plate },
        },
        exportId: 'export',
      }),
    },
    success,
  );
  assert.throws(
    () => queue.enqueue(['hk'], 'submit', '01'),
    /港澳号牌必须选择对应平台车型（04）/,
  );
  const [job] = queue.enqueue(['hk'], 'submit', '04');
  assert.equal(job.carType, '04');
  assert.equal(job.plate, plate);
  const body = reportBody(
    { ...draft, fields: { ...draft.fields, plate } },
    job,
    new SubmissionClient(session, success),
    [],
    [],
    'video-url',
  );
  assert.equal(body.car_num, '粤Z1234港');
  assert.equal(body.car_type, '04');
  plate = '粤Z·1234澳';
  assert.throws(
    () => queue.enqueue(['macau'], 'submit', '01'),
    /港澳号牌必须选择对应平台车型（04）/,
  );
  const [macauJob] = queue.enqueue(['macau'], 'submit', '04');
  assert.equal(macauJob.carType, '04');
  plate = 'AB 2359';
  assert.throws(
    () => queue.enqueue(['bare-hk'], 'submit', '01'),
    /港澳号牌必须选择对应平台车型（04）/,
  );
  const [bareJob] = queue.enqueue(['bare-hk'], 'submit', '04');
  assert.equal(bareJob.carType, '04');
  assert.equal(
    reportBody(
      { ...draft, fields: { ...draft.fields, plate } },
      bareJob,
      new SubmissionClient(session, success),
      [],
      [],
      'video-url',
    ).car_num,
    'AB2359',
  );
});
void test('other category submits the concrete violation in the platform description field', () => {
  const other = {
    ...draft,
    fields: {
      ...draft.fields,
      violationCode: '8003C或8003D',
      violationType: '未交替通行',
    },
  };
  const job: SubmissionJob = {
    id: 'other-test',
    caseId: 'other-test',
    exportId: 'export',
    fingerprint: 'fingerprint',
    action: 'submit',
    state: 'queued',
    plate: other.fields.plate,
    eventTime: other.eventTime,
    type: 99,
    carType: '01',
    vehicleConfirmed: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    message: '',
    progress: 0,
  };
  const body = reportBody(
    other,
    job,
    new SubmissionClient(session, success),
    [],
    [],
    'video-url',
  );
  assert.equal(body.type, 99);
  assert.equal(body.description, '8003C或8003D 未交替通行');
  assert.equal(body.car_type, '01');
  for (const description of ['', ' \n\t '])
    assert.equal(
      reportBody(
        other,
        { ...job, description },
        new SubmissionClient(session, success),
        [],
        [],
        'video-url',
      ).description,
      body.description,
    );
  assert.equal(
    Object.hasOwn(
      reportBody(
        other,
        { ...job, type: 4, description: '旧的其他说明' },
        new SubmissionClient(session, success),
        [],
        [],
        'video-url',
      ),
      'description',
    ),
    false,
  );
});
void test('other descriptions are frozen per case, defaulted when omitted or blank, and persist across database restart', () => {
  const f = fixture();
  let index = f.index;
  let queue: SubmissionQueue | undefined;
  try {
    queue = new SubmissionQueue(
      index,
      localSubmissionAdapter(index, async () => 'export'),
      async () => {
        throw Error('No network allowed');
      },
    );
    const [job] = queue.enqueue(
      [f.photo.id],
      'submit',
      '01',
      { [f.photo.id]: 99 },
      { [f.photo.id]: '  该车在汇入路段未交替通行。\n请结合连续视频核对。  ' },
    );
    assert.equal(
      job.description,
      '该车在汇入路段未交替通行。\n请结合连续视频核对。',
    );
    assert.deepEqual(
      index.getReview(f.photo.id)!.draft.fields,
      f.reviewed.fields,
    );
    queue.stop();
    index.close();
    index = new MediaIndex(join(f.root, 'index.sqlite'));
    const stored = index.listAutomaticSubmissions()[0];
    assert.equal(stored.description, job.description);
    index.saveAutomaticSubmission({ ...stored, state: 'failed' });
    queue = new SubmissionQueue(
      index,
      localSubmissionAdapter(index, async () => 'export'),
      async () => {
        throw Error('No network allowed');
      },
    );
    queue.action(job.id, 'retry');
    assert.equal(queue.list()[0].description, job.description);
  } finally {
    queue?.stop();
    index.close();
    rmSync(f.root, { recursive: true, force: true });
  }

  const { store } = memory();
  const ports = adapter();
  ports.violationType = () => ({ type: 99, source: 'manual' });
  const defaults = new SubmissionQueue(store, ports);
  try {
    const jobs = defaults.enqueue(
      ['custom', 'default', 'blank'],
      'submit',
      '01',
      undefined,
      { custom: '第一宗案件的独立说明', blank: ' \n ' },
    );
    assert.deepEqual(
      jobs.map((job) => job.description),
      [
        '第一宗案件的独立说明',
        `${draft.fields.violationCode} ${draft.fields.violationType}`,
        `${draft.fields.violationCode} ${draft.fields.violationType}`,
      ],
    );
  } finally {
    defaults.stop();
  }
});
void test('custom other description reaches the actual report request unchanged after a failed upload and retry', async () => {
  const { store } = memory();
  const ports = adapter();
  let failUpload = true;
  ports.upload = async (job, client) => {
    if (failUpload) throw new SubmissionError('failed', '模拟上传中断');
    return reportBody(draft, job, client, [], [], 'video-url');
  };
  const descriptions = {
    one: '根据完整过程补充的举报说明。\n请核对车辆行为。',
  };
  const expected = descriptions.one;
  const bodies: Record<string, unknown>[] = [];
  const fake = successFor({ ...remoteRow, type: 99 });
  const queue = new SubmissionQueue(store, ports, async (input, init) => {
    if (requestUrl(input).endsWith('report/submit'))
      bodies.push(JSON.parse(init!.body as string) as Record<string, unknown>);
    return fake(input, init);
  });
  try {
    queue.setSession(session);
    const [job] = queue.enqueue(
      ['one'],
      'submit',
      '01',
      { one: 99 },
      descriptions,
    );
    descriptions.one = '随后对输入草稿的修改';
    await finish(queue);
    assert.equal(queue.list()[0].state, 'failed');
    assert.equal(bodies.length, 0);
    failUpload = false;
    queue.action(job.id, 'retry');
    await finish(queue);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].description, expected);
    assert.equal(bodies[0].type, 99);
    assert.ok(queue.list().every((row) => row.description === expected));
    assert.throws(
      () =>
        queue.enqueue(
          ['one'],
          'submit',
          '01',
          { one: 99 },
          { one: '不同说明' },
        ),
      /重复提交/,
    );
  } finally {
    queue.stop();
  }
});
void test('description validation rejects invalid types, excessive text and non-other overrides before queuing any case', () => {
  const { store } = memory();
  const ports = adapter();
  const queue = new SubmissionQueue(store, ports);
  try {
    for (const invalid of [null, [], 'not-a-map'])
      assert.throws(
        () => queue.enqueue(['one'], 'submit', '01', { one: 99 }, invalid),
        /提交说明格式无效/,
      );
    for (const invalid of [123, null, {}])
      assert.throws(
        () =>
          queue.enqueue(['one'], 'submit', '01', { one: 99 }, { one: invalid }),
        /必须是文字/,
      );
    assert.throws(
      () =>
        queue.enqueue(
          ['one', 'two'],
          'submit',
          '01',
          { one: 99, two: 99 },
          {
            one: '有效说明',
            two: '字'.repeat(MAX_SUBMISSION_DESCRIPTION_LENGTH + 1),
          },
        ),
      /不能超过/,
    );
    assert.throws(
      () =>
        queue.enqueue(['one'], 'submit', '01', undefined, {
          one: '自定义说明',
        }),
      /仅“其他”/,
    );
    assert.equal(queue.list().length, 0);
    const [job] = queue.enqueue(
      ['one'],
      'submit',
      '01',
      { one: 99 },
      { one: '字'.repeat(MAX_SUBMISSION_DESCRIPTION_LENGTH) },
    );
    assert.equal(job.description!.length, MAX_SUBMISSION_DESCRIPTION_LENGTH);
  } finally {
    queue.stop();
  }
});
void test('submission omits description for every non-other category, including explicit category overrides', () => {
  const { store } = memory();
  const reviewed = { ...structuredClone(draft), fields: { ...draft.fields,
    province: '广东省', city: '深圳市', district: '南山区', road: '北环大道', direction: '向西',
    nearbyIntersection: '路口：北环大道与龙珠大道；地标：另一栋大厦（约200米，方位：北）',
    violationCode: '8003C或8003D', violationType: '未交替通行',
  } };
  const ports = { ...adapter(), snapshot: () => ({ draft: reviewed, exportId: 'export' }) };
  const queue = new SubmissionQueue(store, ports, success);
  const before = JSON.stringify(reviewed);
  const preview = queue.preview(['concise'])[0];
  assert.equal(preview.location, '深圳市南山区北环大道西行近龙珠大道路口处');
  assert.equal(store.listAutomaticSubmissions().length, 0, 'preview must not queue any report');
  for (const { value: type } of platformViolationTypes) {
    const id = `type-${type}`;
    const [job] = queue.enqueue([id], 'submit', '01', { [id]: type });
    assert.equal(job.type, type);
    const body = reportBody(reviewed, job, new SubmissionClient(session, success), [], [], 'test-video');
    assert.equal(body.location, preview.location);
    assert.equal(body.display_location, preview.location);
    assert.equal(Object.hasOwn(body, 'description'), type === 99);
    if (type === 99) assert.equal(body.description, '8003C或8003D 未交替通行');
    else assert.equal(JSON.stringify(body).includes('description'), false);
  }
  assert.equal(JSON.stringify(reviewed), before, 'formatting must preserve the original reviewed fields');
  queue.stop();
});
void test('a saved automatic highway reference is identical in the summary, submission preview and report body', () => {
  const reviewed = structuredClone(draft);
  Object.assign(reviewed.fields, {
    road: 'S33南光高速公路', direction: '向南', nearbyIntersection: '',
  });
  reviewed.fields.nearbyIntersection = suggestHighwayReference(reviewed.fields, [
    { type: 'intersection', name: '光明大道与公园大道', distanceMeters: 400 },
    { type: 'poi', name: '光明服务区', distanceMeters: 260, direction: '北' },
  ]);
  const { store } = memory();
  const queue = new SubmissionQueue(store, {
    ...adapter(), snapshot: () => ({ draft: reviewed, exportId: 'export' }),
  }, success);
  try {
    const preview = queue.preview(['highway'])[0];
    const [job] = queue.enqueue(['highway'], 'submit', '01');
    const body = reportBody(reviewed, job, new SubmissionClient(session, success), [], [], 'test-video');
    const summary = caseSummaryRows({
      ...reviewed.fields, eventTime: reviewed.eventTime, upload: { file: 'upload.mp4' },
    }).find(row => row.key === 'location');
    assert.equal(preview.location, 'S33南光高速公路南行距光明服务区约260米路段');
    assert.equal(body.location, preview.location);
    assert.equal(body.display_location, preview.location);
    assert.equal(summary?.value, preview.location);
    assert.equal(Object.hasOwn(body, 'description'), false);
  } finally {
    queue.stop();
  }
});

void test('platform submission omits the plate separator while local receipt matching accepts both forms', () => {
  const plate = '京A·TEST9';
  const reviewed = {
    ...draft,
    fields: { ...draft.fields, plate },
  };
  const job: SubmissionJob = {
    id: 'plate-format',
    caseId: 'plate-format',
    exportId: 'export',
    fingerprint: 'fingerprint',
    action: 'submit',
    state: 'queued',
    plate,
    eventTime: draft.eventTime,
    type: 4,
    carType: '01',
    vehicleConfirmed: true,
    createdAt: draft.eventTime,
    updatedAt: draft.eventTime,
    message: '',
    progress: 0,
  };
  const body = reportBody(
    reviewed,
    job,
    new SubmissionClient(session, success),
    [],
    [],
    'video-url',
  );
  assert.equal(body.car_num, '京ATEST9');
  assert.equal(reviewed.fields.plate, plate);
  assert.equal(
    sameReport(
      { car_num: body.car_num, illegal_time: body.illegal_time, type: 4 },
      job,
    ),
    true,
  );
});
void test('legacy waiting tasks cannot silently reuse the old small-car=05 assumption', () => {
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter(), success);
  const [job] = queue.enqueue(['one'], 'submit', '05');
  store.saveAutomaticSubmission({ ...job, vehicleConfirmed: undefined });
  const restarted = new SubmissionQueue(store, adapter(), success);
  assert.equal(restarted.list()[0].state, 'failed');
  assert.match(restarted.list()[0].message, /车型定义已修正/);
});
void test('a verified accepting status is displayed without guessing rejection', async () => {
  const { store } = memory();
  const row = {
    id: 123,
    car_num: draft.fields.plate,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status: 0,
  };
  const request: typeof fetch = async (url) =>
    Response.json({
      code: '0000',
      data: (url as string).endsWith('pageQueryList')
        ? { rows: [row], total: 1 }
        : row,
    });
  const queue = new SubmissionQueue(store, adapter(), request);
  queue.setSession(session);
  queue.enqueue(['one'], 'sync', undefined);
  await finish(queue);
  assert.equal(queue.list()[0].message, '受理中');
  assert.equal(queue.list()[0].result, undefined);
});

void test('platform state 4 syncs as rejected without submitting again', async () => {
  const { store, applied } = memory();
  const row = {
    id: 124,
    car_num: draft.fields.plate,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status: 4,
    failure_reason: '  关键画面未能清晰辨认号牌\n请提供完整过程  ',
  };
  const request: typeof fetch = async (url) => {
    assert.equal((url as string).endsWith('report/submit'), false);
    return Response.json({
      code: '0000',
      data: (url as string).endsWith('pageQueryList')
        ? { rows: [{ ...row, failure_reason: '列表旧说明' }], total: 1 }
        : row,
    });
  };
  const queue = new SubmissionQueue(store, adapter(), request);
  queue.setSession(session);
  queue.enqueue(['one'], 'sync', undefined);
  await finish(queue);
  assert.equal(queue.list()[0].result, 'rejected');
  assert.equal(queue.list()[0].failureReason, '关键画面未能清晰辨认号牌\n请提供完整过程');
  assert.equal(queue.list()[0].message, '审核未通过：关键画面未能清晰辨认号牌\n请提供完整过程');
  assert.ok(applied.some((job) => job.result === 'rejected'));
});

void test('rejection reasons only accept bounded platform text for a verified rejected status', () => {
  assert.equal(reportFailureReason({status: 4, failure_reason: ' 原因 '}), '原因');
  assert.equal(reportFailureReason({status: 4, failure_reason: '字'.repeat(700)})?.length, 500);
  for (const status of [0, 3, 5, '4', undefined])
    assert.equal(reportFailureReason({status, failure_reason: '旧原因'}), undefined);
  for (const failure_reason of ['', '  ', null, 1, {}, ['原因']])
    assert.equal(reportFailureReason({status: 4, failure_reason}), undefined);
});

void test('rejection reasons survive local history and restart, refresh on resync and stay bound to their export', async () => {
  const f = fixture();
  let row: Record<string, unknown> = {...remoteRow, status: 4, failure_reason: '标线和违法过程不完整'};
  const ports = adapter();
  ports.snapshot = () => ({draft: f.index.getReview(f.photo.id)!.draft, exportId: 'export'});
  const request: typeof fetch = async url => {
    assert.ok(requestUrl(url).endsWith('pageQueryList') || requestUrl(url).endsWith('queryById'), 'sync never uploads or submits');
    return Response.json({code: '0000', data: requestUrl(url).endsWith('pageQueryList') ? {rows: [row], total: 1} : row});
  };
  const queue = new SubmissionQueue(f.index, ports, request);
  try {
    queue.setSession(session);
    queue.enqueue([f.photo.id], 'sync', undefined);
    await finish(queue);
    const detail = f.index.getHistoryCase(f.photo.id)!;
    assert.equal(detail.workflowState, 'rejected');
    assert.equal(detail.platformReview?.note, '审核未通过：标线和违法过程不完整');
    assert.equal(listCaseHistory(f.index).items[0].platformReview?.exportId, 'export');
    assert.equal(f.index.platformHistory(f.photo.id)[0].note, detail.platformReview?.note);
    const reopened = new MediaIndex(f.index.databasePath);
    try {assert.equal(reopened.getHistoryCase(f.photo.id)?.platformReview?.note, detail.platformReview?.note);}
    finally {reopened.close();}
    row = {...row, failure_reason: ''};
    queue.enqueue([f.photo.id], 'sync', undefined);
    await finish(queue);
    assert.equal(queue.list().at(-1)?.failureReason, undefined);
    assert.equal(f.index.getHistoryCase(f.photo.id)?.platformReview?.note, '审核未通过（平台未提供原因）');
    row = {...row, status: 3, failure_reason: '已过期的未通过说明'};
    queue.enqueue([f.photo.id], 'sync', undefined);
    await finish(queue);
    assert.equal(queue.list().at(-1)?.failureReason, undefined);
    assert.equal(f.index.getHistoryCase(f.photo.id)?.platformReview?.result, 'approved');
    assert.equal(f.index.getHistoryCase(f.photo.id)?.platformReview?.note, '审核通过');
    assert.equal(f.index.platformHistory(f.photo.id).length, 3);
    const review = f.index.getReview(f.photo.id)!;
    f.index.saveReview(f.photo.id, review.revision, {...review.draft, fields: {...review.draft.fields, road: '改正后的路'}});
    assert.equal(f.index.getHistoryCase(f.photo.id)?.platformReview, null, 'an old export result cannot describe an edited case');
  } finally {
    queue.stop(); f.index.close(); rmSync(f.root, {recursive: true, force: true});
  }
});

void test('session check performs only a read, distinguishes expiry from network failure, and never resumes queue', async () => {
  const { checkSubmissionSession } =
    await import('../lib/submission/check-session.ts');
  let calls = 0;
  const read: typeof fetch = async (url, options) => {
    calls++;
    assert.ok((url as string).endsWith('/report/pageQueryList'));
    const body = JSON.parse(options?.body as string);
    assert.equal(body.queryToken, undefined);
    assert.equal(body.page_size, 1);
    assert.deepEqual(body.filter_map, { status_eq: '3' });
    return Response.json({ code: '0000', data: { rows: [], total: 0 } });
  };
  const makeClient = (s: SubmissionSession, req: typeof fetch) => new SubmissionClient(s, req);
  assert.equal((await checkSubmissionSession(null, read, makeClient)).status, 'missing');
  assert.equal(calls, 0);
  assert.equal(
    (await checkSubmissionSession({ token: session.token }, read, makeClient)).status,
    'valid',
  );
  assert.equal(calls, 1);
  assert.equal((await checkSubmissionSession(session, read, makeClient)).status, 'valid');
  assert.equal(
    (
      await checkSubmissionSession(session, async () =>
        Response.json({ code: '2100', msg: '' }),
        makeClient,
      )
    ).status,
    'expired',
  );
  assert.equal(
    (
      await checkSubmissionSession(session, async () => {
        throw Error('secret');
      }, makeClient)
    ).status,
    'unknown',
  );
  assert.equal(
    (
      await checkSubmissionSession(session, async () =>
        Response.json({ code: '0000', data: {} }),
        makeClient,
      )
    ).status,
    'unknown',
  );
  const { store } = memory();
  const queue = new SubmissionQueue(store, adapter(), read);
  queue.enqueue(['one'], 'submit', '01');
  assert.equal((await queue.checkSession(session)).status, 'valid');
  assert.equal(queue.auth().ready, false);
  assert.equal(queue.list()[0].state, 'auth_required');
  queue.setSession(session);
  queue.clearSession();
  assert.equal((await queue.checkSession()).status, 'missing');
});

void test('local token is read-only until an explicit update and manual token refresh works without queryToken', async () => {
  const { store } = memory();
  let lastToken = '';
  const read: typeof fetch = async (_url, options) => {
    lastToken = String(
      ((options?.headers ?? {}) as Record<string, string>).token,
    );
    assert.equal(JSON.parse(options?.body as string).queryToken, undefined);
    return Response.json({ code: '0000', data: { rows: [] } });
  };
  const queue = new SubmissionQueue(store, adapter(), read);
  const localToken = 'a'.repeat(32);
  assert.deepEqual((await queue.checkLocalToken(localToken)).status, 'valid');
  assert.equal(queue.auth().ready, false);
  await assert.rejects(queue.updateToken(), /完整登录响应/);
  queue.setSession({
    ...session,
    token: 'b'.repeat(32),
    queryToken: undefined,
  });
  await assert.rejects(queue.updateToken(), /token 格式无效/);
  assert.equal((await queue.checkLocalToken(localToken)).profileReady, true);
  assert.equal((await queue.updateToken()).status, 'valid');
  assert.equal(lastToken, localToken);
  assert.equal(queue.auth().queryReady, true);
  assert.equal((await queue.checkSession()).status, 'valid');
  assert.equal(lastToken, localToken);
  assert.equal((await queue.updateToken('c'.repeat(32))).status, 'valid');
  assert.equal(lastToken, 'c'.repeat(32));
});

void test('saved identity survives restart and never replaces a verified current token with stale login JSON', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'submission-profile-'));
  const path = join(directory, 'private', 'profile.json');
  const profileStore = new LocalSubmissionProfileStore(path);
  const { store } = memory();
  let lastToken = '';
  const read: typeof fetch = async (_url, options) => {
    lastToken = String(
      ((options?.headers ?? {}) as Record<string, string>).token,
    );
    return Response.json({ code: '0000', data: { rows: [] } });
  };
  const fresh = 'a'.repeat(32),
    stale = 'b'.repeat(32),
    manual = 'c'.repeat(32);
  try {
    const first = new SubmissionQueue(store, adapter(), read, profileStore);
    await first.checkLocalToken(fresh);
    assert.equal(
      (await first.checkSession({ ...session, token: stale })).status,
      'valid',
    );
    assert.equal(lastToken, fresh);
    first.setSession({ ...session, token: stale });
    await first.checkSession();
    assert.equal(lastToken, fresh);
    assert.equal(first.auth().profileReady, true);
    const saved = readFileSync(path, 'utf8');
    assert.equal(saved.includes(fresh), false);
    assert.equal(saved.includes(stale), false);
    assert.equal(saved.includes('queryToken'), false);
    const { mode } = (await import('node:fs')).statSync(path);
    assert.equal(mode & 0o077, 0);

    const restarted = new SubmissionQueue(
      store,
      adapter(),
      read,
      new LocalSubmissionProfileStore(path),
    );
    assert.equal(restarted.auth().profileReady, true);
    assert.equal(restarted.auth().ready, true);
    await restarted.checkSession();
    assert.equal(lastToken, fresh);
    assert.equal((await restarted.checkLocalToken(fresh)).profileReady, true);
    await restarted.updateToken();
    assert.equal(restarted.auth().ready, true);
    await restarted.updateToken(manual);
    restarted.setSession({ ...session, token: stale });
    await restarted.checkSession();
    assert.equal(lastToken, manual);
    restarted.pauseForTokenRefresh();
    assert.equal(new LocalSubmissionProfileStore(path).loadSession(), null);
    assert.notEqual(new LocalSubmissionProfileStore(path).load(), null);
    restarted.clearSession();
    assert.equal(new LocalSubmissionProfileStore(path).load(), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('an expired pasted response can save identity without enabling submission', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'submission-profile-only-'));
  const path = join(directory, 'private', 'profile.json');
  const { store } = memory();
  try {
    const queue = new SubmissionQueue(
      store,
      adapter(),
      async () => Response.json({ code: '2100' }),
      new LocalSubmissionProfileStore(path),
    );
    assert.equal((await queue.checkSession(session)).status, 'expired');
    queue.saveProfile(session);
    assert.equal(queue.auth().ready, false);
    assert.equal(queue.auth().profileReady, true);
    assert.equal(readFileSync(path, 'utf8').includes(session.token), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('explicit manual check and activation never substitute a cached WeChat token', async () => {
  const { store } = memory();
  let lastToken = '';
  const fresh = 'a'.repeat(32),
    manual = 'b'.repeat(32);
  const request: typeof fetch = async (_url, options) => {
    lastToken = new Headers(options?.headers).get('token')!;
    return Response.json(
      lastToken === manual
        ? { code: '2100' }
        : { code: '0000', data: { rows: [] } },
    );
  };
  const queue = new SubmissionQueue(store, adapter(), request);
  await queue.checkLocalToken(fresh);
  assert.equal(
    (
      await queue.checkSession(
        { ...session, token: manual },
        undefined,
        'manual',
      )
    ).status,
    'expired',
  );
  assert.equal(lastToken, manual);
  assert.equal(queue.auth().ready, false);
  // A source-explicit activation uses its own token even when local discovery
  // had previously verified another account/token.
  queue.setSession({ ...session, token: manual }, undefined, false, 'manual');
  await queue.checkSession();
  assert.equal(lastToken, manual);
});
void test('failed or out-of-order WeChat reads cannot leave an older token available for activation', async () => {
  const { store } = memory();
  const old = 'a'.repeat(32),
    newer = 'b'.repeat(32);
  let resolveOld: ((response: Response) => void) | undefined;
  const request: typeof fetch = async (_url, options) =>
    new Headers(options?.headers).get('token') === old
      ? await new Promise<Response>((resolve) => {
          resolveOld = resolve;
        })
      : Response.json({ code: '2100' });
  const queue = new SubmissionQueue(store, adapter(), request);
  queue.saveProfile(session);
  const first = queue.checkLocalToken(old);
  assert.equal((await queue.checkLocalToken(newer)).status, 'expired');
  resolveOld!(Response.json({ code: '0000', data: { rows: [] } }));
  assert.equal((await first).status, 'unknown');
  assert.equal(
    (await queue.checkSession(undefined, undefined, 'local')).status,
    'missing',
  );
  await assert.rejects(queue.updateToken(), /token 格式无效/);
});

async function archiveQueueFixture(
  status: number,
  fail = false,
  prior: string | null = 'awaiting_review',
) {
  const { store } = memory();
  const ports = adapter();
  let count = 0;
  ports.auditState = () => prior;
  const apply = store.applyAutomaticSubmission.bind(store);
  store.applyAutomaticSubmission = (job) => {
    apply(job);
    if (prior !== null && job.result) prior = job.result;
  };
  ports.archive = async (_job, allowRejected) => {
    count++;
    assert.equal(allowRejected, status === 4);
    if (fail) throw Error('missing material');
    return { deletedBytes: 120000000, retained: [] };
  };
  const row = {
    id: 123,
    car_num: draft.fields.plate,
    illegal_time: '2026-09-20 08:00:10',
    type: 4,
    status,
  };
  const request: typeof fetch = async (url) =>
    Response.json({
      code: '0000',
      data: (typeof url === 'string'
        ? url
        : url instanceof URL
          ? url.href
          : url.url
      ).endsWith('pageQueryList')
        ? { rows: [row], total: 1 }
        : row,
    });
  const queue = new SubmissionQueue(store, ports, request);
  queue.setSession(session);
  queue.enqueue(['one'], 'sync', '05');
  await finish(queue);
  await queue.drainArchives();
  return { queue, store, ports, request, count: () => count };
}
void test('sync approval queues local archive independently, failures do not undo audit result and can retry', async () => {
  const f = await archiveQueueFixture(3, true);
  const job = f.queue.list()[0];
  assert.equal(job.state, 'succeeded');
  assert.equal(job.result, 'approved');
  assert.equal(job.archive?.state, 'failed');
  assert.equal(f.count(), 1);
  f.ports.archive = async () => ({ deletedBytes: 99, retained: [] });
  f.queue.action(job.id, 'archive');
  await f.queue.drainArchives();
  assert.equal(f.queue.list()[0].archive?.state, 'succeeded');
});
void test('rejection awaits explicit archive consent, keep decision and repeat sync never delete silently', async () => {
  const f = await archiveQueueFixture(4);
  let job = f.queue.list()[0];
  assert.equal(job.archive?.state, 'awaiting_confirmation');
  assert.equal(f.count(), 0);
  f.queue.action(job.id, 'keep_materials');
  f.queue.enqueue(['one'], 'sync', '05');
  await finish(f.queue);
  await f.queue.drainArchives();
  assert.equal(f.count(), 0);
  assert.equal(f.queue.list().at(-1)?.archive, undefined);
  f.queue.action(job.id, 'archive');
  await f.queue.drainArchives();
  job = f.queue.list()[0];
  assert.equal(job.archive?.state, 'succeeded');
  assert.equal(f.count(), 1);
});
void test('archive resumes locally without login after restart, with one archived job per export version', async () => {
  const f = await archiveQueueFixture(3);
  const job = f.queue.list()[0];
  assert.equal(f.count(), 1);
  f.queue.enqueue(['one'], 'sync', '05');
  await finish(f.queue);
  await f.queue.drainArchives();
  assert.equal(f.count(), 1);
  f.store.saveAutomaticSubmission({
    ...job,
    archive: {
      state: 'archiving',
      message: 'interrupted',
      trigger: 'audit_transition',
    },
  });
  const resumed = new SubmissionQueue(f.store, f.ports, async () => {
    throw Error('No network for local archiving');
  });
  await resumed.drainArchives();
  assert.equal(resumed.list()[0].archive?.state, 'succeeded');
  assert.equal(f.count(), 2);
});

void test('opening historical completed audits never schedules backfill or rejection prompts', async () => {
  const f = await archiveQueueFixture(3);
  const old = { ...f.queue.list()[0], archive: undefined };
  f.store.saveAutomaticSubmission(old);
  const restarted = new SubmissionQueue(f.store, f.ports, async () => {
    throw Error('No startup network');
  });
  await restarted.drainArchives();
  assert.equal(f.count(), 1);
  assert.equal(restarted.list()[0].archive, undefined);
  f.store.saveAutomaticSubmission({ ...old, result: 'rejected' });
  const rejected = new SubmissionQueue(f.store, f.ports);
  assert.equal(rejected.list()[0].archive, undefined);
});
void test('same audit state sync and outdated versions do not archive', async () => {
  for (const [status, prior] of [
    [3, 'approved'],
    [4, 'rejected'],
    [3, null],
  ] as const) {
    const f = await archiveQueueFixture(status, false, prior);
    assert.equal(f.count(), 0);
    assert.equal(f.queue.list()[0].archive, undefined);
  }
});
void test('legacy unmarked startup archive jobs are not resumed', async () => {
  const f = await archiveQueueFixture(3);
  f.store.saveAutomaticSubmission({
    ...f.queue.list()[0],
    archive: { state: 'queued', message: 'old backfill' },
  });
  const restarted = new SubmissionQueue(f.store, f.ports);
  await restarted.drainArchives();
  assert.equal(f.count(), 1);
  assert.equal(restarted.list()[0].archive?.state, 'skipped');
});

void test('deleting archive suppresses regeneration even after another audit transition on the same export', async () => {
  const f = await archiveQueueFixture(3);
  const job = f.queue.list()[0];
  f.store.saveAutomaticSubmission({
    ...job,
    archive: { ...job.archive!, state: 'deleted', message: 'deleted by user' },
  });
  f.ports.auditState = () =>
    f.queue.list().at(-1)?.applied ? 'approved' : 'awaiting_review';
  f.queue.enqueue(['one'], 'sync', '05');
  await finish(f.queue);
  await f.queue.drainArchives();
  assert.equal(f.count(), 1);
  assert.equal(f.queue.list().at(-1)?.archive, undefined);
});
void test('local archive progress and deletion never invalidate case history, platform result changes do', async () => {
  const { submissionHistoryRevision } =
    await import('../lib/submission/history-revision.ts');
  const f = await archiveQueueFixture(3);
  const job = f.queue.list()[0];
  assert.equal(
    submissionHistoryRevision([job]),
    submissionHistoryRevision([
      {
        ...job,
        updatedAt: 'different',
        archive: { state: 'deleted', message: 'removed' },
      },
    ]),
  );
  assert.notEqual(
    submissionHistoryRevision([job]),
    submissionHistoryRevision([
      { ...job, result: 'rejected', remoteStatus: 4 },
    ]),
  );
  assert.notEqual(submissionHistoryRevision([job]), submissionHistoryRevision([{...job, failureReason: '新增审核说明'}]));
});
void test('cancelled legacy backfill does not suppress a later genuine approval transition', async () => {
  const f = await archiveQueueFixture(3);
  f.store.saveAutomaticSubmission({
    ...f.queue.list()[0],
    archive: { state: 'queued', message: 'legacy' },
  });
  const restarted = new SubmissionQueue(f.store, f.ports, f.request);
  await restarted.drainArchives();
  assert.equal(f.count(), 1);
  let state = 'rejected';
  f.ports.auditState = () => state;
  const apply = f.store.applyAutomaticSubmission.bind(f.store);
  f.store.applyAutomaticSubmission = (job) => {
    apply(job);
    if (job.result) state = job.result;
  };
  restarted.setSession(session);
  restarted.enqueue(['one'], 'sync', '05');
  await finish(restarted);
  await restarted.drainArchives();
  assert.equal(f.count(), 2);
  assert.equal(restarted.list().at(-1)?.archive?.state, 'succeeded');
});

void test('legacy 500-row and duplicate failures recover once, share full pagination, and never resubmit or auto-archive', async () => {
  const { store, rows, applied } = memory();
  const setup = new SubmissionQueue(store, adapter());
  const [base] = setup.enqueue(['legacy-one'], 'sync', undefined);
  setup.stop(); rows.clear();
  const legacyMessages = ['举报列表超过 500 条，请在任务中填写平台详情编号后同步。', '找到多个相同车牌和时间的举报，请手动填写平台详情编号。'];
  for (const [i, message] of legacyMessages.entries()) {
    const job: SubmissionJob = { ...base, id: `legacy-${i}`, caseId: `legacy-${i}`, state: 'failed',
      plate: i ? '粤BTEST2' : remoteRow.car_num, message, receipt: `${i ? '粤BTEST2' : remoteRow.car_num} · ${base.eventTime}` };
    store.saveAutomaticSubmission(job);
  }
  for (const [id, patch] of Object.entries({
    'cancelled-legacy': { state: 'cancelled' as const },
    'failed-submit': { action: 'submit' as const },
    'already-recovered': { lookupRecoveryVersion: 1 as const },
    'ordinary-failure': { message: '平台连接失败，请稍后重试。' },
    'bound-legacy': { remoteId: '987' },
  })) store.saveAutomaticSubmission({ ...base, id, caseId: id, state: 'failed', message: legacyMessages[0], ...patch });
  let pages = 0, details = 0, archives = 0;
  const ports = adapter();
  ports.prepare = async () => { throw Error('Recovery cannot prepare another submission'); };
  ports.upload = async () => { throw Error('Recovery cannot upload'); };
  ports.archive = async () => { archives++; return { deletedBytes: 0, retained: [] }; };
  ports.auditState = job => applied.some(value => value.id === job.id) ? 'approved' : 'awaiting_review';
  const record = (id: number) => ({ ...remoteRow, id, status: 3, car_num: id === 531 ? remoteRow.car_num : id >= 620 ? '粤BTEST2' : '粤BOTHER', report_num: `QA-${id}`, report_time: `2026-09-20 09:${id % 60}:00` });
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(options!.body as string);
    if (requestUrl(url).endsWith('pageQueryList')) {
      pages++;
      const start = (body.current_page - 1) * 10;
      return Response.json({ code: '0000', data: { rows: Array.from({ length: Math.min(10, 621-start) }, (_, i) => record(start+i+1)), total: 621 } });
    }
    assert.ok(requestUrl(url).endsWith('queryById'), 'recovery is read only');
    details++;
    return Response.json({ code: '0000', data: record(Number(body.id)) });
  };
  const queue = new SubmissionQueue(store, ports, request);
  assert.deepEqual(queue.list().filter(j => j.state === 'auth_required').map(j => j.id), ['legacy-0', 'legacy-1']);
  assert.equal(pages, 0, 'startup alone must not read the platform without a session');
  queue.setSession(session); await finish(queue);
  assert.equal(queue.list().find(j => j.id === 'legacy-0')?.remoteId, '531');
  const ambiguous = queue.list().find(j => j.id === 'legacy-1')!;
  assert.equal(ambiguous.reportCandidates?.length, 2);
  assert.match(ambiguous.message, /选择回执/);
  assert.equal(pages, 63, 'both tasks share one complete 621-row list');
  assert.equal(details, 1);
  assert.equal(archives, 0, 'recovering historical lookups cannot schedule historical cleanup');
  assert.equal(queue.list().find(j => j.id === 'cancelled-legacy')?.state, 'cancelled');
  assert.equal(queue.list().find(j => j.id === 'failed-submit')?.state, 'failed');
  queue.stop();
  const restarted = new SubmissionQueue(store, ports, request);
  assert.equal(restarted.list().find(j => j.id === 'legacy-1')?.state, 'failed', 'a remaining real ambiguity does not auto-retry on every restart');
  restarted.setSession(session); await finish(restarted);
  assert.equal(pages, 63);
  restarted.stop();
});

void test('omitted list proof fields are read from verified details before resolving duplicates', async () => {
  const { store } = memory(); const setup = new SubmissionQueue(store, adapter());
  const [base] = setup.enqueue(['missing-list-fields'], 'sync', undefined); setup.stop();
  for (const proof of ['receipt', 'evidence'] as const) {
    const full = duplicateReports(), requested: string[] = [];
    const client = new SubmissionClient(session, async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows: full.map(({ img_list: _images, video_url_list: _videos, report_num: _receipt, ...summary }) => summary), total: 2 } });
      assert.ok(requestUrl(url).endsWith('queryById'));
      const id = JSON.parse(options!.body as string).id; requested.push(id);
      return Response.json({ code: '0000', data: full.find(row => String(row.id) === id) });
    });
    const found = await findRemoteReport(client, { ...base, ...(proof === 'receipt' ? { receipt: 'QA-NEWER' } : { reportEvidence: reportEvidenceIdentity(uploadedMedia) }) });
    assert.equal(found.id, 2);
    assert.deepEqual(requested, ['1', '2'], 'each fresh detail is read once, without another full scan');
  }
});

void test('detail hydration keeps equal evidence ambiguous and checks the requested identity', async () => {
  const { store } = memory(); const setup = new SubmissionQueue(store, adapter());
  const [base] = setup.enqueue(['missing-proof-ties'], 'sync', undefined); setup.stop();
  for (const mode of ['tie', 'changed-id', 'foreign-case'] as const) {
    const rows = duplicateReports();
    rows[0].img_list = rows[1].img_list; rows[0].video_url_list = rows[1].video_url_list;
    const client = new SubmissionClient(session, async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows: rows.map(({ img_list: _images, video_url_list: _videos, ...summary }) => summary), total: 2 } });
      const id = JSON.parse(options!.body as string).id;
      const detail = rows.find(row => String(row.id) === id)!;
      return Response.json({ code: '0000', data: { ...detail, ...(mode === 'changed-id' ? { id: 999 } : mode === 'foreign-case' ? { car_num: '粤BOTHER' } : {}) } });
    });
    await assert.rejects(findRemoteReport(client, { ...base, reportEvidence: reportEvidenceIdentity(uploadedMedia) }), mode === 'tie' ? AmbiguousReportError : /详情与案件不一致/);
  }
});

void test('a missing rival proof is not treated as a mismatch, and conflicting proofs never elect a report', async () => {
  const { store } = memory(); const setup = new SubmissionQueue(store, adapter());
  const [base] = setup.enqueue(['partial-list-proof'], 'sync', undefined); setup.stop();
  for (const mode of ['missing', 'tie-after-hydration', 'conflicting'] as const) {
    const rows = duplicateReports();
    if (mode !== 'conflicting') { rows[0].img_list = rows[1].img_list; rows[0].video_url_list = rows[1].video_url_list; }
    let details = 0;
    const client = new SubmissionClient(session, async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows: mode === 'conflicting' ? rows : [rows[0], { ...rows[1], img_list: undefined, video_url_list: undefined }], total: 2 } });
      details++;
      const id = JSON.parse(options!.body as string).id;
      const row = rows.find(value => String(value.id) === id)!;
      return Response.json({ code: '0000', data: mode === 'missing' ? { ...row, img_list: undefined, video_url_list: undefined } : row });
    });
    await assert.rejects(findRemoteReport(client, { ...base, reportEvidence: reportEvidenceIdentity(uploadedMedia), ...(mode === 'conflicting' ? { receipt: 'QA-OLDER' } : {}) }), AmbiguousReportError);
    assert.equal(details, mode === 'conflicting' ? 0 : 1);
  }
});

void test('duplicate reports match the actual submit interval, recheck the fresh detail and persist the rule', async () => {
  const { store } = memory(); const setup = new SubmissionQueue(store, adapter());
  const [base] = setup.enqueue(['time-match'], 'sync', undefined); setup.stop();
  const reference = { ...base, submissionWindow: { startedAt: '2026-09-20T00:13:25Z', finishedAt: '2026-09-20T00:13:35Z', source: 'client-request' as const } };
  for (const changed of [false, true]) {
    const rows = duplicateReports(); let method = '';
    const client = new SubmissionClient(session, async (url, options) => {
      if (requestUrl(url).endsWith('pageQueryList')) return Response.json({ code: '0000', data: { rows, total: 2 } });
      assert.equal(JSON.parse(options!.body as string).id, '2');
      return Response.json({ code: '0000', data: { ...rows[1], ...(changed ? { report_time: '2026-09-20 09:00:00' } : {}) } });
    });
    const run = findRemoteReport(client, reference, undefined, undefined, value => { method = value; });
    if (changed) { await assert.rejects(run, /举报时间或位置已变化/); assert.equal(method, ''); }
    else { assert.equal((await run).id, 2); assert.equal(method, 'submission-time'); }
  }
});

void test('final POST interval survives reload and prevents using a later synchronization time as the matching reference', async () => {
  const { store } = memory(); const ports = adapter();
  let submitted = false;
  ports.upload = async () => ({ location: '合成原提交路段' });
  const request: typeof fetch = async (url) => {
    if (requestUrl(url).endsWith('report/submit')) {
      const original = store.listAutomaticSubmissions().find(j => j.action === 'submit')!;
      assert.equal(original.submissionWindow?.source, 'client-request');
      assert.equal(original.submissionWindow?.finishedAt, undefined);
      assert.equal(original.reportLocation, '合成原提交路段'); submitted = true;
      return Response.json({ code: '0000', data: '操作成功' });
    }
    const original = store.listAutomaticSubmissions().find(j => j.action === 'submit')!;
    const at = original.submissionWindow!.startedAt;
    const close = { ...remoteRow, id: 2, status: 4, report_time: at, report_num: 'QA-TIME-BOUND' };
    const older = { ...remoteRow, id: 1, status: 3, report_time: new Date(Date.parse(at)-3600_000).toISOString() };
    return Response.json({ code: '0000', data: requestUrl(url).endsWith('pageQueryList') ? { rows: [older, close], total: 2 } : close });
  };
  const queue = new SubmissionQueue(store, ports, request); queue.setSession(session); queue.enqueue(['time-persist'], 'submit', '01'); await finish(queue);
  assert.equal(submitted, true);
  const original = queue.list().find(j => j.action === 'submit')!;
  assert.ok(original.submissionWindow?.finishedAt);
  assert.equal(original.remoteId, '2');
  const sync = queue.list().find(j => j.action === 'sync')!;
  assert.equal(sync.matchMethod, 'submission-time');
  assert.equal(sync.reportLocation, '合成原提交路段');
  queue.stop();
  const restarted = new SubmissionQueue(store, ports, request); restarted.setSession(session); restarted.enqueue(['time-persist'], 'sync', undefined); await finish(restarted);
  assert.ok(restarted.list().filter(j => j.action === 'sync').every(j => j.remoteId === '2'));
  restarted.stop();
});

void test('an uncertain POST retains its actual time window and is reconciled without another submission', async () => {
  const { store } = memory(); let submits = 0;
  const queue = new SubmissionQueue(store, adapter(), async (url) => {
    if (requestUrl(url).endsWith('report/submit')) { submits++; throw Error('synthetic lost response'); }
    const original = store.listAutomaticSubmissions().find(j => j.action === 'submit')!;
    const at = original.submissionWindow!.startedAt;
    const correct = { ...remoteRow, id: 2, report_time: at };
    const older = { ...remoteRow, id: 1, report_time: new Date(Date.parse(at)-3600_000).toISOString() };
    return Response.json({ code: '0000', data: requestUrl(url).endsWith('pageQueryList') ? { rows: [older, correct], total: 2 } : correct });
  });
  queue.setSession(session); const [job] = queue.enqueue(['uncertain-time'], 'submit', '01'); await finish(queue);
  const uncertain = queue.list().find(j => j.id === job.id)!;
  assert.equal(uncertain.state, 'uncertain'); assert.ok(uncertain.submissionWindow?.finishedAt);
  assert.equal(uncertain.syncAfterSubmit, undefined);
  queue.action(job.id, 'sync'); await finish(queue);
  assert.equal(queue.list().find(j => j.action === 'sync')?.remoteId, '2');
  assert.equal(queue.list().find(j => j.action === 'sync')?.matchMethod, 'submission-time');
  assert.equal(submits, 1); queue.stop();
});

function createSyntheticPlatform1050(options: {
  totalCount?: number;
  pendingCount?: number;
  pendingRows?: Array<Record<string, unknown>>;
  settledRows?: Array<Record<string, unknown>>;
  extraRows?: Array<Record<string, unknown>>;
  submitData?: Record<string, unknown> | string | (() => unknown);
  rejectPendingFilter?: boolean;
  ignorePendingFilter?: boolean;
  pendingAuthExpired?: boolean;
  expectedIdCard?: string;
} = {}) {
  const totalCount = options.totalCount ?? 1050;
  const pendingCount = options.pendingRows?.length ?? options.pendingCount ?? 15;
  const settledCount = options.settledRows?.length ?? Math.max(0, totalCount - pendingCount);
  const defaultsPending = Array.from({ length: pendingCount }, (_, index) => ({
    id: 20_000 + index + 1,
    car_num: `粤BPEND${String(index + 1).padStart(3, '0')}`,
    illegal_time: '2026-09-19 10:00:00',
    type: 4,
    status: 0,
    report_num: `RP-PEND-${index + 1}`,
    report_time: '2026-09-19 10:05:00',
    id_card: session.id_card,
    wechat_unionid: session.wechat_unionid,
  }));
  const defaultsSettled = Array.from({ length: settledCount }, (_, index) => ({
    id: 10_000 + index + 1,
    car_num: `粤BHIST${String(index + 1).padStart(4, '0')}`,
    illegal_time: '2026-09-10 08:00:00',
    type: 4,
    status: index % 2 === 0 ? 3 : 4,
    report_num: `RP-HIST-${index + 1}`,
    report_time: '2026-09-10 08:05:00',
    id_card: session.id_card,
    wechat_unionid: session.wechat_unionid,
  }));
  const pending = options.pendingRows ?? defaultsPending;
  const settled = options.settledRows ?? defaultsSettled;
  const split = Math.min(500, settled.length);
  const allRows = [...settled.slice(0, split), ...pending, ...settled.slice(split)];
  const findById = (id: string) =>
    [...allRows, ...(options.extraRows ?? [])].find((row) => String(row.id) === id);

  const counts = {
    pendingPages: 0,
    allPages: 0,
    details: 0,
    submits: 0,
    pageSizes: new Set<number>(),
    queriedIds: [] as string[],
  };

  const request: typeof fetch = async (url, init) => {
    const target = requestUrl(url);
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
    if (target.endsWith('report/submit')) {
      counts.submits++;
      const data = typeof options.submitData === 'function' ? options.submitData() : (options.submitData ?? '操作成功');
      return Response.json({ code: '0000', data });
    }
    if (target.endsWith('report/pageQueryList')) {
      const page = Number(body.current_page);
      const size = Number(body.page_size);
      const filterMap = (body.filter_map ?? {}) as Record<string, unknown>;
      const statusEq = typeof filterMap.status_eq === 'string' ? filterMap.status_eq : '';
      counts.pageSizes.add(size);
      assert.equal(size, 10);
      assert.equal(filterMap.id_card_eq, options.expectedIdCard ?? session.id_card);
      if (statusEq === '0') {
        counts.pendingPages++;
        if (options.pendingAuthExpired) return Response.json({ code: '2100' });
        if (options.rejectPendingFilter) return Response.json({ code: '9999', msg: 'filter unsupported' });
        if (options.ignorePendingFilter) {
          return Response.json({
            code: '0000',
            data: {
              rows: allRows.slice((page - 1) * size, page * size),
              total: allRows.length,
            },
          });
        }
        const pendingPool = allRows.filter((row) => row.status === 0);
        return Response.json({
          code: '0000',
          data: {
            rows: pendingPool.slice((page - 1) * size, page * size),
            total: pendingPool.length,
          },
        });
      }
      counts.allPages++;
      return Response.json({
        code: '0000',
        data: {
          rows: allRows.slice((page - 1) * size, page * size),
          total: allRows.length,
        },
      });
    }
    if (target.endsWith('report/queryById')) {
      counts.details++;
      const id = String(body.id);
      counts.queriedIds.push(id);
      const row = findById(id);
      if (!row) return Response.json({ code: '9999', msg: 'not found' });
      return Response.json({ code: '0000', data: row });
    }
    throw Error(`Unexpected request: ${target}`);
  };

  return { request, counts, allRows, pending, settled };
}

void test('cross-state ambiguity: status=0 alone with 60s window, same account, or matching location must preserve full-list ambiguity', async () => {
  // Common setup: 1050 rows with two same-account, same-plate, same-event-time, same-type candidates:
  //   r1 in status=0 (pending, page 2 end), r2 in status=3 (settled, page 80), report times close or absent.
  const location = '深圳市南山区合成测试路东行近入口';

  // 1) No reportEvidence and no knownReceipt (only 60s window + same account + same location):
  //    must skip status_eq='0' (0 extra pages), scan full 105 pages, and throw AmbiguousReportError with both candidates.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => ({ location });
    const platform = createSyntheticPlatform1050({
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.pending[14], {
          id: 20_015,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: 'RP-CROSS-PENDING',
          report_time: active.submissionWindow!.startedAt,
          location,
        });
        Object.assign(platform.settled[799], {
          id: 10_800,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 3,
          report_num: 'RP-CROSS-SETTLED',
          report_time: active.submissionWindow!.startedAt,
          location,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['cross-no-evidence'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.remoteId, undefined);
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.deepEqual(syncJob.reportCandidates?.map((c) => c.id).sort(), ['10800', '20015']);
      assert.equal(platform.counts.pendingPages, 0);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 0);
    } finally {
      queue.stop();
    }
  }

  // 2) Job has reportEvidence, but remote response omits media URLs or returns re-signed URLs:
  //    even with 60s window + same account + same location, status_eq='0' must NOT bind blindly;
  //    must fall back to full 105 pages and preserve AmbiguousReportError with both candidates.
  for (const realityMode of ['missing-media', 'changed-signed-url'] as const) {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => ({ ...uploadedMedia, location });
    const platform = createSyntheticPlatform1050({
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.pending[14], {
          id: 20_015,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: 'RP-REALISTIC-PENDING',
          report_time: active.submissionWindow!.startedAt,
          location,
          ...(realityMode === 'changed-signed-url'
            ? {
                img_list: uploadedMedia.img_url_list.map((u, idx) => `${u}&resign=${idx}`),
                video_url_list: [`${uploadedMedia.video_url_list[0]}?resign=1`],
              }
            : {}),
        });
        Object.assign(platform.settled[799], {
          id: 10_800,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 3,
          report_num: 'RP-REALISTIC-SETTLED',
          report_time: active.submissionWindow!.startedAt,
          location,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue([`cross-${realityMode}`], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.remoteId, undefined);
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.deepEqual(syncJob.reportCandidates?.map((c) => c.id).sort(), ['10800', '20015']);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, realityMode === 'missing-media' ? 2 : 1);
    } finally {
      queue.stop();
    }
  }

  // 3) Synthetic fast path: job has reportEvidence AND queryById returns matching media + same account + non-conflicting window/location:
  //    resolves on status_eq='0' (2 pages) + 1 queryById without touching the older settled candidate.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => ({ ...uploadedMedia, location });
    const platform = createSyntheticPlatform1050({
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.pending[14], {
          id: 29_777,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: 'RP-VERIFIED-EVIDENCE',
          report_time: active.submissionWindow!.startedAt,
          location,
          img_list: uploadedMedia.img_url_list,
          video_url_list: uploadedMedia.video_url_list,
        });
        Object.assign(platform.settled[799], {
          id: 10_800,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 3,
          report_num: 'RP-OLD-SETTLED',
          report_time: '2026-09-20 08:05:00',
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['cross-verified-evidence'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, '29777');
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 0);
      assert.equal(platform.counts.details, 1);
    } finally {
      queue.stop();
    }
  }
});

void test('unverified submit response id fields never bypass list matching or bind a similar same-account historical report', async () => {
  // Even if report/submit returns an object with { id: 10800 } pointing to a same-account, same-plate,
  // same-illegal-time, same-type historical report, we never trust that unverified ID.
  for (const submitData of [{ id: 10_800 }, { report_id: '10800' }, { reportId: 10_800 }]) {
    const { store } = memory();
    const platform = createSyntheticPlatform1050({
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.settled[799], {
          id: 10_800,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 3,
          report_num: 'RP-SIMILAR-HIST',
          report_time: active.submissionWindow!.startedAt,
        });
        Object.assign(platform.pending[14], {
          id: 20_015,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: 'RP-ACTUAL-PENDING',
          report_time: active.submissionWindow!.startedAt,
        });
        return submitData;
      },
    });
    const queue = new SubmissionQueue(store, adapter(), platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['ignore-submit-id'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.remoteId, undefined);
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.deepEqual(platform.counts.queriedIds, []);
      assert.equal(platform.counts.pendingPages, 0);
      assert.equal(platform.counts.allPages, 105);
    } finally {
      queue.stop();
    }
  }
});

void test('1050-row measurements: capped pending probe (<=30 rows / 3 pages) vs high pending counts and realistic fallback', async () => {
  // 1) Synthetic fast path within cap (P in {15, 30} with verified reportEvidence): 2 or 3 pages, 0 allPages.
  for (const pendingCount of [15, 30]) {
    const expectedPendingPages = Math.ceil(pendingCount / 10);
    {
      const { store } = memory();
      const ports = adapter();
      ports.upload = async () => uploadedMedia;
      const platform = createSyntheticPlatform1050({
        totalCount: 1050,
        pendingCount,
        submitData: () => {
          const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
          Object.assign(platform.pending[pendingCount - 1], {
            id: 29_000 + pendingCount,
            car_num: draft.fields.plate,
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 0,
            report_num: `RP-FAST-${pendingCount}`,
            report_time: active.submissionWindow!.startedAt,
            img_list: uploadedMedia.img_url_list,
            video_url_list: uploadedMedia.video_url_list,
          });
          return '操作成功';
        },
      });
      const messages: string[] = [];
      const wrappedStore: SubmissionStore = {
        ...store,
        saveAutomaticSubmission: (job) => {
          if (job.action === 'sync' && job.state === 'syncing') messages.push(job.message);
          store.saveAutomaticSubmission(job);
        },
      };
      const queue = new SubmissionQueue(wrappedStore, ports, platform.request);
      try {
        queue.setSession(session);
        const [submitJob] = queue.enqueue([`fast-P-${pendingCount}`], 'submit', '01');
        await finish(queue);
        assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, String(29_000 + pendingCount));
        assert.equal(platform.counts.pendingPages, expectedPendingPages);
        assert.equal(platform.counts.allPages, 0);
        assert.equal(platform.counts.details, 1);
        assert.ok(messages.includes(`正在查询受理中记录（${pendingCount}/${pendingCount}）`));

        // Bound resync: 0 list pages, 1 queryById
        queue.action(submitJob.id, 'sync');
        await finish(queue);
        assert.equal(platform.counts.pendingPages, expectedPendingPages);
        assert.equal(platform.counts.allPages, 0);
        assert.equal(platform.counts.details, 2);
      } finally {
        queue.stop();
      }
    }

    // Realistic common fallback within cap (detail omits media URLs): extra pages capped at <= 3, then 105 all pages.
    {
      const { store } = memory();
      const ports = adapter();
      ports.upload = async () => uploadedMedia;
      const platform = createSyntheticPlatform1050({
        totalCount: 1050,
        pendingCount,
        submitData: () => {
          const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
          Object.assign(platform.pending[pendingCount - 1], {
            id: 28_000 + pendingCount,
            car_num: draft.fields.plate,
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 0,
            report_num: `RP-REAL-${pendingCount}`,
            report_time: active.submissionWindow!.startedAt,
          });
          return '操作成功';
        },
      });
      const queue = new SubmissionQueue(store, ports, platform.request);
      try {
        queue.setSession(session);
        const [submitJob] = queue.enqueue([`real-P-${pendingCount}`], 'submit', '01');
        await finish(queue);
        assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, String(28_000 + pendingCount));
        assert.equal(platform.counts.pendingPages, expectedPendingPages);
        assert.equal(platform.counts.allPages, 105);
        assert.equal(platform.counts.details, 1);
      } finally {
        queue.stop();
      }
    }
  }

  // 2) High pending counts P in {50, 150, 300}: abort on page 1 as soon as total > 30 (extra overhead bounded to +1 page).
  for (const pendingCount of [50, 150, 300]) {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount,
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.pending[pendingCount - 1], {
          id: 27_000 + pendingCount,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: `RP-OVERCAP-${pendingCount}`,
          report_time: active.submissionWindow!.startedAt,
          img_list: uploadedMedia.img_url_list,
          video_url_list: uploadedMedia.video_url_list,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue([`overcap-P-${pendingCount}`], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, String(27_000 + pendingCount));
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 1);
    } finally {
      queue.stop();
    }
  }

  // P = 0 pending records with realistic fallback (or missing visibility): 1 pending page + 105 all pages = 106 pages
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount: 0,
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.settled[799], {
          id: 10_800,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 3,
          report_num: 'RP-P0-SETTLED',
          report_time: active.submissionWindow!.startedAt,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['real-P-0'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, '10800');
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, 105);
    } finally {
      queue.stop();
    }
  }

  // Historical unbound sync & post-submit without reportEvidence: 0 extra pending pages, 105 all pages.
  {
    const { store } = memory();
    const platform = createSyntheticPlatform1050();
    Object.assign(platform.settled[799], {
      id: 18_888,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 3,
      report_num: 'RP-HIST-1050',
    });
    const queue = new SubmissionQueue(store, adapter(), platform.request);
    try {
      queue.setSession(session);
      const [histSync] = queue.enqueue(['hist-1050'], 'sync', undefined);
      assert.equal(canUsePendingLookup(histSync), false);
      await finish(queue);
      assert.equal(queue.list()[0].remoteId, '18888');
      assert.equal(platform.counts.pendingPages, 0);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 1);
    } finally {
      queue.stop();
    }
  }
});

void test('ignored status_eq filter aborts on page 1 and disables pending probe for the rest of the session batch', async () => {
  for (const scenario of ['1050-rows', '20-rows'] as const) {
    const totalCount = scenario === '1050-rows' ? 1050 : 20;
    const expectedAllPages = Math.ceil(totalCount / 10);
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: caseId === 'case1' ? '粤BIGN01' : '粤BIGN02' },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      totalCount,
      pendingCount: 5,
      ignorePendingFilter: true,
      submitData: () => {
        const current = store
          .listAutomaticSubmissions()
          .find((j) => j.action === 'submit' && j.state === 'submitting')!;
        const idx = current.caseId === 'case1' ? 3 : 4;
        Object.assign(platform.pending[idx], {
          id: 26_000 + idx,
          car_num: current.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: `RP-IGN-${current.caseId}`,
          report_time: current.submissionWindow!.startedAt,
          img_list: uploadedMedia.img_url_list,
          video_url_list: uploadedMedia.video_url_list,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      queue.enqueue(['case1', 'case2'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.caseId === 'case1' && j.action === 'submit')?.remoteId, '26003');
      assert.equal(queue.list().find((j) => j.caseId === 'case2' && j.action === 'submit')?.remoteId, '26004');
      // Only 1 page on case1 detects non-0 status rows and trips the batch fuse; case2 incurs 0 pending pages.
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, expectedAllPages * 2);
    } finally {
      queue.stop();
    }
  }
});

void test('batch fuse prevents repeated pending probes across consecutive submits when detail omits evidence or pending exceeds cap', async () => {
  // 1) Consecutive submits where queryById omits media URLs (P = 15):
  //    case1 probes 2 pages -> marks evidenceProofUnavailable -> case2 & case3 incur 0 pending pages despite reportList.clear().
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: `粤BNOM${caseId}` },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount: 15,
      submitData: () => {
        const current = store
          .listAutomaticSubmissions()
          .find((j) => j.action === 'submit' && j.state === 'submitting')!;
        const idx = current.caseId === '1' ? 12 : current.caseId === '2' ? 13 : 14;
        Object.assign(platform.pending[idx], {
          id: 25_000 + idx,
          car_num: current.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: `RP-NOM-${current.caseId}`,
          report_time: current.submissionWindow!.startedAt,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      queue.enqueue(['1', '2', '3'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.caseId === '1' && j.action === 'submit')?.remoteId, '25012');
      assert.equal(queue.list().find((j) => j.caseId === '2' && j.action === 'submit')?.remoteId, '25013');
      assert.equal(queue.list().find((j) => j.caseId === '3' && j.action === 'submit')?.remoteId, '25014');
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105 * 3);
    } finally {
      queue.stop();
    }
  }

  // 2) Consecutive submits with P = 150 (> 30 cap):
  //    case1 sees total = 150 on page 1 -> trips pendingDisabled -> case2 & case3 incur 0 pending pages (total 1, not 3).
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: `粤BCAP${caseId}` },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount: 150,
      submitData: () => {
        const current = store
          .listAutomaticSubmissions()
          .find((j) => j.action === 'submit' && j.state === 'submitting')!;
        const idx = current.caseId === '1' ? 147 : current.caseId === '2' ? 148 : 149;
        Object.assign(platform.pending[idx], {
          id: 24_000 + idx,
          car_num: current.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: `RP-CAP-${current.caseId}`,
          report_time: current.submissionWindow!.startedAt,
          img_list: uploadedMedia.img_url_list,
          video_url_list: uploadedMedia.video_url_list,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      queue.enqueue(['1', '2', '3'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.caseId === '1' && j.action === 'submit')?.remoteId, '24147');
      assert.equal(queue.list().find((j) => j.caseId === '2' && j.action === 'submit')?.remoteId, '24148');
      assert.equal(queue.list().find((j) => j.caseId === '3' && j.action === 'submit')?.remoteId, '24149');
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, 105 * 3);
    } finally {
      queue.stop();
    }
  }
});

void test('1050-row safety invariants: unordered pending duplicates, precheck conflicts, rejected filter, auth expiry, and delayed visibility', async () => {
  // 1) Two pending candidates (page 1 first & page 2 last) -> scan all 2 pending + 105 all pages and fail closed.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050();
    Object.assign(platform.pending[0], {
      id: 20_001,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_num: 'RP-DUP-1',
      report_time: '2026-09-20 09:00:00',
    });
    Object.assign(platform.pending[14], {
      id: 20_015,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_num: 'RP-DUP-2',
      report_time: '2026-09-20 09:00:01',
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['dup-pending'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.remoteId, undefined);
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 2);
    } finally {
      queue.stop();
    }
  }

  // 2) Single pending match with evidence/time/location conflict + settled duplicate -> must fall back and fail closed.
  for (const mode of ['evidence-conflict', 'stale-time', 'location-conflict'] as const) {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => ({ ...uploadedMedia, location: '深圳市南山区合成提交路段' });
    const platform = createSyntheticPlatform1050();
    Object.assign(platform.pending[14], {
      id: 20_015,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 0,
      report_num: 'RP-CONFLICT-PENDING',
      report_time:
        mode === 'stale-time'
          ? new Date(Date.now() - 120_000).toISOString()
          : new Date().toISOString(),
      location: mode === 'location-conflict' ? '深圳市宝安区另一路段' : '深圳市南山区合成提交路段',
      img_list:
        mode === 'evidence-conflict'
          ? ['https://media.example.test/other.jpg']
          : uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
    });
    Object.assign(platform.settled[800], {
      id: 10_801,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 3,
      report_num: 'RP-OTHER-SETTLED',
      report_time: '2026-09-20 08:05:00',
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue([`conflict-${mode}`], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.remoteId, undefined);
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 1);
    } finally {
      queue.stop();
    }
  }

  // 3) Server rejects status_eq='0' -> transparent fallback to full list.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({
      rejectPendingFilter: true,
      submitData: () => {
        const active = store.listAutomaticSubmissions().find((j) => j.action === 'submit')!;
        Object.assign(platform.pending[14], {
          id: 20_015,
          car_num: draft.fields.plate,
          illegal_time: '2026-09-20 08:00:10',
          type: 4,
          status: 0,
          report_num: 'RP-FILTER-FALLBACK',
          report_time: active.submissionWindow!.startedAt,
          img_list: uploadedMedia.img_url_list,
          video_url_list: uploadedMedia.video_url_list,
        });
        return '操作成功';
      },
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['filter-fallback'], 'submit', '01');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, '20015');
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, 105);
    } finally {
      queue.stop();
    }
  }

  // 4) Auth expiry (2100) on status_eq='0' stops immediately in auth_required without scanning full list.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({ pendingAuthExpired: true });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['auth-pending'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'auth_required');
      assert.equal(platform.counts.pendingPages, 1);
      assert.equal(platform.counts.allPages, 0);
    } finally {
      queue.stop();
    }
  }

  // 5) Missing record (delayed visibility) fails sync only; retry finds it on pending pages without resubmitting.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050();
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['delayed-1050'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.match(syncJob.message, /尚未找到对应举报/);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.submits, 1);

      const submitted = queue.list().find((j) => j.id === submitJob.id)!;
      Object.assign(platform.pending[14], {
        id: 20_015,
        car_num: draft.fields.plate,
        illegal_time: '2026-09-20 08:00:10',
        type: 4,
        status: 0,
        report_num: 'RP-DELAYED-1050',
        report_time: submitted.submissionWindow!.startedAt,
        img_list: uploadedMedia.img_url_list,
        video_url_list: uploadedMedia.video_url_list,
      });
      queue.action(syncJob.id, 'retry');
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === submitJob.id)?.remoteId, '20015');
      assert.equal(platform.counts.pendingPages, 4);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.submits, 1);
    } finally {
      queue.stop();
    }
  }
});

void test('1050-row batch reuse, cache invalidation on new submit, and account isolation', async () => {
  const evidence = reportEvidenceIdentity(uploadedMedia);

  // 1) Three newly submitted unbound sync jobs share one 2-page status_eq='0' pass, with 3 distinct queryById calls.
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: `粤BNEW${caseId}` },
      },
      exportId: `export-${caseId}`,
    });
    const platform = createSyntheticPlatform1050();
    const startedAt = new Date().toISOString();
    const finishedAt = new Date().toISOString();
    for (const [idx, caseId] of ['A', 'B', 'C'].entries()) {
      const submitId = `submit-${caseId}`;
      const syncId = `sync-${caseId}`;
      const plate = `粤BNEW${caseId}`;
      Object.assign(platform.pending[idx === 0 ? 0 : idx === 1 ? 7 : 14], {
        id: 21_000 + idx,
        car_num: plate,
        illegal_time: '2026-09-20 08:00:10',
        type: 4,
        status: 0,
        report_num: `RP-BATCH-${caseId}`,
        report_time: startedAt,
        img_list: uploadedMedia.img_url_list,
        video_url_list: uploadedMedia.video_url_list,
      });
      const baseJob: SubmissionJob = {
        id: submitId,
        caseId,
        exportId: `export-${caseId}`,
        fingerprint: `fp-${caseId}`,
        action: 'submit',
        state: 'succeeded',
        plate,
        eventTime: draft.eventTime,
        type: 4,
        carType: '01',
        vehicleConfirmed: true,
        createdAt: startedAt,
        updatedAt: startedAt,
        submittedAt: finishedAt,
        submissionWindow: { startedAt, finishedAt, source: 'client-request' },
        reportEvidence: evidence,
        owner: sessionOwner(session),
        message: '已提交',
        progress: 100,
      };
      store.saveAutomaticSubmission(baseJob);
      store.saveAutomaticSubmission({
        ...baseJob,
        id: syncId,
        action: 'sync',
        state: 'auth_required',
        reconciles: submitId,
        message: '等待登录',
        progress: 0,
      });
    }
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      await finish(queue);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 0);
      assert.equal(platform.counts.details, 3);
      for (const [idx, caseId] of ['A', 'B', 'C'].entries()) {
        assert.equal(
          queue.list().find((j) => j.id === `sync-${caseId}`)?.remoteId,
          String(21_000 + idx),
        );
      }
    } finally {
      queue.stop();
    }
  }

  // 2) Within one queue drain: a cached full list ('') is reused (0 pending pages), and a later submit clears the cache.
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: {
          ...draft.fields,
          plate: caseId === 'hist' ? '粤BHIST0' : caseId === 'fresh1' ? '粤BNEW1' : '粤BNEW2',
        },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050();
    Object.assign(platform.settled[100], {
      id: 10_101,
      car_num: '粤BHIST0',
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 3,
      report_num: 'RP-HIST-0',
    });
    const now = new Date().toISOString();
    Object.assign(platform.pending[14], {
      id: 20_015,
      car_num: '粤BNEW1',
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 0,
      report_num: 'RP-NEW-1',
      report_time: now,
      img_list: uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
    });
    const queue = new SubmissionQueue(store, ports, async (url, init) => {
      if (requestUrl(url).endsWith('report/submit')) {
        const active = store.listAutomaticSubmissions().find((j) => j.caseId === 'fresh2' && j.action === 'submit');
        if (active) {
          Object.assign(platform.pending[13], {
            id: 20_014,
            car_num: '粤BNEW2',
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 0,
            report_num: 'RP-NEW-2',
            report_time: active.submissionWindow!.startedAt,
            img_list: uploadedMedia.img_url_list,
            video_url_list: uploadedMedia.video_url_list,
          });
        }
      }
      return platform.request(url, init);
    });
    try {
      queue.enqueue(['hist'], 'sync', undefined);
      const [newSubmit] = queue.enqueue(['fresh1'], 'submit', '01');
      store.saveAutomaticSubmission({
        ...newSubmit,
        state: 'succeeded',
        submittedAt: now,
        submissionWindow: { startedAt: now, finishedAt: now, source: 'client-request' },
        reportEvidence: evidence,
        syncAfterSubmit: true,
      });
      queue.action(newSubmit.id, 'sync');
      queue.setSession(session);
      await finish(queue);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.pendingPages, 0);
      assert.equal(platform.counts.details, 2);

      // Next, run a new submit followed by another post-submit sync on the same queue instance.
      const [warmSubmit] = queue.enqueue(['fresh1b'], 'submit', '01');
      store.saveAutomaticSubmission({
        ...warmSubmit,
        plate: '粤BNEW1',
        state: 'succeeded',
        submittedAt: now,
        submissionWindow: { startedAt: now, finishedAt: now, source: 'client-request' },
        reportEvidence: evidence,
      });
      queue.action(warmSubmit.id, 'sync');
      queue.enqueue(['fresh2'], 'submit', '01');
      await finish(queue);
      assert.equal(
        queue.list().find((j) => j.caseId === 'fresh2' && j.action === 'submit')?.remoteId,
        '20014',
      );
      assert.equal(platform.counts.pendingPages, 4);
      assert.equal(platform.counts.allPages, 105);
    } finally {
      queue.stop();
    }
  }

  // 3) Foreign account id_card / wechat_unionid on pending match cannot bind on fast path.
  {
    const { store } = memory();
    const platform = createSyntheticPlatform1050();
    const now = new Date().toISOString();
    Object.assign(platform.pending[14], {
      id: 20_015,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 0,
      report_num: 'RP-FOREIGN',
      report_time: now,
      img_list: uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
      id_card: 'other-account-id',
    });
    const queue = new SubmissionQueue(store, adapter(), platform.request);
    try {
      const [submitJob] = queue.enqueue(['foreign-pending'], 'submit', '01');
      store.saveAutomaticSubmission({
        ...submitJob,
        state: 'succeeded',
        submittedAt: now,
        submissionWindow: { startedAt: now, finishedAt: now, source: 'client-request' },
        reportEvidence: evidence,
      });
      const syncJob = queue.action(submitJob.id, 'sync');
      queue.setSession(session);
      await finish(queue);
      assert.equal(queue.list().find((j) => j.id === syncJob.id)?.state, 'succeeded');
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
      assert.equal(platform.counts.details, 1);
    } finally {
      queue.stop();
    }
  }

  // 4) Multiple matches in pending (page 1 & page 2 out of 3 pages, P = 25) stops early on page 2 without reading page 3.
  {
    const { store } = memory();
    const ports = adapter();
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({ totalCount: 1050, pendingCount: 25 });
    Object.assign(platform.pending[0], {
      id: 20_001,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_num: 'RP-EARLY-STOP-1',
      report_time: '2026-09-20 09:00:00',
    });
    Object.assign(platform.pending[14], {
      id: 20_015,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_num: 'RP-EARLY-STOP-2',
      report_time: '2026-09-20 09:00:01',
    });
    const queue = new SubmissionQueue(store, ports, platform.request);
    try {
      queue.setSession(session);
      const [submitJob] = queue.enqueue(['dup-early-stop'], 'submit', '01');
      await finish(queue);
      const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
      assert.equal(syncJob.state, 'failed');
      assert.equal(syncJob.reportCandidateCount, 2);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 105);
    } finally {
      queue.stop();
    }
  }

  // 5) Session switch resets pendingDisabled / evidenceProofUnavailable on shared RemoteReportList.
  {
    const { RemoteReportList } = await import('../lib/submission/sync.ts');
    const sharedList = new RemoteReportList();
    const now = new Date().toISOString();
    const jobA: SubmissionJob = {
      id: 'job-a',
      caseId: 'case-a',
      exportId: 'exp-a',
      fingerprint: 'fp-a',
      action: 'sync',
      state: 'syncing',
      plate: draft.fields.plate,
      eventTime: draft.eventTime,
      type: 4,
      createdAt: now,
      updatedAt: now,
      message: '',
      progress: 0,
      submissionWindow: { startedAt: now, finishedAt: now, source: 'client-request' },
      reportEvidence: evidence,
    };
    const sessionB = { ...session, id_card: 'other-account-b' };
    const platformA = createSyntheticPlatform1050({ totalCount: 1050, pendingCount: 150 });
    Object.assign(platformA.pending[149], {
      id: 29_150,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_time: now,
      img_list: uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
    });
    const platformB = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount: 15,
      expectedIdCard: sessionB.id_card,
    });
    Object.assign(platformB.pending[14], {
      id: 39_015,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      report_time: now,
      img_list: uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
      id_card: sessionB.id_card,
    });
    const clientA = new SubmissionClient(session, platformA.request);
    const clientB = new SubmissionClient(sessionB, platformB.request);
    const rowA = await findRemoteReport(clientA, jobA, undefined, sharedList);
    assert.equal(rowA.id, 29_150);
    assert.equal(sharedList.canProbePending(clientA, jobA), false);
    assert.equal(sharedList.canProbePending(clientB, jobA), true);
    const rowB = await findRemoteReport(clientB, jobA, undefined, sharedList);
    assert.equal(rowB.id, 39_015);
    assert.equal(platformB.counts.pendingPages, 2);
    assert.equal(platformB.counts.allPages, 0);
  }
});

void test('1050-row unified batch fallback circuit breaker caps pending probe after first fallback across consecutive submits', async () => {
  const evidence = reportEvidenceIdentity(uploadedMedia);

  // 1) Consecutive newly submitted misses (each submit calls reportList.clear()): only the first fallback probes status_eq='0' (2 pages); later submits reuse pendingDisabled (0 extra pending pages).
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: `粤BMISS_${caseId}` },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({ totalCount: 1050, pendingCount: 15 });
    let enqueuedDelay2 = false;
    let enqueuedDelay3 = false;
    const queue: InstanceType<typeof SubmissionQueue> = new SubmissionQueue(store, ports, async (url, init) => {
      const target = requestUrl(url);
      if (target.endsWith('report/pageQueryList') && init?.body) {
        const body = JSON.parse(init.body as string) as { filter_map?: { status_eq?: string } };
        if (body.filter_map?.status_eq === '') {
          if (!enqueuedDelay2) {
            enqueuedDelay2 = true;
            queue.enqueue(['delay2'], 'submit', '01');
          } else if (!enqueuedDelay3 && queue.list().some((j) => j.caseId === 'delay2' && j.action === 'sync' && j.state === 'syncing')) {
            enqueuedDelay3 = true;
            queue.enqueue(['delay3'], 'submit', '01');
          }
        }
      }
      return platform.request(url, init);
    });
    try {
      queue.setSession(session);
      queue.enqueue(['delay1'], 'submit', '01');
      await finish(queue);
      assert.equal(enqueuedDelay2, true);
      assert.equal(enqueuedDelay3, true);
      assert.equal(platform.counts.submits, 3);
      assert.equal(platform.counts.pendingPages, 2);
      assert.equal(platform.counts.allPages, 315);
      for (const caseId of ['delay1', 'delay2', 'delay3']) {
        const submitJob = queue.list().find((j) => j.caseId === caseId && j.action === 'submit')!;
        const syncJob = queue.list().find((j) => j.reconciles === submitJob.id)!;
        assert.equal(submitJob.state, 'succeeded');
        assert.equal(syncJob.state, 'failed');
        assert.equal(syncJob.remoteId, undefined);
      }
    } finally {
      queue.stop();
    }
  }

  // 2) Mixed batch: fast-path hit preserves probing (2 pages); first fallback with opaque detail evidence triggers 2-page probe + disables subsequent clear()ed submits (0 additional pending pages).
  {
    const { store } = memory();
    const ports = adapter();
    ports.snapshot = (caseId) => ({
      draft: {
        ...structuredClone(draft),
        fields: { ...draft.fields, plate: `粤BMIX_${caseId}` },
      },
      exportId: `export-${caseId}`,
    });
    ports.prepare = async (job) => `export-${job.caseId}`;
    ports.upload = async () => uploadedMedia;
    const platform = createSyntheticPlatform1050({ totalCount: 1050, pendingCount: 15 });
    let pendingAfterFast1 = 0;
    let pendingAfterFallback2 = 0;
    let enqueuedCase2 = false;
    let enqueuedCase3 = false;
    const queue: InstanceType<typeof SubmissionQueue> = new SubmissionQueue(store, ports, async (url, init) => {
      const target = requestUrl(url);
      if (target.endsWith('report/submit')) {
        const jobs = queue.list();
        const current = jobs.find((j) => j.action === 'submit' && j.state === 'submitting');
        if (current?.caseId === 'fast1') {
          Object.assign(platform.pending[14], {
            id: 25_001,
            car_num: '粤BMIX_fast1',
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 0,
            report_num: 'RP-MIX-1',
            report_time: current.submissionWindow!.startedAt,
            img_list: uploadedMedia.img_url_list,
            video_url_list: uploadedMedia.video_url_list,
          });
        } else if (current?.caseId === 'fallback2') {
          // Candidate in pending lacks detail media evidence, so direct binding safely falls back to full scan.
          Object.assign(platform.pending[13], {
            id: 25_002,
            car_num: '粤BMIX_fallback2',
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 0,
            report_num: 'RP-MIX-2',
            report_time: current.submissionWindow!.startedAt,
          });
        } else if (current?.caseId === 'after3') {
          Object.assign(platform.settled[50], {
            id: 25_003,
            car_num: '粤BMIX_after3',
            illegal_time: '2026-09-20 08:00:10',
            type: 4,
            status: 3,
            report_num: 'RP-MIX-3',
            report_time: current.submissionWindow!.startedAt,
            img_list: uploadedMedia.img_url_list,
            video_url_list: uploadedMedia.video_url_list,
          });
        }
      }
      const res = await platform.request(url, init);
      if (target.endsWith('report/queryById')) {
        if (!enqueuedCase2 && queue.list().some((j) => j.caseId === 'fast1' && j.action === 'sync' && j.state === 'syncing')) {
          pendingAfterFast1 = platform.counts.pendingPages;
          enqueuedCase2 = true;
          queue.enqueue(['fallback2'], 'submit', '01');
        }
      } else if (target.endsWith('report/pageQueryList') && init?.body) {
        const body = JSON.parse(init.body as string) as { filter_map?: { status_eq?: string } };
        if (
          body.filter_map?.status_eq === '' &&
          enqueuedCase2 &&
          !enqueuedCase3 &&
          queue.list().some((j) => j.caseId === 'fallback2' && j.action === 'sync' && j.state === 'syncing')
        ) {
          pendingAfterFallback2 = platform.counts.pendingPages;
          enqueuedCase3 = true;
          queue.enqueue(['after3'], 'submit', '01');
        }
      }
      return res;
    });
    try {
      queue.setSession(session);
      queue.enqueue(['fast1'], 'submit', '01');
      await finish(queue);
      assert.equal(enqueuedCase2, true);
      assert.equal(enqueuedCase3, true);
      assert.equal(pendingAfterFast1, 2);
      assert.equal(pendingAfterFallback2, 4);
      // After fallback2 triggered unified pendingDisabled, after3 paid 0 extra status_eq='0' pages even after submit clear().
      assert.equal(platform.counts.pendingPages, 4);
      assert.equal(platform.counts.allPages, 210);
      assert.equal(
        queue.list().find((j) => j.caseId === 'fast1' && j.action === 'sync')?.remoteId,
        '25001',
      );
      assert.equal(
        queue.list().find((j) => j.caseId === 'fallback2' && j.action === 'sync')?.remoteId,
        '25002',
      );
      assert.equal(
        queue.list().find((j) => j.caseId === 'after3' && j.action === 'sync')?.remoteId,
        '25003',
      );
    } finally {
      queue.stop();
    }
  }

  // 3) Zero-match fallback sets pendingDisabled on account A, while switching to account B resets it and allows fast path.
  {
    const { RemoteReportList } = await import('../lib/submission/sync.ts');
    const sharedList = new RemoteReportList();
    const now = new Date().toISOString();
    const jobA: SubmissionJob = {
      id: 'miss-a',
      caseId: 'case-miss-a',
      exportId: 'exp-miss-a',
      fingerprint: 'fp-miss-a',
      action: 'sync',
      state: 'syncing',
      plate: '粤BMISSA0',
      eventTime: draft.eventTime,
      type: 4,
      createdAt: now,
      updatedAt: now,
      message: '',
      progress: 0,
      submissionWindow: { startedAt: now, finishedAt: now, source: 'client-request' },
      reportEvidence: evidence,
    };
    const jobB: SubmissionJob = {
      ...jobA,
      id: 'hit-b',
      caseId: 'case-hit-b',
      exportId: 'exp-hit-b',
      fingerprint: 'fp-hit-b',
      plate: draft.fields.plate,
    };
    const sessionB = { ...session, id_card: 'other-account-b-miss' };
    const platformA = createSyntheticPlatform1050({ totalCount: 1050, pendingCount: 15 });
    const platformB = createSyntheticPlatform1050({
      totalCount: 1050,
      pendingCount: 15,
      expectedIdCard: sessionB.id_card,
    });
    Object.assign(platformB.pending[14], {
      id: 39_115,
      car_num: draft.fields.plate,
      illegal_time: '2026-09-20 08:00:10',
      type: 4,
      status: 0,
      report_num: 'RP-ISOLATE-B',
      report_time: now,
      img_list: uploadedMedia.img_url_list,
      video_url_list: uploadedMedia.video_url_list,
      id_card: sessionB.id_card,
    });
    const clientA = new SubmissionClient(session, platformA.request);
    const clientB = new SubmissionClient(sessionB, platformB.request);
    await assert.rejects(
      findRemoteReport(clientA, jobA, undefined, sharedList),
      (err: unknown) => err instanceof SubmissionError && err.kind === 'failed' && /尚未找到对应举报/.test(err.message),
    );
    assert.equal(platformA.counts.pendingPages, 2);
    assert.equal(platformA.counts.allPages, 105);
    sharedList.clear();
    assert.equal(sharedList.canProbePending(clientA, jobA), false);
    assert.equal(sharedList.canProbePending(clientB, jobB), true);
    const rowB = await findRemoteReport(clientB, jobB, undefined, sharedList);
    assert.equal(rowB.id, 39_115);
    assert.equal(platformB.counts.pendingPages, 2);
    assert.equal(platformB.counts.allPages, 0);
  }
});

void test('confirm_unsubmitted unlocks an uncertain submission after verification finds no record while rejecting active sync or non-uncertain jobs', async () => {
  const { store } = memory();
  let submitAttempt = 0;
  const queue = new SubmissionQueue(store, adapter(), async (url) => {
    const target = requestUrl(url);
    if (target.endsWith('report/submit')) {
      submitAttempt++;
      if (submitAttempt === 1) throw new Error('network reset');
      return Response.json({ code: '0000', data: '操作成功' });
    }
    if (target.endsWith('report/pageQueryList')) {
      return Response.json({
        code: '0000',
        data:
          submitAttempt === 1
            ? { rows: [], total: 0 }
            : { rows: [remoteRow], total: 1 },
      });
    }
    if (target.endsWith('report/queryById')) {
      return Response.json({ code: '0000', data: remoteRow });
    }
    throw Error(`Unexpected url: ${target}`);
  });
  try {
    queue.setSession(session);
    const [submitJob] = queue.enqueue(['uncertain-unlock'], 'submit', '01');
    await finish(queue);

    // 1) Lost POST response locks the case in uncertain state; ordinary retry is still forbidden.
    const stuck = queue.list().find((j) => j.id === submitJob.id)!;
    assert.equal(stuck.state, 'uncertain');
    assert.throws(() => queue.action(submitJob.id, 'retry'), /结果不明请先同步/);
    assert.throws(() => queue.enqueue(['uncertain-unlock'], 'submit', '01'), /待核对/);

    // 2) Reconcile sync finds 0 records and fails without clearing uncertain automatically.
    const syncJob = queue.action(submitJob.id, 'sync');
    assert.throws(() => queue.action(submitJob.id, 'confirm_unsubmitted'), /等待当前核对任务/);
    await finish(queue);
    const failedSync = queue.list().find((j) => j.id === syncJob.id)!;
    assert.equal(failedSync.state, 'failed');
    assert.match(failedSync.message, /尚未找到对应举报/);
    assert.equal(queue.list().find((j) => j.id === submitJob.id)?.state, 'uncertain');

    // 3) Explicit user confirmation transitions uncertain -> failed, unlocking manual retry.
    const unlocked = queue.action(submitJob.id, 'confirm_unsubmitted');
    assert.equal(unlocked.state, 'failed');
    assert.match(unlocked.message, /已确认平台未收到/);
    assert.throws(() => queue.action(submitJob.id, 'confirm_unsubmitted'), /只有结果待核对/);

    // 4) User manually retries submit -> succeeds and syncs receipt cleanly.
    queue.action(submitJob.id, 'retry');
    await finish(queue);
    const finalSubmit = queue.list().find((j) => j.id === submitJob.id)!;
    assert.equal(finalSubmit.state, 'succeeded');
    assert.equal(finalSubmit.remoteId, String(remoteRow.id));
    assert.equal(submitAttempt, 2);
  } finally {
    queue.stop();
  }
});

void test('missing target transport fails only that job without rerouting or blocking healthy queued jobs', async () => {
  const { store } = memory();
  const ports = adapter();
  let uploadCalls = 0;
  let submitCalls = 0;
  let disableTwo = false;
  ports.materialId = (id) => (id === 'two' ? 'disabled.material' : undefined);
  ports.upload = async () => {
    uploadCalls++;
    return { test: 'materials' };
  };
  const queue = new SubmissionQueue(
    store,
    ports,
    async (...args) => {
      if (requestUrl(args[0]).endsWith('report/submit')) submitCalls++;
      return success(...args);
    },
    null,
    undefined,
    undefined,
    (request) => {
      if (disableTwo && request?.materialId === 'disabled.material') return undefined;
      return {
        adapter: {
          materialId: 'test.platform.mock',
          displayName: '测试在线平台',
          channel: 'mock',
          maxBytes: null,
          profileNamespace: 'test.transport.mock',
          client: (s, req) => new SubmissionClient(s, req),
          upload: async (_idx, job, d, c) => reportBody(d, job, c, [], [], 'mock-video'),
        },
        release() {},
      };
    },
  );
  try {
    queue.setSession(session);
    queue.enqueue(['one', 'two'], 'submit', '05');
    disableTwo = true;
    await finish(queue);
    const one = queue.list().find((j) => j.caseId === 'one' && j.action === 'submit')!;
    const two = queue.list().find((j) => j.caseId === 'two' && j.action === 'submit')!;
    assert.equal(two.state, 'failed');
    assert.match(two.message, /目标提交插件/u);
    assert.equal(one.state, 'succeeded');
    assert.equal(submitCalls, 1);
    assert.equal(uploadCalls, 1);
  } finally {
    queue.stop();
  }
});
