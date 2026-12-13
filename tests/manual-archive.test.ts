import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { MediaIndex } from '../lib/storage/media-index.ts';
import { ManualArchiveQueue } from '../lib/history/archive-queue.ts';
import { getCaseArchive, deleteCaseArchive } from '../lib/history/archive.ts';
import { contentFingerprint } from '../lib/history/lifecycle-server.ts';
import type { ReviewDraft } from '../lib/review/document.ts';
import { archiveBatchRevision } from '../lib/history/archive-progress.ts';

void test('dismissing a finished failed archive batch persists across restart without changing its tasks or files', async () => {
  const f = fixture();
  let fail = true;
  const work = async () => {
    if (fail) throw Error('材料缺失：举报信息.txt；原导出已保留。');
    return { deletedBytes: 0, retained: [] };
  };
  const queue = new ManualArchiveQueue(f.index, work);
  let restartedIndex: MediaIndex | undefined;
  let restarted: ManualArchiveQueue | undefined;
  try {
    const target = f.add('dismiss');
    const [job] = queue.enqueue(queue.preview([target]), true);
    await queue.drain();
    const before = queue.list();
    const revision = archiveBatchRevision(before);
    const result = queue.dismissProgress(job.batchId, revision);
    assert.equal(result[job.batchId], revision);
    assert.deepEqual(
      queue.list(),
      before,
      'closing a notice must not clear, cancel or retry jobs',
    );
    assert.ok(existsSync(join(target.folder, 'original.mp4')));
    queue.stop();
    restartedIndex = new MediaIndex(join(f.root, 'index.sqlite'));
    restarted = new ManualArchiveQueue(restartedIndex, work);
    assert.equal(restarted.progressDismissals()[job.batchId], revision);
    assert.equal(restarted.list()[0].archive.state, 'failed');
    fail = false;
    restarted.action(job.id, 'retry');
    assert.throws(
      () => restarted!.dismissProgress(job.batchId, revision),
      /仍在进行/,
    );
    await restarted.drain();
    assert.equal(restarted.list()[0].archive.state, 'succeeded');
    const retriedRevision = archiveBatchRevision(restarted.list());
    assert.notEqual(
      retriedRevision,
      revision,
      'a new result must not inherit its old dismissal',
    );
    assert.throws(
      () => restarted!.dismissProgress(job.batchId, revision),
      /已更新/,
    );
    assert.equal(
      restarted.dismissProgress(job.batchId, retriedRevision)[job.batchId],
      retriedRevision,
    );
    const next = f.add('new-batch');
    const [nextJob] = restarted.enqueue(restarted.preview([next]), true);
    assert.notEqual(nextJob.batchId, job.batchId);
    assert.equal(restarted.progressDismissals()[nextJob.batchId], undefined);
    await restarted.drain();
  } finally {
    queue.stop();
    restarted?.stop();
    restartedIndex?.close();
    f.close();
  }
});

