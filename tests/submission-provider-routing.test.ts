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
  type SubmissionAdapter,
  type SubmissionStore,
} from '../lib/submission/queue.ts';
import {
  LocalSubmissionProfileStore,
  submissionProfile,
} from '../lib/submission/profile-store.ts';
import {
  createTransportCapture,
  localReadEntry,
  type TransportEntry,
} from '../lib/submission/transport-capture.ts';
import type { ExportTransportSnapshot } from '../lib/submission/transport-target.ts';
import { sessionOwner } from '../lib/submission/session.ts';
import type { SubmissionJob, SubmissionSession } from '../lib/submission/types.ts';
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

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url;
}

function memory() {
  const rows = new Map<string, SubmissionJob>();
  const store: SubmissionStore = {
    listAutomaticSubmissions: () => [...rows.values()].map((j) => ({ ...j })),
    saveAutomaticSubmission: (j) => {
      rows.set(j.id, { ...j });
    },
    applyAutomaticSubmission: (j) => {
      rows.set(j.id, { ...j, applied: true });
    },
  };
  return { store, rows };
}

function makeAdapter(materialId?: (caseId: string) => string | undefined): SubmissionAdapter {
  return {
    snapshot: () => ({ draft: structuredClone(draft), exportId: 'export-1' }),
    prepare: async () => 'export-1',
    upload: async () => ({}),
    ...(materialId ? { materialId } : {}),
  };
}

