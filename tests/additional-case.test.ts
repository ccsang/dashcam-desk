import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MediaIndex } from '../lib/storage/media-index.ts';
import {
  additionalCaseDraft,
  sourceDraftForAdditionalCase,
} from '../lib/history/additional-case.ts';
import { reconstructHistoryEvent } from '../lib/history/event.ts';
import { openHistoryPreview } from '../lib/history/preview.ts';
import { listCaseHistory } from '../lib/history/store.ts';
import {
  localSubmissionAdapter,
  SubmissionQueue,
} from '../lib/submission/queue.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import type { SubmissionJob } from '../lib/submission/types.ts';
import { contentFingerprint } from '../lib/history/lifecycle-server.ts';
import { DatabaseSync } from 'node:sqlite';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'additional-case-')));
  const path = join(root, 'index.sqlite');
  const index = new MediaIndex(path);
  const scanId = index.beginScan(root);
  const add = (kind: 'photo' | 'video') => {
    const name = kind === 'photo' ? 'event.jpg' : 'source.mp4';
    const mediaPath = join(root, name);
    writeFileSync(
      mediaPath,
      kind === 'photo' ? Buffer.from([255, 216, 255, 217]) : 'source video',
    );
    const info = statSync(mediaPath);
    return index.upsertMediaFile({
      path: mediaPath,
      rootPath: root,
      relativePath: name,
      name,
      extension: kind === 'photo' ? 'jpg' : 'mp4',
      kind,
      mimeType: kind === 'photo' ? 'image/jpeg' : 'video/mp4',
      size: info.size,
      mtimeMs: info.mtimeMs,
      scanId,
    }).file;
  };
  const photo = add('photo'),
    video = add('video');
  const startTime = '2026-11-01T04:00:00.000Z';
  index.setMediaMetadata(photo.id, { capturedAt: '2026-11-01T04:00:10.000Z' });
  index.setMediaMetadata(video.id, {
    version: 3,
    capturedAt: startTime,
    durationMs: 60000,
  });
  const draft: ReviewDraft = {
    sourceKey: index.reviewSourceKey(photo.id, video.id, 0),
    videoId: video.id,
    videoStartTime: startTime,
    videoDurationSeconds: 60,
    originalPhotoTime: '2026-11-01T04:00:10.000Z',
    timeOffsetSeconds: 0,
    eventTime: '2026-11-01T04:00:10.000Z',
    fields: {
      province: '广东省',
      city: '深圳市',
      district: '南山区',
      plate: '粤B12345',
      road: '测试道路',
      direction: '东行',
      nearbyIntersection: '测试路口',
      violationType: '违反禁止标线（压实线）',
      violationCode: '1117',
    },
    dirty: {
      road: true,
      plate: true,
      violationType: true,
      violationCode: true,
    },
    analysis: {
      plates: ['粤B12345'],
      cloudJudgment: { result: 'original vehicle' },
    },
    evidence: (['before', 'during', 'after'] as const).map((role, i) => ({
      role,
      videoId: video.id,
      sourceFingerprint: index.fingerprint(video),
      offsetSeconds: 7 + i * 3,
      manualConfirmed: true,
      plateReadable: role === 'during',
    })),
    evidenceOrigin: 'manual',
    status: 'confirmed',
    gps: {
      latitude: '22.6',
      longitude: '113.9',
      sourceCoordinateSystem: 'WGS-84',
      source: 'manual',
      confirmed: true,
    },
    exportRange: {
      startSeconds: 5,
      endSeconds: 20,
      sourceVideoIds: [video.id],
    },
    uploadCodec: 'h264',
    muteAudio: true,
  };
  index.saveReview(photo.id, 0, draft);
  index.recordReviewExport(photo.id, 1, {
    caseId: 'original-export',
    casePath: join(root, 'original-export'),
  });
  index.setCaseSubmission(photo.id, {
    submitted: true,
    receipt: 'original-receipt',
  });
  index.caseCommand(
    photo.id,
    index.workflowRevision(photo.id),
    'original-approved',
    'approved',
    'original result',
  );
  return { root, path, index, photo, video, draft };
}

