import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { contentFingerprint } from '../lib/history/lifecycle-server.ts';
import {
  SubmissionQueue,
  localSubmissionAdapter,
} from '../lib/submission/queue.ts';
import { LocalSubmissionProfileStore } from '../lib/submission/profile-store.ts';
import {
  createTransportCapture,
  type TransportEntry,
} from '../lib/submission/transport-capture.ts';
import { platformPlateNumber } from '../lib/submission/catalog.ts';
import { formatSummaryTime } from '../lib/export/case-summary.ts';
import {
  SubmissionError,
  type SubmissionJob,
  type SubmissionSession,
} from '../lib/submission/types.ts';
import { resolvePostSubmitQueue } from '../lib/review/post-submit-queue.ts';
import {
  createPlaybackIntent,
  shouldTriggerAutoPlay,
} from '../lib/review/playback-intent.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import type { PlatformTransportClient } from '../lib/plugins/contracts.ts';

const PROVIDER_A = 'provider.a.transport';
const PROVIDER_B = 'provider.b.transport';
const MATERIAL_A = 'provider.a.material';
const MATERIAL_B = 'provider.b.material';

const tokenA = 'a'.repeat(32);
const tokenB = 'b'.repeat(32);

const sessionBase: Omit<SubmissionSession, 'token'> = {
  name: '合成测试用户',
  mobile: 'test-mobile',
  id_card: 'test-identity',
  wechat_unionid: 'test-union',
  wechat_openid: '',
  wechat_mini_openid: 'test-mini',
  is_real_name: 0,
};
const sessionA: SubmissionSession = { ...sessionBase, token: tokenA };
const sessionB: SubmissionSession = { ...sessionBase, token: tokenB };