function dualHost() {
  const state = {
    defaultMaterial: MATERIAL_A as string | undefined,
    enabled: new Set<string>([PROVIDER_A, PROVIDER_B]),
    tasks: new Map<string, string>(),
    exports: new Map<string, ExportTransportSnapshot | 'unknown'>(),
    calls: [] as Array<{ provider: string; path: string; token: string; body: unknown }>,
  };

  function makeEntry(
    id: string,
    materialId: string,
    supportsLocalRead = false,
  ): TransportEntry {
    return {
      ref: { id, version: '1.0.0', contentHash: id, name: id },
      capability: {
        materialId,
        displayName: id,
        client(s: SubmissionSession, req: typeof fetch = fetch): PlatformTransportClient {
          return {
            session: s,
            async post(path, body) {
              state.calls.push({ provider: id, path, token: s.token, body });
              const response = await req(`https://mock.invalid/${id}/${path}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', token: s.token },
                body: body instanceof FormData ? '{}' : JSON.stringify(body),
              });
              const payload = (await response.json()) as { code: string | number; data: unknown };
              return payload.data;
            },
          };
        },
        upload: async () => ({}),
        ...(supportsLocalRead
          ? { readLocalToken: async () => ({ status: 'found' as const, token: tokenA }) }
          : {}),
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
    exportSnapshot: (_caseId, exportId) => state.exports.get(exportId),
    recordJob: (job, _material, transport) => {
      if (!state.tasks.has(job.id)) state.tasks.set(job.id, transport.id);
    },
  });

  return { state, capture, makeEntry };
}

function mockFetchForRow(row: Record<string, unknown>): typeof fetch {
  return async (input) => {
    const url = requestUrl(input);
    const data = url.endsWith('pageQueryList')
      ? { rows: [row], total: 1 }
      : url.endsWith('queryById')
        ? row
        : 'ok';
    return Response.json({ code: '0000', data });
  };
}

const sampleRow = {
  id: 123,
  car_num: draft.fields.plate,
  illegal_time: '2026-09-20 08:00:10',
  type: 4,
  status: 0,
  report_num: 'TEST-RECEIPT',
};

async function finish(queue: SubmissionQueue) {
  await queue.drain();
  for (let n = 0; n < 200; n++) {
    if (
      !queue
        .list()
        .some((j) => ['queued', 'preparing', 'uploading', 'submitting', 'syncing'].includes(j.state))
    ) {
      return;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

void test('enqueue freezes provider and switching default invalidates session without rerouting', async () => {
  const { store } = memory();
  const host = dualHost();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provider-route-')));
  const profileStore = new LocalSubmissionProfileStore(join(root, 'submission-profile.json'));
  let draftMaterial: string | undefined;
  const queue = new SubmissionQueue(
    store,
    makeAdapter(() => draftMaterial),
    mockFetchForRow(sampleRow),
    profileStore,
    undefined,
    undefined,
    (req) => host.capture.capture(req),
  );
  try {
    queue.setSession(sessionA);
    assert.equal(queue.auth().providerId, PROVIDER_A);
    assert.equal(profileStore.loadSessionProvider(), PROVIDER_A);

    const [job] = queue.enqueue(['one'], 'submit', '05');
    assert.equal(host.state.tasks.get(job.id), PROVIDER_A);

    // Switch default provider and mutable draft target to B before execution.
    host.state.defaultMaterial = MATERIAL_B;
    draftMaterial = MATERIAL_B;
    queue.transportChanged();

    assert.equal(queue.auth().ready, false);
    assert.equal(queue.auth().providerId, null);
    assert.equal(queue.tokenForDisplay(), null);
    assert.equal(profileStore.loadSession(), null);

    // Even with a fresh session for B (same account owner), job frozen to A must pause rather than reroute.
    queue.setSession(sessionB);
    await finish(queue);

    const after = queue.list().find((j) => j.id === job.id)!;
    assert.equal(after.state, 'failed');
    assert.match(after.message, /已暂停/u);
    assert.equal(host.state.calls.some((c) => c.path === 'report/submit'), false);
    assert.equal(
      host.state.calls.some((c) => c.provider === PROVIDER_B && c.token === tokenA),
      false,
    );
  } finally {
    queue.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('transport target resolution enforces snapshot precedence without mutable draft override', () => {
  const host = dualHost();

  // Export transport snapshot wins over mutable draft target B.
  host.state.exports.set('exp-a', { transportId: PROVIDER_A });
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-a', materialId: MATERIAL_B }),
    { pluginId: PROVIDER_A, status: 'ready' },
  );

  // Export material-only snapshot resolves via exact mapping.
  host.state.exports.set('exp-mat-a', { materialId: MATERIAL_A });
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-mat-a', materialId: MATERIAL_B }),
    { pluginId: PROVIDER_A, materialId: MATERIAL_A, status: 'ready' },
  );

  // Disabled export owner pauses as unavailable rather than falling back to B.
  host.state.enabled.delete(PROVIDER_A);
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-a', materialId: MATERIAL_B }),
    { pluginId: PROVIDER_A, status: 'unavailable' },
  );
  host.state.enabled.add(PROVIDER_A);

  // Unknown export snapshot conservatively pauses.
  host.state.exports.set('exp-unknown', 'unknown');
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-unknown', materialId: MATERIAL_A }),
    { pluginId: null, status: 'unavailable' },
  );

  // Missing export snapshot + disabled explicit draft target -> unavailable.
  host.state.enabled.delete(PROVIDER_B);
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-none', materialId: MATERIAL_B }),
    { pluginId: null, materialId: MATERIAL_B, status: 'unavailable' },
  );

  // No snapshot and no explicit target -> active login transport.
  assert.deepEqual(
    host.capture.target({ caseId: 'c1', exportId: 'exp-none' }),
    { pluginId: PROVIDER_A, status: 'ready' },
  );
});

void test('enqueue rejects explicit unavailable target without persisting jobs or making network calls', () => {
  const { store } = memory();
  const host = dualHost();
  host.state.enabled.delete(PROVIDER_B);
  const queue = new SubmissionQueue(
    store,
    makeAdapter(() => MATERIAL_B),
    mockFetchForRow(sampleRow),
    null,
    undefined,
    undefined,
    (req) => host.capture.capture(req),
  );
  try {
    queue.setSession(sessionA);
    assert.throws(() => queue.enqueue(['one'], 'submit', '05'), /未加入队列/u);
    assert.equal(queue.list().length, 0);
    assert.equal(host.state.calls.length, 0);
  } finally {
    queue.stop();
  }
});

void test('derived sync inherits reconciles binding and only queries after matching provider is active', async () => {
  const { store, rows } = memory();
  const host = dualHost();
  const now = new Date().toISOString();
  const original: SubmissionJob = {
    id: 'orig-submit-a',
    caseId: 'one',
    exportId: 'export-1',
    fingerprint: contentFingerprint(draft),
    action: 'submit',
    state: 'succeeded',
    plate: draft.fields.plate,
    eventTime: draft.eventTime,
    type: 4,
    carType: '05',
    vehicleConfirmed: true,
    createdAt: now,
    updatedAt: now,
    message: '已提交',
    progress: 100,
    owner: sessionOwner(sessionA),
    remoteId: '123',
    applied: true,
  };
  rows.set(original.id, original);
  host.state.tasks.set(original.id, PROVIDER_A);
  host.state.defaultMaterial = MATERIAL_B;

  const queue = new SubmissionQueue(
    store,
    makeAdapter(),
    mockFetchForRow(sampleRow),
    null,
    undefined,
    undefined,
    (req) => host.capture.capture(req),
  );
  try {
    queue.setSession(sessionB);
    const derived = queue.action(original.id, 'sync');
    await finish(queue);
    const paused = queue.list().find((j) => j.id === derived.id)!;
    assert.equal(paused.state, 'failed');
    assert.match(paused.message, /已暂停/u);
    assert.equal(host.state.calls.some((c) => c.provider === PROVIDER_B), false);

    host.state.defaultMaterial = MATERIAL_A;
    queue.transportChanged();
    queue.setSession(sessionA);
    queue.action(derived.id, 'retry');
    await finish(queue);

    const synced = queue.list().find((j) => j.id === derived.id)!;
    assert.equal(synced.state, 'succeeded');
    assert.ok(host.state.calls.length > 0);
    assert.ok(host.state.calls.every((c) => c.provider === PROVIDER_A && c.token === tokenA));
  } finally {
    queue.stop();
  }
});

void test('legacy session without provider binds only when a single transport provider is active', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'legacy-session-')));
  const profilePath = join(root, 'submission-profile.json');
  const profileStore = new LocalSubmissionProfileStore(profilePath);
  try {
    // Legacy save without provider metadata
    profileStore.saveSession(sessionA);
    assert.equal(profileStore.loadSessionProvider(), null);

    // Multiple active providers -> ambiguous, require re-login
    const dual = dualHost();
    const { store: storeDual } = memory();
    const qDual = new SubmissionQueue(
      storeDual,
      makeAdapter(),
      mockFetchForRow(sampleRow),
      profileStore,
      undefined,
      undefined,
      (req) => dual.capture.capture(req),
    );
    assert.equal(qDual.auth().ready, false);
    assert.equal(qDual.tokenForDisplay(), null);
    qDual.stop();

    // Restore legacy session with only provider A active -> attributed to A and persisted
    profileStore.saveSession(sessionA);
    const single = dualHost();
    single.state.enabled.delete(PROVIDER_B);
    const { store: storeSingle } = memory();
    const qSingle = new SubmissionQueue(
      storeSingle,
      makeAdapter(),
      mockFetchForRow(sampleRow),
      profileStore,
      undefined,
      undefined,
      (req) => single.capture.capture(req),
    );
    assert.equal(qSingle.auth().ready, true);
    assert.equal(qSingle.auth().providerId, PROVIDER_A);
    assert.equal(profileStore.loadSessionProvider(), PROVIDER_A);
    qSingle.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('checkLocalToken rejects stale expected provider and mid-check provider switch', async () => {
  const { store } = memory();
  const host = dualHost();
  host.state.defaultMaterial = MATERIAL_B;
  const queue = new SubmissionQueue(
    store,
    makeAdapter(),
    async (input) => {
      // Simulate switching default from A to B while the check request for A is in flight.
      host.state.defaultMaterial = MATERIAL_B;
      return mockFetchForRow(sampleRow)(input);
    },
    null,
    undefined,
    undefined,
    (req) => host.capture.capture(req),
  );
  try {
    // Mismatched expected provider fails closed without calling B's client.
    const mismatch = await queue.checkLocalToken(tokenA, undefined, PROVIDER_A);
    assert.equal(mismatch.status, 'unknown');
    assert.equal(host.state.calls.length, 0);

    // Mid-check switch rejects the result and never caches verifiedLocalToken.
    host.state.defaultMaterial = MATERIAL_A;
    const switched = await queue.checkLocalToken(tokenA, undefined, PROVIDER_A);
    assert.equal(switched.status, 'unknown');
    assert.throws(() => queue.setSession(sessionA, undefined, true), /token/u);
    assert.equal(
      host.state.calls.some((c) => c.provider === PROVIDER_B && c.token === tokenA),
      false,
    );
  } finally {
    queue.stop();
  }
});

void test('localReadEntry never borrows readLocalToken from another provider', () => {
  const host = dualHost();
  const entryA = host.makeEntry(PROVIDER_A, MATERIAL_A, false);
  const entryB = host.makeEntry(PROVIDER_B, MATERIAL_B, true);

  assert.deepEqual(localReadEntry([entryA, entryB], MATERIAL_A), { error: 'unsupported' });
  assert.deepEqual(localReadEntry([entryA, entryB], MATERIAL_B, PROVIDER_A), { error: 'switched' });

  const entryAWithRead = host.makeEntry(PROVIDER_A, MATERIAL_A, true);
  const resolved = localReadEntry([entryAWithRead, entryB], MATERIAL_A, PROVIDER_A);
  assert.ok('entry' in resolved && resolved.entry.ref.id === PROVIDER_A);
});

function reviewSyncFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-sync-route-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const host = dualHost();
  const profileStore = new LocalSubmissionProfileStore(join(root, 'submission-profile.json'));
  const scanId = index.beginScan(root);
  function addCase(name: string, plate: string, eventTime: string) {
    const photoPath = join(root, `${name}.jpg`);
    const videoPath = join(root, `${name}.mp4`);
    writeFileSync(photoPath, `photo-${name}`);
    writeFileSync(videoPath, `video-${name}`);
    const photo = index.upsertMediaFile({
      path: photoPath,
      rootPath: root,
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
      rootPath: root,
      relativePath: `${name}.mp4`,
      name: `${name}.mp4`,
      extension: 'mp4',
      kind: 'video',
      mimeType: 'video/mp4',
      size: 10,
      mtimeMs: 1,
      scanId,
    }).file;
    index.setMediaMetadata(video.id, { capturedAt: draft.videoStartTime, durationMs: 600_000 });
    const reviewed: ReviewDraft = {
      ...draft,
      videoDurationSeconds: 600,
      eventTime,
      fields: { ...draft.fields, plate },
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
    const exportDir = join(root, `export-${name}`);
    mkdirSync(exportDir);
    const bytes = Buffer.from(`bytes-${name}`);
    writeFileSync(join(exportDir, 'upload.mp4'), bytes);
    for (const file of ['01_before.jpg', '02_during.jpg', '03_after.jpg']) {
      writeFileSync(join(exportDir, file), Buffer.from([255, 216, 255, 217]));
    }
    index.recordReviewExport(photo.id, 1, {
      caseId: `export-${name}`,
      casePath: exportDir,
      contentFingerprint: contentFingerprint(reviewed),
      uploadSha256: createHash('sha256').update(bytes).digest('hex'),
    });
    index.setCaseSubmission(photo.id, { submitted: true, note: '历史提交' });
    return { photo, reviewed };
  }
  return {
    root,
    index,
    host,
    profileStore,
    addCase,
    cleanup() {
      index.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

void test('background review sync skips jobs bound to another provider while syncing unbound cases on current provider', async () => {
  const f = reviewSyncFixture();
  try {
    const { index, host, profileStore, addCase } = f;
    const caseA = addCase('a', '粤B11111', '2026-09-20T00:00:10Z');
    const caseB = addCase('b', '粤B22222', '2026-09-20T00:05:10Z');

    // Existing succeeded job for caseA bound to provider A.
    const now = new Date().toISOString();
    const jobA: SubmissionJob = {
      id: 'job-case-a',
      caseId: caseA.photo.id,
      exportId: 'export-a',
      fingerprint: contentFingerprint(caseA.reviewed),
      action: 'submit',
      state: 'succeeded',
      plate: '粤B11111',
      eventTime: '2026-09-20T00:00:10Z',
      type: 4,
      carType: '05',
      vehicleConfirmed: true,
      createdAt: now,
      updatedAt: now,
      message: '已提交',
      progress: 100,
      owner: sessionOwner(sessionA),
      remoteId: '1001',
      applied: true,
    };
    index.saveAutomaticSubmission(jobA);
    host.state.tasks.set(jobA.id, PROVIDER_A);

    // Current login transport is provider B.
    host.state.defaultMaterial = MATERIAL_B;
    profileStore.save(submissionProfile(sessionB));
    profileStore.saveSession(sessionB, PROVIDER_B);

    const rowB = {
      id: 1002,
      car_num: '粤B22222',
      illegal_time: '2026-09-20 08:05:10',
      type: 4,
      status: 0,
      report_num: 'RECEIPT-B',
      id_card: sessionB.id_card,
    };
    const queue = new SubmissionQueue(
      index,
      localSubmissionAdapter(index, async () => {
        throw Error('must not export');
      }),
      async (input) => {
        const url = requestUrl(input);
        return Response.json({
          code: '0000',
          data: url.endsWith('pageQueryList') ? { total: 1, rows: [rowB] } : rowB,
        });
      },
      profileStore,
      undefined,
      undefined,
      (req) => host.capture.capture(req),
    );
    try {
      queue.startReviewSync({
        readLocalToken: async (expected) => {
          assert.equal(expected, PROVIDER_B);
          return tokenB;
        },
        intervalMs: 60_000,
      });
      await queue.drain();

      const queriedIds = host.state.calls
        .filter((c) => c.path === 'report/queryById')
        .map((c) => String((c.body as { id?: unknown }).id));
      assert.ok(queriedIds.includes('1002'));
      assert.ok(!queriedIds.includes('1001'));
      assert.ok(host.state.calls.every((c) => c.provider === PROVIDER_B && c.token === tokenB));
      assert.equal(
        queue.list().some((j) => j.caseId === caseA.photo.id && j.action === 'sync'),
        false,
      );
      assert.ok(
        queue.list().some((j) => j.caseId === caseB.photo.id && j.remoteId === '1002'),
      );
    } finally {
      queue.stop();
    }
  } finally {
    f.cleanup();
  }
});

void test('background review sync honors export snapshot owner for cases without jobs', async () => {
  for (const snapshot of [{ transportId: PROVIDER_A }, 'unknown'] as const) {
    const f = reviewSyncFixture();
    try {
      const { index, host, profileStore, addCase } = f;
      addCase('c', '粤B33333', '2026-09-20T00:08:10Z');
      host.state.exports.set('export-c', snapshot);

      host.state.defaultMaterial = MATERIAL_B;
      profileStore.save(submissionProfile(sessionB));
      profileStore.saveSession(sessionB, PROVIDER_B);

      const rowC = {
        id: 1003,
        car_num: '粤B33333',
        illegal_time: '2026-09-20 08:08:10',
        type: 4,
        status: 0,
        report_num: 'RECEIPT-C',
        id_card: sessionB.id_card,
      };
      let passes = 0;
      const queue = new SubmissionQueue(
        index,
        localSubmissionAdapter(index, async () => {
          throw Error('must not export');
        }),
        async (input) => {
          const url = requestUrl(input);
          return Response.json({
            code: '0000',
            data: url.endsWith('pageQueryList') ? { total: 1, rows: [rowC] } : rowC,
          });
        },
        profileStore,
        undefined,
        undefined,
        (req) => host.capture.capture(req),
      );
      try {
        queue.startReviewSync({
          readLocalToken: async () => tokenB,
          intervalMs: 60_000,
          onPass: () => {
            passes++;
          },
        });
        await queue.drain();
        assert.equal(passes, 1);
        assert.equal(host.state.calls.length, 0);
      } finally {
        queue.stop();
      }
    } finally {
      f.cleanup();
    }
  }
});

void test('background sync job created by B keeps B binding after switching to A', async () => {
  const f = reviewSyncFixture();
  try {
    const { index, host, profileStore, addCase } = f;
    const caseB = addCase('b', '粤B22222', '2026-09-20T00:05:10Z');

    host.state.defaultMaterial = MATERIAL_B;
    profileStore.save(submissionProfile(sessionB));
    profileStore.saveSession(sessionB, PROVIDER_B);

    const rowB = {
      id: 1002,
      car_num: '粤B22222',
      illegal_time: '2026-09-20 08:05:10',
      type: 4,
      status: 0,
      report_num: 'RECEIPT-B',
      id_card: sessionB.id_card,
    };
    let passes = 0;
    const queue = new SubmissionQueue(
      index,
      localSubmissionAdapter(index, async () => {
        throw Error('must not export');
      }),
      async (input) => {
        const url = requestUrl(input);
        return Response.json({
          code: '0000',
          data: url.endsWith('pageQueryList') ? { total: 1, rows: [rowB] } : rowB,
        });
      },
      profileStore,
      undefined,
      undefined,
      (req) => host.capture.capture(req),
    );
    try {
      queue.startReviewSync({
        readLocalToken: async () => tokenB,
        intervalMs: 60_000,
        onPass: () => {
          passes++;
        },
      });
      await queue.drain();

      const created = queue.list().find((j) => j.caseId === caseB.photo.id && j.remoteId === '1002');
      assert.ok(created, 'expected B review sync to create synced job for 1002');
      assert.equal(host.state.tasks.get(created.id), PROVIDER_B);
      assert.equal(passes, 1);

      const beforeSwitch = host.state.calls.length;
      host.state.defaultMaterial = MATERIAL_A;
      queue.transportChanged();
      queue.setSession(sessionA);
      await new Promise((r) => setTimeout(r, 20));
      await queue.drain();

      const afterSwitchCalls = host.state.calls.slice(beforeSwitch);
      assert.equal(passes, 2, 'expected review sync pass after switching to A');
      assert.equal(
        afterSwitchCalls.some(
          (c) => c.path === 'report/queryById' && String((c.body as { id?: unknown }).id) === '1002',
        ),
        false,
      );
      assert.equal(
        afterSwitchCalls.some((c) => c.provider === PROVIDER_A),
        false,
      );
    } finally {
      queue.stop();
    }
  } finally {
    f.cleanup();
  }
});
