import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import {
  MAX_SUBMISSION_ATTACHMENT_BYTES,
  openSubmissionAttachment,
  persistSubmissionAttachment,
  submissionStorageRoot,
} from '../lib/history/submissions.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function createCase(index: MediaIndex, root: string) {
  const scanId = index.beginScan(root);
  const photoPath = join(root, 'event.jpg');
  const photo = index.upsertMediaFile({
    path: photoPath,
    rootPath: root,
    relativePath: 'event.jpg',
    name: 'event.jpg',
    extension: 'jpg',
    kind: 'photo',
    mimeType: 'image/jpeg',
    size: 1,
    mtimeMs: 1,
    scanId,
  }).file;
  const video = index.upsertMediaFile({
    path: join(root, 'video.mp4'),
    rootPath: root,
    relativePath: 'video.mp4',
    name: 'video.mp4',
    extension: 'mp4',
    kind: 'video',
    mimeType: 'video/mp4',
    size: 1,
    mtimeMs: 1,
    scanId,
  }).file;
  index.setMediaMetadata(video.id, { capturedAt: '2026-09-15T00:00:00.000Z', durationMs: 60_000 });
  const draft = {
    sourceKey: index.reviewSourceKey(photo.id, video.id, 5),
    videoId: video.id,
    videoStartTime: '2026-09-15T00:00:00.000Z',
    videoDurationSeconds: 60,
    originalPhotoTime: '2026-09-15T00:00:05.000Z',
    timeOffsetSeconds: 5,
    eventTime: '2026-09-15T00:00:05.000Z',
    fields: { plate: '', road: '', direction: '', nearbyIntersection: '', violationType: '', violationCode: '' },
    dirty: {},
    analysis: null,
    status: 'unreviewed' as const,
  };
  index.saveReview(photo.id, 0, draft);
  index.recordReviewExport(photo.id, 1, { caseId: 'export-1', casePath: join(root, 'export-1') });
  return { caseId: photo.id, exportId: 'export-1' };
}