const baseDraft: ReviewDraft = {
  sourceKey: 'source',
  videoId: 'video',
  videoStartTime: '2026-09-20T00:00:00Z',
  videoDurationSeconds: 3600,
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

interface RecordedCall {
  provider: string;
  host: string;
  path: string;
  token: string;
  caseId?: string;
  body?: unknown;
}

interface RemoteRow {
  id: number;
  car_num: string;
  illegal_time: string;
  type: number;
  status: number;
  report_num: string;
  id_card: string;
  img_url_list?: unknown;
  video_url_list?: unknown;
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时 (${timeoutMs}ms): ${label}`);
}

async function finish(queue: SubmissionQueue) {
  await queue.drain();
  for (let n = 0; n < 400; n++) {
    if (
      !queue
        .list()
        .some((j) =>
          ['queued', 'preparing', 'uploading', 'submitting', 'syncing'].includes(
            j.state,
          ),
        )
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(
    `队列未在预期时间内收敛: ${JSON.stringify(
      queue.list().map((j) => ({ id: j.id, caseId: j.caseId, action: j.action, state: j.state })),
    )}`,
  );
}

function createE2eFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'submission-e2e-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const profileStore = new LocalSubmissionProfileStore(
    join(root, 'submission-profile.json'),
  );

  function addCase(
    name: string,
    plate: string,
    eventTime: string,
    options: { exported: boolean },
  ) {
    const caseRoot = join(root, `case-${name}`);
    mkdirSync(caseRoot);
    const scanId = index.beginScan(caseRoot);
    const photoPath = join(caseRoot, `${name}.jpg`);
    const videoPath = join(caseRoot, `${name}.mp4`);
    writeFileSync(photoPath, `photo-${name}`);
    writeFileSync(videoPath, `video-${name}`);
    const photo = index.upsertMediaFile({
      path: photoPath,
      rootPath: caseRoot,
      relativePath: `${name}.jpg`,
      name: `${name}.jpg`,
      extension: 'jpg',
      kind: 'photo',
      mimeType: 'image/jpeg',
      size: 10,
      mtimeMs: 1,
      scanId,
    }).file;
    const video = index.upsertMediaFile({
      path: videoPath,
      rootPath: caseRoot,
      relativePath: `${name}.mp4`,
      name: `${name}.mp4`,
      extension: 'mp4',
      kind: 'video',
      mimeType: 'video/mp4',
      size: 10,
      mtimeMs: 1,
      scanId,
    }).file;
    index.setMediaMetadata(video.id, {
      capturedAt: baseDraft.videoStartTime,
      durationMs: 3_600_000,
    });
    const fingerprint = index.fingerprint(video);
    const reviewDraft: ReviewDraft = {
      ...baseDraft,
      videoId: video.id,
      sourceKey: index.reviewSourceKey(photo.id, video.id, 0),
      eventTime,
      status: options.exported ? 'confirmed' : 'unreviewed',
      fields: { ...baseDraft.fields, plate },
      evidence: (['before', 'during', 'after'] as const).map((role, i) => ({
        role,
        videoId: video.id,
        sourceFingerprint: fingerprint,
        offsetSeconds: 7 + i * 3,
        manualConfirmed: options.exported,
        plateReadable: options.exported,
      })),
    };
    index.saveReview(photo.id, 0, reviewDraft);
    let exportId = '';
    if (options.exported) {
      exportId = `export-${name}`;
      const exportDir = join(root, exportId);
      mkdirSync(exportDir);
      const bytes = Buffer.from(`bytes-${name}`);
      writeFileSync(join(exportDir, 'upload.mp4'), bytes);
      for (const file of ['01_before.jpg', '02_during.jpg', '03_after.jpg']) {
        writeFileSync(join(exportDir, file), Buffer.from([255, 216, 255, 217]));
      }
      index.recordReviewExport(photo.id, 1, {
        caseId: exportId,
        casePath: exportDir,
        evidenceEventTime: eventTime,
        contentFingerprint: contentFingerprint(reviewDraft),
        uploadSha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    return { name, photo, video, fingerprint, draft: reviewDraft, exportId };
  }

  return {
    root,
    index,
    profileStore,
    addCase,
    cleanup() {
      index.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function createDualHost(options: {
  caseGate: { caseId: string; gate: ReturnType<typeof createDeferred> };
  uploadFailCaseIds: Set<string>;
  uncertainCaseIds: Set<string>;
  plateToReceipt: Map<string, string>;
  plateToCaseId: Map<string, string>;
  calls: RecordedCall[];
}) {
  let nextRowId = 1001;
  const rowsByProvider = new Map<string, RemoteRow[]>([
    [PROVIDER_A, []],
    [PROVIDER_B, []],
  ]);
  const state = {
    defaultMaterial: MATERIAL_A as string | undefined,
    enabled: new Set<string>([PROVIDER_A, PROVIDER_B]),
    tasks: new Map<string, string>(),
    activeCaseId: undefined as string | undefined,
  };

  const fakeFetch: typeof fetch = async (input, init) => {
    const rawUrl = requestUrl(input);
    const parsedUrl = new URL(rawUrl);
    const parts = parsedUrl.pathname.replace(/^\/+/u, '').split('/');
    const provider = parts[0] ?? '';
    const path = parts.slice(1).join('/');
    const headers = new Headers(init?.headers);
    const token = headers.get('token') ?? '';
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
    const plate = typeof body.car_num === 'string' ? body.car_num : undefined;
    const caseId =
      path === 'report/submit' && plate
        ? options.plateToCaseId.get(plate)
        : undefined;

    options.calls.push({
      provider,
      host: parsedUrl.host,
      path,
      token,
      caseId,
      body,
    });

    const rows = rowsByProvider.get(provider) ?? [];
    if (path === 'report/submit') {
      if (caseId && options.uncertainCaseIds.has(caseId)) {
        throw new SubmissionError('uncertain', '响应丢失');
      }
      const receipt =
        (plate ? options.plateToReceipt.get(plate) : undefined) ??
        `RECEIPT-${nextRowId}`;
      const row: RemoteRow = {
        id: nextRowId++,
        car_num: typeof body.car_num === 'string' ? body.car_num : '',
        illegal_time: typeof body.illegal_time === 'string' ? body.illegal_time : '',
        type: Number(body.type ?? 4),
        status: 0,
        report_num: receipt,
        id_card: sessionBase.id_card,
        img_url_list: body.img_url_list,
        video_url_list: body.video_url_list,
      };
      rows.push(row);
      rowsByProvider.set(provider, rows);
      return Response.json({ code: '0000', data: '操作成功' });
    }
    if (path === 'report/pageQueryList') {
      return Response.json({
        code: '0000',
        data: { rows, total: rows.length },
      });
    }
    if (path === 'report/queryById') {
      const targetId = Number(body.id);
      const found = rows.find((item) => item.id === targetId);
      return Response.json({
        code: '0000',
        data: found ?? null,
      });
    }
    return Response.json({ code: '0000', data: 'ok' });
  };

  function makeEntry(id: string, materialId: string): TransportEntry {
    return {
      ref: { id, version: '1.0.0', contentHash: id, name: id },
      capability: {
        materialId,
        displayName: id,
        client(s: SubmissionSession, req: typeof fetch = fetch): PlatformTransportClient {
          return {
            session: s,
            async post(path, body) {
              const response = await req(`https://mock.invalid/${id}/${path}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', token: s.token },
                body: body instanceof FormData ? '{}' : JSON.stringify(body),
              });
              const payload = (await response.json()) as {
                code: string | number;
                data: unknown;
              };
              return payload.data;
            },
          };
        },
        async upload(_index, job, reviewDraft) {
          state.activeCaseId = job.caseId;
          if (job.caseId === options.caseGate.caseId) {
            await options.caseGate.gate.promise;
          }
          if (options.uploadFailCaseIds.has(job.caseId)) {
            throw new SubmissionError('failed', '上传失败');
          }
          return {
            car_num: platformPlateNumber(reviewDraft.fields.plate),
            car_type: job.carType ?? '05',
            illegal_time: formatSummaryTime(job.eventTime),
            type: job.type,
            img_ids: [1, 2, 3],
            img_url_list: [`img-${job.caseId}-1`, `img-${job.caseId}-2`, `img-${job.caseId}-3`],
            video_url_list: [`vid-${job.caseId}`],
            location: `${reviewDraft.fields.road}${reviewDraft.fields.direction}行${reviewDraft.fields.nearbyIntersection}路段`,
            display_location: `${reviewDraft.fields.road}${reviewDraft.fields.direction}行${reviewDraft.fields.nearbyIntersection}路段`,
            gpsx: 113.9,
            gpsy: 22.6,
            is_real_name: 0,
          };
        },
      },
    };
  }

  const allEntries = () => [
    makeEntry(PROVIDER_A, MATERIAL_A),
    makeEntry(PROVIDER_B, MATERIAL_B),
  ];

  const capture = createTransportCapture({
    capture: () => ({
      transports: allEntries().filter((entry) => state.enabled.has(entry.ref.id)),
      materials: [],
      release() {},
    }),
    defaultMaterialId: () => state.defaultMaterial,
    taskTransportId: (jobId) => state.tasks.get(jobId),
    exportSnapshot: () => undefined,
    recordJob: (job, _material, transport) => {
      if (!state.tasks.has(job.id)) state.tasks.set(job.id, transport.id);
    },
  });

  return { state, capture, fakeFetch, rowsByProvider };
}