void test('one scene supports independent vehicle cases, repeat reuse, previews, and restart', async () => {
  const f = fixture();
  let index = f.index;
  try {
    const original = index.getHistoryCase(f.photo.id)!;
    const second = index.createAdditionalCase(
      f.photo.id,
      index.workflowRevision(f.photo.id),
      'add-second-vehicle',
      additionalCaseDraft(f.draft),
    );
    assert.notEqual(second.caseId, original.caseId);
    assert.equal(second.workflowState, 'unreviewed');
    assert.equal(second.submission.status, 'not_submitted');
    assert.equal(second.platformReview, null);
    assert.deepEqual(second.exports, []);
    assert.equal(second.review!.draft.videoId, f.video.id);
    assert.equal(second.review!.draft.eventTime, f.draft.eventTime);
    assert.equal(second.review!.draft.fields.road, f.draft.fields.road);
    assert.equal(second.review!.draft.fields.district, f.draft.fields.district);
    assert.equal(second.review!.draft.fields.plate, '');
    assert.equal(second.review!.draft.fields.violationType, '');
    assert.equal(second.review!.draft.fields.violationCode, '');
    assert.deepEqual(second.review!.draft.evidence, []);
    assert.equal(second.review!.draft.analysis, null);
    assert.equal(second.review!.draft.exportRange, undefined);
    assert.equal(second.review!.draft.gps!.confirmed, false);
    assert.deepEqual(second.review!.draft.dirty, { road: true });
    assert.equal(index.getMediaById(second.caseId)!.id, second.caseId);
    assert.equal(index.getMediaById(second.caseId)!.path, f.photo.path);
    assert.equal(index.listMediaByRoot(f.root).length, 2);
    assert.deepEqual(index.getHistoryCase(f.photo.id), original);
    const event = await reconstructHistoryEvent(index, second);
    assert.equal(event!.id, second.caseId);
    assert.equal(event!.photo.id, second.caseId);
    assert.equal(event!.match!.video.id, f.video.id);
    assert.equal(event!.sourceKey, second.review!.draft.sourceKey);
    const preview = await openHistoryPreview(index, second.caseId, 'thumbnail');
    assert.deepEqual(readFileSync(preview.path), readFileSync(f.photo.path));

    const saved = index.saveReview(second.caseId, second.review!.revision, {
      ...second.review!.draft,
      fields: { ...second.review!.draft.fields, plate: '粤B67890' },
    });
    const third = index.createAdditionalCase(
      second.caseId,
      index.workflowRevision(second.caseId),
      'add-third-vehicle',
      additionalCaseDraft(saved.draft),
    );
    index.setEventIgnored(second.caseId, true);
    assert.equal(index.isEventIgnored(f.photo.id), false);
    assert.equal(index.isEventIgnored(third.caseId), false);
    assert.equal(index.getHistoryCase(f.photo.id)!.workflowState, 'approved');
    assert.equal(
      index.getHistoryCase(third.caseId)!.workflowState,
      'unreviewed',
    );
    assert.equal(listCaseHistory(index).total, 3);
    assert.equal(
      listCaseHistory(index, { search: '粤B67890' }).items[0].caseId,
      second.caseId,
    );

    index.close();
    index = new MediaIndex(f.path);
    assert.equal(
      index.getReview(second.caseId)!.draft.fields.plate,
      '粤B67890',
    );
    assert.equal(index.getHistoryCase(second.caseId)!.workflowState, 'ignored');
    assert.equal(
      index.getHistoryCase(f.photo.id)!.submission.receipt,
      'original-receipt',
    );
    assert.equal(index.getMediaById(third.caseId)!.path, f.photo.path);
    assert.equal(
      (await reconstructHistoryEvent(
        index,
        index.getHistoryCase(third.caseId)!,
      ))!.id,
      third.caseId,
    );
    assert.equal(index.listMediaByRoot(f.root).length, 2);
  } finally {
    index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('creation retries are idempotent and stale source revisions cannot create extra cases', () => {
  const f = fixture();
  try {
    const revision = f.index.workflowRevision(f.photo.id);
    const second = f.index.createAdditionalCase(
      f.photo.id,
      revision,
      'same-request',
      additionalCaseDraft(f.draft),
    );
    f.index.saveReview(f.photo.id, 1, {
      ...f.draft,
      status: 'unreviewed',
      fields: { ...f.draft.fields, road: '更新道路' },
    });
    const retry = f.index.createAdditionalCase(
      f.photo.id,
      revision,
      'same-request',
      additionalCaseDraft(f.draft),
    );
    assert.equal(retry.caseId, second.caseId);
    assert.throws(
      () =>
        f.index.createAdditionalCase(
          f.photo.id,
          revision,
          'stale-request',
          additionalCaseDraft(f.draft),
        ),
      /案件已更新/,
    );
    assert.throws(
      () => f.index.additionalCaseForRequest(second.caseId, 'same-request'),
      /冲突/,
    );
    assert.throws(
      () =>
        f.index.createAdditionalCase(
          f.photo.id,
          f.index.workflowRevision(f.photo.id),
          'old-vehicle',
          { ...additionalCaseDraft(f.draft), fields: f.draft.fields },
        ),
      /重新选择车辆/,
    );
    assert.equal(f.index.listHistoryCases().total, 2);
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('upgrading an existing index preserves its review and receipt and backs up before adding shared sources', () => {
  const f = fixture();
  let index = f.index;
  try {
    const original = index.getHistoryCase(f.photo.id)!;
    index.close();
    const legacy = new DatabaseSync(f.path);
    legacy.exec('DROP TABLE case_source_links; PRAGMA user_version = 6');
    legacy.close();
    index = new MediaIndex(f.path);
    const upgraded = index.getHistoryCase(f.photo.id)!;
    assert.deepEqual(upgraded.review, original.review);
    assert.deepEqual(upgraded.submission, original.submission);
    assert.deepEqual(upgraded.platformReview, original.platformReview);
    assert.equal(upgraded.workflowState, original.workflowState);
    assert.equal(upgraded.firstSeenAtMs, original.firstSeenAtMs);
    const backup = readdirSync(f.root).find(
      (name) => name.includes('.before-history-') && name.endsWith('.sqlite'),
    );
    assert.ok(backup);
    const preserved = new DatabaseSync(join(f.root, backup), {
      readOnly: true,
    });
    try {
      assert.equal(
        preserved.prepare('PRAGMA user_version').get()!.user_version,
        6,
      );
      assert.equal(
        preserved
          .prepare('SELECT receipt FROM case_submissions WHERE case_id=?')
          .get(f.photo.id)!.receipt,
        'original-receipt',
      );
    } finally {
      preserved.close();
    }
    const second = index.createAdditionalCase(
      f.photo.id,
      index.workflowRevision(f.photo.id),
      'first-after-upgrade',
      additionalCaseDraft(f.draft),
    );
    assert.equal(second.workflowState, 'unreviewed');
    assert.equal(index.listHistoryCases().total, 2);
  } finally {
    index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('rescanning a changed source invalidates every shared case without merging their reviews', async () => {
  const f = fixture();
  try {
    const second = f.index.createAdditionalCase(
      f.photo.id,
      f.index.workflowRevision(f.photo.id),
      'before-source-update',
      additionalCaseDraft(f.draft),
    );
    const key = second.review!.draft.sourceKey;
    writeFileSync(f.photo.path, Buffer.from([255, 216, 1, 2, 255, 217]));
    const info = statSync(f.photo.path);
    f.index.upsertMediaFile({
      ...f.photo,
      size: info.size,
      mtimeMs: info.mtimeMs,
      scanId: f.index.beginScan(f.root),
    });
    assert.notEqual(f.index.reviewSourceKey(second.caseId, f.video.id, 0), key);
    assert.equal(
      await reconstructHistoryEvent(
        f.index,
        f.index.getHistoryCase(second.caseId)!,
      ),
      null,
    );
    assert.equal(
      f.index.getReview(f.photo.id)!.draft.fields.plate,
      f.draft.fields.plate,
    );
    assert.equal(f.index.getReview(second.caseId)!.draft.fields.plate, '');
    assert.equal(f.index.listHistoryCases().total, 2);
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('several vehicles sharing a video can enqueue separately and keep separate results', () => {
  const f = fixture();
  let queue: SubmissionQueue | undefined;
  try {
    const second = f.index.createAdditionalCase(
      f.photo.id,
      f.index.workflowRevision(f.photo.id),
      'second-submission',
      additionalCaseDraft(f.draft),
    );
    const third = f.index.createAdditionalCase(
      f.photo.id,
      f.index.workflowRevision(f.photo.id),
      'third-submission',
      additionalCaseDraft(f.draft),
    );
    const adapter = localSubmissionAdapter(f.index, async () => {
      throw Error('already exported');
    });
    queue = new SubmissionQueue(f.index, adapter, fetch, null, undefined, undefined, () => ({
      adapter: {
        materialId: 'test.platform.mock',
        displayName: '测试在线平台',
        channel: 'mock',
        maxBytes: null,
        profileNamespace: 'test.transport.mock',
        client: (s) => ({ session: s, async post() { return {}; } }),
        upload: async () => ({}),
      },
      release() {},
    }));
    const ids = [second.caseId, third.caseId];
    for (const [i, id] of ids.entries()) {
      const current = f.index.getReview(id)!;
      f.index.saveReview(id, current.revision, {
        ...f.draft,
        sourceKey: current.draft.sourceKey,
        fields: { ...f.draft.fields, plate: i === 0 ? '粤B67890' : '粤B13579' },
      });
      f.index.recordReviewExport(id, current.revision + 1, {
        caseId: `vehicle-export-${i}`,
        casePath: join(f.root, `vehicle-export-${i}`),
      });
    }
    const jobs = queue.enqueue(ids, 'submit', '01');
    assert.equal(jobs.length, 2);
    assert.deepEqual(
      jobs.map((j) => j.caseId),
      ids,
    );
    assert.deepEqual(
      jobs.map((j) => j.plate),
      ['粤B67890', '粤B13579'],
    );
    assert.equal(f.index.getHistoryCase(f.photo.id)!.workflowState, 'approved');
    const job: SubmissionJob = {
      ...jobs[0],
      state: 'succeeded',
      submittedAt: new Date().toISOString(),
      result: 'rejected',
      receipt: 'second-receipt',
    };
    f.index.saveAutomaticSubmission(job);
    f.index.applyAutomaticSubmission(job);
    assert.equal(
      f.index.getHistoryCase(second.caseId)!.workflowState,
      'rejected',
    );
    assert.equal(
      f.index.getHistoryCase(third.caseId)!.workflowState,
      'awaiting_submission',
    );
    assert.equal(f.index.getHistoryCase(f.photo.id)!.workflowState, 'approved');
    assert.equal(f.index.listSubmissionRecords(second.caseId).length, 1);
    assert.equal(f.index.listSubmissionRecords(third.caseId).length, 0);
    assert.equal(
      job.fingerprint,
      contentFingerprint(f.index.getReview(second.caseId)!.draft),
    );
    assert.throws(
      () => queue!.enqueue([second.caseId], 'submit', '01'),
      /登记提交|重复提交/,
    );
  } finally {
    queue?.stop();
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('an unopened matched event can be reused without a saved review', () => {
  const source = sourceDraftForAdditionalCase({
    id: 'photo',
    sourceKey: 'source',
    originalPhotoTime: null,
    timeOffsetSeconds: 0,
    eventTime: '2026-11-01T04:00:10.000Z',
    eventTimeSource: 'filename',
    photo: {
      id: 'photo',
      name: 'photo.jpg',
      relativePath: 'photo.jpg',
      streamUrl: '/photo',
    },
    match: {
      video: {
        id: 'video',
        name: 'source.mp4',
        relativePath: 'source.mp4',
        streamUrl: '/video',
        fingerprint: 'fp',
        startTime: '2026-11-01T04:00:00.000Z',
        durationSeconds: 60,
      },
      eventOffsetSeconds: 10,
      deltaSeconds: 0,
      score: 1,
      reasons: [],
    },
  });
  const draft = additionalCaseDraft(source);
  assert.equal(draft.videoId, 'video');
  assert.equal(draft.fields.plate, '');
  assert.equal(draft.status, 'unreviewed');
  assert.deepEqual(draft.evidence, []);
});