void test('submission attachments are durable, export-bound, atomic, and hash-deduplicated', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-submission-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const { caseId, exportId } = createCase(index, root);
    const submission = index.createSubmissionRecord(
      caseId,
      { exportId, platform: '在线平台', submittedAt: null, note: '已手工提交' },
      { markSubmitted: false },
    );
    assert.equal(index.getHistoryCase(caseId)?.submission.status, 'not_submitted');

    const first = await persistSubmissionAttachment(index, caseId, submission.submissionId, {
      kind: 'submission_screenshot',
      mimeType: 'image/png',
      body: ONE_BY_ONE_PNG,
    });
    assert.equal(first.deduplicated, false);
    assert.equal(first.attachment.byteSize, ONE_BY_ONE_PNG.byteLength);
    assert.equal(first.attachment.localPath.startsWith(join(submissionStorageRoot(index), caseId, submission.submissionId)), true);
    assert.deepEqual(readFileSync(first.attachment.localPath), ONE_BY_ONE_PNG);

    const duplicate = await persistSubmissionAttachment(index, caseId, submission.submissionId, {
      kind: 'submission_screenshot',
      mimeType: 'image/png',
      body: ONE_BY_ONE_PNG,
    });
    assert.equal(duplicate.deduplicated, true);
    assert.equal(duplicate.attachment.attachmentId, first.attachment.attachmentId);
    assert.equal(index.getSubmissionRecord(caseId, submission.submissionId)?.attachments.length, 1);

    const opened = await openSubmissionAttachment(index, caseId, submission.submissionId, first.attachment.attachmentId);
    assert.equal(opened.file.contentHash, first.attachment.contentHash);
    assert.deepEqual(readFileSync(opened.file.path), ONE_BY_ONE_PNG);

    index.setCaseSubmission(caseId, { submitted: true, note: submission.note });
    assert.equal(index.getHistoryCase(caseId)?.submission.status, 'submitted');

    index.close();
    const reopened = new MediaIndex(join(root, 'index.sqlite'));
    try {
      const saved = reopened.getSubmissionRecord(caseId, submission.submissionId);
      assert.equal(saved?.exportId, exportId);
      assert.equal(saved?.attachments.length, 1);
      assert.equal((await openSubmissionAttachment(reopened, caseId, submission.submissionId, first.attachment.attachmentId)).file.sizeBytes, ONE_BY_ONE_PNG.byteLength);
    } finally {
      reopened.close();
    }
  } finally {
    if (index.databasePath) index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('invalid images and oversized bodies leave no durable submission projection or temporary file', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-submission-invalid-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const { caseId, exportId } = createCase(index, root);
    const submission = index.createSubmissionRecord(caseId, { exportId }, { markSubmitted: false });
    await assert.rejects(
      persistSubmissionAttachment(index, caseId, submission.submissionId, {
        kind: 'submission_screenshot',
        mimeType: 'image/png',
        body: Buffer.from('this is not a png'),
      }),
      error => error instanceof Error && 'code' in error && error.code === 'invalid_image',
    );
    assert.equal(index.getHistoryCase(caseId)?.submission.status, 'not_submitted');
    const directory = join(submissionStorageRoot(index), caseId, submission.submissionId);
    assert.ok(existsSync(directory));
    assert.deepEqual(readdirSync(directory), []);

    const oversized = Buffer.alloc(MAX_SUBMISSION_ATTACHMENT_BYTES + 1, 0);
    await assert.rejects(
      persistSubmissionAttachment(index, caseId, submission.submissionId, {
        kind: 'submission_screenshot',
        mimeType: 'image/png',
        body: oversized,
      }),
      error => error instanceof Error && 'code' in error && error.code === 'attachment_too_large',
    );
    assert.deepEqual(readdirSync(directory), []);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('reading a changed credential refuses the path instead of serving tampered bytes', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-submission-tamper-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const { caseId, exportId } = createCase(index, root);
    const submission = index.createSubmissionRecord(caseId, { exportId }, { markSubmitted: false });
    const saved = await persistSubmissionAttachment(index, caseId, submission.submissionId, {
      kind: 'submission_screenshot',
      mimeType: 'image/png',
      body: ONE_BY_ONE_PNG,
    });
    writeFileSync(saved.attachment.localPath, Buffer.concat([ONE_BY_ONE_PNG, Buffer.from('tampered')]));
    await assert.rejects(
      openSubmissionAttachment(index, caseId, submission.submissionId, saved.attachment.attachmentId),
      error => error instanceof Error && 'code' in error && error.code === 'attachment_changed',
    );
    assert.equal(statSync(saved.attachment.localPath).isFile(), true);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('migration backfills old submitted projections without guessing an export version', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-submission-migration-')));
  const databasePath = join(root, 'index.sqlite');
  let index = new MediaIndex(databasePath);
  try {
    const { caseId } = createCase(index, root);
    index.setCaseSubmission(caseId, { submitted: true, note: '旧客户端标记' });
    index.close();

    // Simulate a v3 database so the normal MediaIndex constructor exercises the
    // production migration and its pre-migration backup path.
    const legacy = new DatabaseSync(databasePath);
    legacy.exec('DROP TABLE submission_attachments; DROP TABLE submission_records; PRAGMA user_version=3;');
    legacy.close();

    index = new MediaIndex(databasePath);
    const records = index.listSubmissionRecords(caseId);
    assert.equal(records.length, 1);
    assert.equal(records[0].platform, 'unknown');
    assert.equal(records[0].exportId, null);
    assert.equal(records[0].note, '旧客户端标记');
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('v5 migration repairs plate search and preserves extra historical summary fields', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-summary-repair-')));
  const path = join(root, 'index.sqlite');
  let index = new MediaIndex(path);
  try {
    const {caseId} = createCase(index,root);
    const review = index.getReview(caseId)!;
    index.saveReview(caseId,review.revision,{...review.draft,fields:{...review.draft.fields,plate:'粤B·TEST01'}});
    index.close();
    const old = new DatabaseSync(path);
    old.prepare('UPDATE case_history SET summary_json=? WHERE case_id=?').run(JSON.stringify({size:10,custom:'keep'}),caseId);
    old.exec('PRAGMA user_version=4'); old.close();
    index = new MediaIndex(path);
    assert.equal(index.listHistoryCases({search:'TEST01'}).total,1);
    assert.equal(index.getHistoryCase(caseId)?.summary.custom,'keep');
    const migrated=index.getHistoryCase(caseId);assert.ok(migrated);
    assert.equal((migrated.summary.fields as {plate:string}).plate,'粤B·TEST01');
    index.close(); index=new MediaIndex(path);
    assert.equal(index.listHistoryCases({search:'TEST01'}).total,1);
  } finally { index.close(); rmSync(root,{recursive:true,force:true}); }
});