void test('archive notice dismissal rejects active, stale and unknown batches and accepts legacy jobs', async () => {
  const f = fixture();
  const queue = new ManualArchiveQueue(f.index, async () => ({
    deletedBytes: 0,
    retained: [],
  }));
  try {
    const target = f.add('active-notice');
    const [job] = queue.enqueue(queue.preview([target]), true);
    assert.throws(
      () =>
        queue.dismissProgress(job.batchId, archiveBatchRevision(queue.list())),
      /仍在进行/,
    );
    assert.throws(() => queue.dismissProgress('unknown', '[]'), /不存在/);
    assert.throws(() => queue.dismissProgress(undefined, null), /参数无效/);
    await queue.drain();
    const legacy = { ...queue.list()[0] };
    delete legacy.revision;
    f.index.saveManualArchiveJobs([legacy]);
    const revision = archiveBatchRevision([legacy]);
    queue.dismissProgress(job.batchId, revision);
    assert.equal(queue.progressDismissals()[job.batchId], revision);
    assert.notEqual(
      archiveBatchRevision([{ ...legacy, revision: 1 }]),
      revision,
      'job revisions distinguish retries even with identical timestamps',
    );
    assert.equal(
      archiveBatchRevision([legacy, { ...legacy, id: 'other' }]),
      archiveBatchRevision([{ ...legacy, id: 'other' }, legacy]),
      'poll ordering does not change the result',
    );
  } finally {
    queue.stop();
    f.close();
  }
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'manual-archive-'))),
    index = new MediaIndex(join(root, 'index.sqlite'));
  function add(name: string) {
    const card = join(root, `card-${name}.jpg`);
    writeFileSync(card, 'original card photo');
    const scan = index.beginScan(root);
    const photo = index.upsertMediaFile({
      path: card,
      rootPath: root,
      relativePath: `card-${name}.jpg`,
      name: `card-${name}.jpg`,
      extension: 'jpg',
      kind: 'photo',
      mimeType: 'image/jpeg',
      size: 19,
      mtimeMs: 1,
      scanId: scan,
    }).file;
    const videoPath = join(root, `card-${name}.mp4`);
    writeFileSync(videoPath, 'original card video');
    const video = index.upsertMediaFile({
      path: videoPath,
      rootPath: root,
      relativePath: `card-${name}.mp4`,
      name: `card-${name}.mp4`,
      extension: 'mp4',
      kind: 'video',
      mimeType: 'video/mp4',
      size: 19,
      mtimeMs: 1,
      scanId: scan,
    }).file;
    index.setMediaMetadata(video.id, {
      capturedAt: '2026-09-01T00:00:00Z',
      durationMs: 60000,
    });
    const draft: ReviewDraft = {
      sourceKey: index.reviewSourceKey(photo.id, video.id, 1),
      videoId: video.id,
      videoStartTime: '2026-09-01T00:00:00Z',
      videoDurationSeconds: 60,
      originalPhotoTime: null,
      timeOffsetSeconds: 1,
      eventTime: '2026-09-01T00:00:01Z',
      fields: {
        plate: '粤BTEST1',
        road: '旧案件路',
        direction: '',
        nearbyIntersection: '',
        violationType: '自定义未映射行为',
        violationCode: 'unmapped',
      },
      dirty: {},
      analysis: null,
      status: 'unreviewed',
    };
    index.saveReview(photo.id, 0, draft);
    const exportId = '2026-09-01_旧案件_' + name,
      folder = join(root, 'exports', exportId);
    mkdirSync(folder, { recursive: true });
    const original = 'whole copied original',
      hash = createHash('sha256').update(original).digest('hex');
    for (const file of [
      'upload.mp4',
      '01_before.jpg',
      '02_during.jpg',
      '03_after.jpg',
      '举报信息.txt',
    ])
      writeFileSync(join(folder, file), file);
    writeFileSync(join(folder, 'original.mp4'), original);
    writeFileSync(join(folder, 'source.sha256'), `${hash}  original.mp4\n`);
    writeFileSync(
      join(folder, 'metadata.json'),
      JSON.stringify({
        caseId: exportId,
        source: {
          files: [
            { file: 'original.mp4', sha256: hash, sizeBytes: original.length },
          ],
        },
      }),
    );
    index.recordReviewExport(photo.id, 1, {
      caseId: exportId,
      casePath: folder,
      contentFingerprint: contentFingerprint(draft),
    });
    return { caseId: photo.id, exportId, folder, card };
  }
  return {
    root,
    index,
    add,
    close() {
      index.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
void test('manual archive batch needs no session or verified violation mapping and never changes submission/audit state', async () => {
  const f = fixture(),
    cases = [f.add('one'), f.add('two')],
    queue = new ManualArchiveQueue(f.index);
  try {
    const before = cases.map(
      (c) => f.index.getHistoryCase(c.caseId)!.workflowState,
    );
    const preview = queue.preview(cases);
    assert.throws(() => queue.enqueue(preview, false), /确认/);
    const jobs = queue.enqueue(preview, true);
    assert.equal(jobs.length, 2);
    assert.deepEqual(
      queue.enqueue(preview, true).map((j) => j.id),
      jobs.map((j) => j.id),
    );
    await queue.drain();
    assert.ok(queue.list().every((j) => j.archive.state === 'succeeded'));
    assert.deepEqual(
      cases.map((c) => f.index.getHistoryCase(c.caseId)!.workflowState),
      before,
    );
    assert.equal(f.index.listAutomaticSubmissions().length, 0);
    for (const c of cases) {
      assert.ok(existsSync(c.card));
      assert.equal(existsSync(join(c.folder, 'original.mp4')), false);
      assert.equal(
        (await getCaseArchive(f.index, c.caseId, c.exportId)).status,
        'ready',
      );
      assert.equal(
        f.index.listSubmissionRecords(c.caseId, c.exportId).length,
        0,
      );
    }
  } finally {
    queue.stop();
    f.close();
  }
});
void test('batch validates every snapshot before queueing; missing files fail only their case and preserve originals', async () => {
  const f = fixture(),
    first = f.add('first'),
    second = f.add('second'),
    queue = new ManualArchiveQueue(f.index);
  try {
    const preview = queue.preview([first, second]);
    assert.throws(
      () =>
        queue.enqueue(
          [preview[0], { ...preview[1], fingerprint: 'stale' }],
          true,
        ),
      /变化/,
    );
    assert.equal(queue.list().length, 0);
    rmSync(join(first.folder, '01_before.jpg'));
    queue.enqueue(preview, true);
    await queue.drain();
    assert.equal(queue.list()[0].archive.state, 'failed');
    assert.equal(queue.list()[1].archive.state, 'succeeded');
    assert.ok(existsSync(join(first.folder, 'original.mp4')));
    writeFileSync(join(first.folder, '01_before.jpg'), '01_before.jpg');
    queue.action(queue.list()[0].id, 'retry');
    await queue.drain();
    assert.equal(queue.list()[0].archive.state, 'succeeded');
  } finally {
    queue.stop();
    f.close();
  }
});
void test('version edits during archive abort cleanup; deletion persists to manual job and restart cannot recreate it', async () => {
  const f = fixture(),
    c = f.add('edit'),
    queue = new ManualArchiveQueue(f.index);
  try {
    const preview = queue.preview([c]);
    queue.enqueue(preview, true);
    const review = f.index.getReview(c.caseId)!;
    f.index.saveReview(c.caseId, review.revision, {
      ...review.draft,
      fields: { ...review.draft.fields, road: 'new road' },
    });
    await queue.drain();
    assert.equal(queue.list()[0].archive.state, 'failed');
    assert.ok(existsSync(join(c.folder, 'original.mp4')));
    f.index.saveReview(
      c.caseId,
      f.index.getReview(c.caseId)!.revision,
      review.draft,
    );
    queue.action(queue.list()[0].id, 'retry');
    await queue.drain();
    await deleteCaseArchive(f.index, c.caseId, c.exportId, true);
    assert.equal(queue.list()[0].archive.state, 'deleted');
    const restart = new ManualArchiveQueue(f.index);
    await restart.drain();
    restart.stop();
    assert.equal(
      (await getCaseArchive(f.index, c.caseId, c.exportId)).status,
      'none',
    );
    assert.throws(() => queue.action(queue.list()[0].id, 'retry'), /重试/);
  } finally {
    queue.stop();
    f.close();
  }
});
void test('archive verifies content before deleting copies and retains user edits and unknown files', async () => {
  const f = fixture(),
    c = f.add('retain'),
    queue = new ManualArchiveQueue(f.index);
  try {
    queue.enqueue(queue.preview([c]), true);
    writeFileSync(join(c.folder, 'notes.txt'), 'keep');
    await queue.drain();
    assert.equal(readFileSync(join(c.folder, 'notes.txt'), 'utf8'), 'keep');
    assert.equal(readFileSync(c.card, 'utf8'), 'original card photo');
    assert.equal(queue.list()[0].archive.state, 'succeeded');
  } finally {
    queue.stop();
    f.close();
  }
});
void test('serial durable local queue stops before database close and resumes interrupted work without credentials', async () => {
  const f = fixture(),
    cases = [f.add('resume1'), f.add('resume2')];
  let release!: () => void, start!: () => void;
  const gate = new Promise<void>((r) => {
      release = r;
    }),
    started = new Promise<void>((r) => {
      start = r;
    });
  const queue = new ManualArchiveQueue(f.index, async (_job, signal) => {
    start();
    await gate;
    signal.throwIfAborted();
    return { deletedBytes: 0, retained: [] };
  });
  queue.enqueue(queue.preview(cases), true);
  const running = queue.drain();
  await started;
  assert.deepEqual(
    queue.list().map((job) => job.archive.state),
    ['archiving', 'queued'],
  );
  queue.stop();
  f.index.close();
  release();
  await running;
  const reopened = new MediaIndex(join(f.root, 'index.sqlite')),
    resumed = new ManualArchiveQueue(reopened);
  try {
    await resumed.drain();
    assert.ok(resumed.list().every((job) => job.archive.state === 'succeeded'));
    assert.equal(reopened.listAutomaticSubmissions().length, 0);
  } finally {
    resumed.stop();
    reopened.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('manual retry repairs a legacy report in the archive and cleans only the previously confirmed export', async () => {
  const f = fixture(), c = f.add('legacy-report');
  const queued = new ManualArchiveQueue(f.index, async () => { throw Error('材料缺失：举报信息.txt；原导出已保留。'); });
  let resumed: ManualArchiveQueue | undefined;
  try {
    const originalMetadata = JSON.parse(readFileSync(join(c.folder, 'metadata.json'), 'utf8'));
    const metadata = {
      ...originalMetadata,
      schemaVersion: 1,
      event: {
        time: '2026-09-01T00:00:01Z', plate: '粤BOLD01', road: '导出时的旧道路',
        violationType: '导出时的已确认行为',
        confirmation: { humanConfirmed: true, evidenceFramesConfirmed: true },
      },
      upload: {file:'upload.mp4',sha256:createHash('sha256').update('upload.mp4').digest('hex'),actualSizeBytes:10},
    };
    writeFileSync(join(c.folder, 'metadata.json'), JSON.stringify(metadata));
    rmSync(join(c.folder, '举报信息.txt'));
    const [job] = queued.enqueue(queued.preview([c]), true);
    await queued.drain(); queued.stop();
    resumed = new ManualArchiveQueue(f.index);
    resumed.action(job.id, 'retry');
    await resumed.drain();
    assert.equal(resumed.list()[0].archive.state, 'succeeded');
    assert.match(resumed.list()[0].archive.message, /已补齐旧版举报信息/);
    const archived = await getCaseArchive(f.index, c.caseId, c.exportId);
    const info = readFileSync(join(archived.directory!, `versions/${c.exportId}/举报信息.txt`), 'utf8');
    assert.match(info, /导出时的旧道路/);
    assert.doesNotMatch(info, /旧案件路/);
    assert.equal(existsSync(join(c.folder, 'original.mp4')), false);
    assert.equal(readFileSync(c.card, 'utf8'), 'original card photo');
    assert.equal(f.index.getReview(c.caseId)!.draft.fields.road, '旧案件路');
  } finally { queued.stop(); resumed?.stop(); f.close(); }
});