function makeQueue(
  index: MediaIndex,
  profileStore: LocalSubmissionProfileStore,
  host: ReturnType<typeof createDualHost>,
) {
  return new SubmissionQueue(
    index,
    localSubmissionAdapter(index, async () => {
      throw new Error('must reuse export');
    }),
    host.fakeFetch,
    profileStore,
    undefined,
    undefined,
    (req) => host.capture.capture(req),
  );
}

void test('e2e: background upload allows next-case autoplay, A/B ownership, uncertain/failed dedupe, and receipt attribution', async () => {
  const f = createE2eFixture();
  const calls: RecordedCall[] = [];
  const caseAGate = createDeferred();
  let queue: SubmissionQueue | null = null;
  let restartedQueue: SubmissionQueue | null = null;

  try {
    const caseA = f.addCase('a', '粤B10001', '2026-09-20T00:00:10Z', { exported: true });
    const caseB = f.addCase('b', '粤B10002', '2026-09-20T00:05:10Z', { exported: true });
    const caseC = f.addCase('c', '粤B10003', '2026-09-20T00:10:10Z', { exported: false });
    const caseD = f.addCase('d', '粤B10004', '2026-09-20T00:15:10Z', { exported: true });
    const caseE = f.addCase('e', '粤B10005', '2026-09-20T00:20:10Z', { exported: true });

    for (const c of [caseA, caseB, caseD, caseE]) {
      assert.equal(
        f.index.getHistoryCase(c.photo.id)?.workflowState,
        'awaiting_submission',
        `${c.name} should start awaiting_submission`,
      );
    }
    assert.equal(
      f.index.getHistoryCase(caseC.photo.id)?.workflowState,
      'unreviewed',
      'case C should start unreviewed',
    );

    const host = createDualHost({
      caseGate: { caseId: caseA.photo.id, gate: caseAGate },
      uploadFailCaseIds: new Set([caseE.photo.id]),
      uncertainCaseIds: new Set([caseD.photo.id]),
      plateToReceipt: new Map([
        [platformPlateNumber(caseA.draft.fields.plate), 'RECEIPT-A'],
        [platformPlateNumber(caseB.draft.fields.plate), 'RECEIPT-B'],
      ]),
      plateToCaseId: new Map([
        [platformPlateNumber(caseA.draft.fields.plate), caseA.photo.id],
        [platformPlateNumber(caseB.draft.fields.plate), caseB.photo.id],
        [platformPlateNumber(caseD.draft.fields.plate), caseD.photo.id],
        [platformPlateNumber(caseE.draft.fields.plate), caseE.photo.id],
      ]),
      calls,
    });

    queue = makeQueue(f.index, f.profileStore, host);

    // 阶段 1（provider A）：后台上传期间切下一案并自动播
    host.state.defaultMaterial = MATERIAL_A;
    queue.setSession(sessionA);
    const [jobA] = queue.enqueue([caseA.photo.id], 'submit', '05');
    assert.equal(host.state.tasks.get(jobA.id), PROVIDER_A);

    await waitUntil(
      () =>
        queue!.list().find((j) => j.id === jobA.id)?.state === 'uploading',
      2000,
      'case A entering uploading state',
    );

    const liveJobA = queue.list().find((j) => j.id === jobA.id)!;
    const navBase = {
      caseId: caseA.photo.id,
      exportId: caseA.exportId,
      caseState: 'awaiting_submission' as const,
      latestSubmitJob: {
        caseId: liveJobA.caseId,
        exportId: liveJobA.exportId,
        action: liveJobA.action,
        state: liveJobA.state,
      },
      neighborState: 'ready' as const,
      switching: false,
      navigationReady: true,
      isExporting: false,
      detachedAllowed: false,
      queueMode: 'review' as const,
    };

    const navA = resolvePostSubmitQueue(navBase);
    assert.equal(navA.phase, 'in_progress');
    assert.equal(navA.nextButtonDisabled, false);

    // 复刻 vite/local-media-plugin.ts (/api/local/history/queue/next) 的 review 模式过滤条件
    const queueIds = [caseA.photo.id, caseC.photo.id];
    const nextCaseId =
      queueIds.find((id) => {
        const row = f.index.getHistoryCase(id);
        return Boolean(row && !row.ignored && row.workflowState === 'unreviewed');
      }) ?? null;
    assert.equal(nextCaseId, caseC.photo.id, 'A must be skipped and C picked as next');

    // 用 A 的真实在途 job 去解析 C 的状态，确认不串案
    const navC = resolvePostSubmitQueue({
      ...navBase,
      caseId: caseC.photo.id,
      exportId: caseC.exportId,
      caseState: 'unreviewed',
    });
    assert.equal(navC.phase, 'idle');

    // 切到 C 时应允许自动播
    const intentC = createPlaybackIntent(2, caseC.video.id, caseC.fingerprint, true);
    assert.equal(
      shouldTriggerAutoPlay(intentC, 2, caseC.video.id, caseC.fingerprint, 'review', false),
      true,
    );

    // 在 C 上执行一次保存，模拟后台上传期间继续研判下一案
    const reviewC = f.index.getReview(caseC.photo.id)!;
    f.index.saveReview(caseC.photo.id, reviewC.revision, {
      ...reviewC.draft,
      fields: { ...reviewC.draft.fields, road: '研判中测试路' },
    });

    // 上传期间重复提交 A 必须幂等返回原任务，不新建也不重发 POST
    const countBeforeDup = queue.list().length;
    const [dupA] = queue.enqueue([caseA.photo.id], 'submit', '05');
    assert.equal(dupA.id, jobA.id);
    assert.equal(queue.list().length, countBeforeDup);

    // 放行 A 的上传闸门并等待完成（含自动回执同步）
    caseAGate.resolve();
    await finish(queue);

    const finishedJobA = queue.list().find((j) => j.id === jobA.id)!;
    assert.equal(finishedJobA.state, 'succeeded');
    assert.equal(
      f.index.getHistoryCase(caseA.photo.id)?.submission.receipt,
      'RECEIPT-A',
    );
    assert.equal(
      f.index.getHistoryCase(caseA.photo.id)?.workflowState,
      'awaiting_review',
    );
    const recordsA = f.index.listSubmissionRecords(caseA.photo.id);
    assert.equal(recordsA.length, 1);
    assert.equal(recordsA[0].exportId, caseA.exportId);

    // C 未提交且状态保持 unreviewed
    assert.equal(f.index.listSubmissionRecords(caseC.photo.id).length, 0);
    assert.equal(f.index.getHistoryCase(caseC.photo.id)?.workflowState, 'unreviewed');

    const submitCallsAfterA = calls.filter((c) => c.path === 'report/submit');
    assert.equal(submitCallsAfterA.length, 1);
    assert.equal(submitCallsAfterA[0].provider, PROVIDER_A);
    assert.equal(submitCallsAfterA[0].token, tokenA);

    // 阶段 2（切到 provider B）：任务归属与账号隔离
    host.state.defaultMaterial = MATERIAL_B;
    queue.transportChanged();
    assert.equal(queue.auth().ready, false);

    queue.setSession(sessionB);
    const [jobB] = queue.enqueue([caseB.photo.id], 'submit', '05');
    assert.equal(host.state.tasks.get(jobB.id), PROVIDER_B);
    assert.equal(host.state.tasks.get(jobA.id), PROVIDER_A);

    await finish(queue);

    const finishedJobB = queue.list().find((j) => j.id === jobB.id)!;
    assert.equal(finishedJobB.state, 'succeeded');
    const submitCallsB = calls.filter(
      (c) => c.path === 'report/submit' && c.caseId === caseB.photo.id,
    );
    assert.equal(submitCallsB.length, 1);
    assert.equal(submitCallsB[0].provider, PROVIDER_B);
    assert.equal(submitCallsB[0].token, tokenB);

    assert.equal(f.index.getHistoryCase(caseB.photo.id)?.submission.receipt, 'RECEIPT-B');
    assert.equal(f.index.getHistoryCase(caseA.photo.id)?.submission.receipt, 'RECEIPT-A');
    assert.equal(
      calls.some((c) => c.provider === PROVIDER_B && c.token === tokenA),
      false,
    );
    assert.equal(
      calls.some((c) => c.provider === PROVIDER_A && c.token === tokenB),
      false,
    );
    assert.throws(() => queue!.enqueue([caseA.photo.id], 'submit', '05'), /已经登记提交|已有确认提交|重复/);

    // 阶段 3（未明 / 失败防重复，真实 SQLite 库）
    const [jobD] = queue.enqueue([caseD.photo.id], 'submit', '05');
    await finish(queue);

    const uncertainD = queue.list().find((j) => j.id === jobD.id)!;
    assert.equal(uncertainD.state, 'uncertain');
    assert.throws(() => queue!.enqueue([caseD.photo.id], 'submit', '05'), /先同步|未完成|待核对|重复/);
    assert.throws(() => queue!.action(jobD.id, 'retry'), /先同步|明确失败/);
    assert.equal(f.index.listSubmissionRecords(caseD.photo.id).length, 0);
    assert.equal(
      calls.filter((c) => c.path === 'report/submit' && c.caseId === caseD.photo.id).length,
      1,
    );

    // 停掉旧队列并在同一个 MediaIndex 上重建，确认未明状态持久化防重复
    queue.stop();
    queue = null;
    restartedQueue = makeQueue(f.index, f.profileStore, host);
    restartedQueue.setSession(sessionB);
    await finish(restartedQueue);

    const persistedD = restartedQueue.list().find((j: SubmissionJob) => j.id === jobD.id)!;
    assert.equal(persistedD.state, 'uncertain');
    assert.equal(
      calls.filter((c) => c.path === 'report/submit' && c.caseId === caseD.photo.id).length,
      1,
    );
    assert.equal(f.index.listSubmissionRecords(caseD.photo.id).length, 0);

    // 失败防重复：E 的上传阶段明确失败
    const [jobE] = restartedQueue.enqueue([caseE.photo.id], 'submit', '05');
    await finish(restartedQueue);

    const failedE = restartedQueue.list().find((j) => j.id === jobE.id)!;
    assert.equal(failedE.state, 'failed');
    assert.equal(
      calls.filter((c) => c.path === 'report/submit' && c.caseId === caseE.photo.id).length,
      0,
    );
    assert.throws(
      () => restartedQueue!.enqueue([caseE.photo.id], 'submit', '05'),
      /已有失败的提交任务/,
    );

    // 第一次 retry 允许；随后回到 queued（pending），重复 retry 被拒，enqueue 幂等返回原任务
    const countBeforeRetryDup = restartedQueue.list().length;
    restartedQueue.action(jobE.id, 'retry');
    assert.throws(
      () => restartedQueue!.action(jobE.id, 'retry'),
      /只有明确失败的任务可以重试|请勿重复重试/,
    );
    const [dupE] = restartedQueue.enqueue([caseE.photo.id], 'submit', '05');
    assert.equal(dupE.id, jobE.id);
    assert.equal(restartedQueue.list().length, countBeforeRetryDup);
    await finish(restartedQueue);
    assert.equal(
      restartedQueue.list().find((j) => j.id === jobE.id)?.state,
      'failed',
    );
    assert.equal(
      calls.filter((c) => c.path === 'report/submit' && c.caseId === caseE.photo.id).length,
      0,
    );

    // 全局安全性断言：无 token 泄露、无非 mock.invalid 请求
    const serialized = JSON.stringify(restartedQueue.list());
    assert.equal(serialized.includes(tokenA), false);
    assert.equal(serialized.includes(tokenB), false);
    assert.ok(calls.length > 0);
    assert.ok(calls.every((c) => c.host === 'mock.invalid'));
  } finally {
    caseAGate.resolve();
    queue?.stop();
    restartedQueue?.stop();
    f.cleanup();
  }
});
