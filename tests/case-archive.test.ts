import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  symlinkSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { MediaIndex } from '../lib/storage/media-index.ts';
import {
  archiveCaseExport,
  getCaseArchive,
  openCaseArchive,
  archivedExportFile,
  deleteCaseArchive,
} from '../lib/history/archive.ts';
import { persistSubmissionAttachment } from '../lib/history/submissions.ts';
import { changeArchiveSettings, cleanupExpiredArchives } from '../lib/storage/archive-settings.ts';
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
  index.setMediaMetadata(video.id, {
    capturedAt: '2026-09-15T00:00:00.000Z',
    durationMs: 60_000,
  });
  const draft = {
    sourceKey: index.reviewSourceKey(photo.id, video.id, 5),
    videoId: video.id,
    videoStartTime: '2026-09-15T00:00:00.000Z',
    videoDurationSeconds: 60,
    originalPhotoTime: '2026-09-15T00:00:05.000Z',
    timeOffsetSeconds: 5,
    eventTime: '2026-09-15T00:00:05.000Z',
    fields: {
      plate: '',
      road: '',
      direction: '',
      nearbyIntersection: '',
      violationType: '',
      violationCode: '',
    },
    dirty: {},
    analysis: null,
    status: 'unreviewed' as const,
  };
  index.saveReview(photo.id, 0, draft);
  index.recordReviewExport(photo.id, 1, {
    caseId: 'export-1',
    casePath: join(root, 'export-1'),
  });
  assert.equal(index.listHistoryCases({ status: 'exported' }).total, 1);
  assert.equal(index.listHistoryCases({ status: 'awaiting_export' }).total, 0);
  return { caseId: photo.id, exportId: 'export-1' };
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'case-archive-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const ids = createCase(index, root);
  const exported = join(root, 'export-1');
  mkdirSync(exported);
  for (const name of [
    'upload.mp4',
    '01_before.jpg',
    '02_during.jpg',
    '03_after.jpg',
    '举报信息.txt',
    'metadata.json',
  ])
    writeFileSync(join(exported, name), name);
  writeFileSync(join(exported, 'whole-card.mp4'), 'must not copy');
  return { root, index, exported, ...ids };
}
void test('archive freezes exact export and credentials, stays usable offline, and keeps version manifest', async () => {
  const f = fixture();
  try {
    const submission = f.index.createSubmissionRecord(f.caseId, {
      exportId: f.exportId,
    });
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    await persistSubmissionAttachment(
      f.index,
      f.caseId,
      submission.submissionId,
      { kind: 'submission_screenshot', mimeType: 'image/png', body: image },
    );
    const results = await Promise.all([
      archiveCaseExport(f.index, f.caseId, f.exportId),
      archiveCaseExport(f.index, f.caseId, f.exportId),
    ]);
    assert.equal(results[0].directory, results[1].directory);
    assert.equal(results[0].status, 'ready');
    assert.equal(
      readFileSync(
        await archivedExportFile(f.index, f.caseId, f.exportId, 'upload.mp4'),
        'utf8',
      ),
      'upload.mp4',
    );
    await assert.rejects(
      archivedExportFile(f.index, f.caseId, f.exportId, '../private'),
      /不支持/,
    );
    assert.equal(results[0].manifest?.files.length, 7);
    const listing = execFileSync('unzip', ['-Z1', results[0].zipPath!], {
      encoding: 'utf8',
    });
    assert.match(listing, /versions\/export-1\/upload.mp4/);
    assert.match(listing, /submissions/);
    const bytes = readFileSync(results[0].zipPath!);
    let cursor = 0,
      unicodeEntries = 0;
    while (
      (cursor = bytes.indexOf(
        Buffer.from([0x50, 0x4b, 0x01, 0x02]),
        cursor,
      )) !== -1
    ) {
      const length = bytes.readUInt16LE(cursor + 28);
      const name = bytes
        .subarray(cursor + 46, cursor + 46 + length)
        .toString('utf8');
      if (name.includes('举报信息')) {
        assert.ok(bytes.readUInt16LE(cursor + 8) & 0x800);
        unicodeEntries++;
      }
      cursor += 46 + length;
    }
    assert.equal(unicodeEntries, 1);
    assert.doesNotMatch(listing, /whole-card/);
    rmSync(f.exported, { recursive: true });
    rmSync(join(f.root, 'submissions'), { recursive: true });
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
    const rebuilt = await archiveCaseExport(f.index, f.caseId, f.exportId);
    assert.equal(rebuilt.status, 'ready');
    assert.equal(
      readFileSync(
        join(rebuilt.directory!, 'versions/export-1/举报信息.txt'),
        'utf8',
      ),
      '举报信息.txt',
    );
    assert.ok(
      (await openCaseArchive(f.index, f.caseId, f.exportId)).sizeBytes > 0,
    );
    writeFileSync(rebuilt.zipPath!, 'tampered');
    await assert.rejects(
      openCaseArchive(f.index, f.caseId, f.exportId),
      /缺失文件/,
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('missing files and symlinks never create a complete archive or read outside export', async () => {
  const f = fixture();
  try {
    rmSync(join(f.exported, '01_before.jpg'));
    symlinkSync(
      join(f.root, 'index.sqlite'),
      join(f.exported, '01_before.jpg'),
    );
    const result = await archiveCaseExport(f.index, f.caseId, f.exportId);
    assert.equal(result.status, 'incomplete');
    assert.deepEqual(result.missing, ['versions/export-1/01_before.jpg']);
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'none',
    );
    assert.throws(
      () => archiveCaseExport(f.index, f.caseId, '../escape'),
      /无效/,
    );
    assert.throws(
      () => archiveCaseExport(f.index, f.caseId, 'other-export'),
      /不存在/,
    );
    await assert.rejects(openCaseArchive(f.index, f.caseId, f.exportId));
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('real export IDs with date and Chinese plate remain valid single directory names', async () => {
  const f = fixture();
  try {
    const exportId = '2026-09-15_沪A12345_中山路_a1b2c3d4';
    f.index.recordReviewExport(f.caseId, 1, {
      caseId: exportId,
      casePath: f.exported,
    });
    const result = await archiveCaseExport(f.index, f.caseId, exportId);
    assert.equal(result.status, 'ready');
    assert.equal(result.manifest?.exportId, exportId);
    assert.equal(
      readFileSync(
        join(result.directory!, 'versions', exportId, '举报信息.txt'),
        'utf8',
      ),
      '举报信息.txt',
    );
    assert.ok(
      (await openCaseArchive(f.index, f.caseId, exportId)).sizeBytes > 0,
    );
    for (const invalid of [
      '..',
      '.',
      '../包',
      '包/版本',
      '包\\版本',
      '包\0版本',
    ]) {
      assert.throws(
        () => archiveCaseExport(f.index, f.caseId, invalid),
        /无效/,
      );
    }
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('offline history reads verified archive assets and refuses tampered archive content', async () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.exported, 'metadata.json'),
      JSON.stringify({ caseId: f.exportId }),
    );
    await archiveCaseExport(f.index, f.caseId, f.exportId);
    rmSync(f.exported, { recursive: true });
    const { openExportEvidence, openExportMetadata } =
      await import('../lib/history/preview.ts');
    const { openReviewedUpload } =
      await import('../lib/export/upload-review.ts');
    assert.deepEqual(await openExportMetadata(f.index, f.caseId, f.exportId), {
      caseId: f.exportId,
    });
    const image = await openExportEvidence(
      f.index,
      f.caseId,
      f.exportId,
      'during',
    );
    assert.equal(readFileSync(image.path, 'utf8'), '02_during.jpg');
    const video = await openReviewedUpload(f.index, f.caseId, f.exportId);
    try {
      assert.equal(video.info.size, 10);
    } finally {
      await video.handle.close();
    }
    writeFileSync(image.path, 'tampered');
    await assert.rejects(
      openExportEvidence(f.index, f.caseId, f.exportId, 'during'),
      /校验失败/,
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('approved archived exports release generated copies, retain edits/original card and remain playable', async () => {
  const f = fixture();
  try {
    const { createHash } = await import('node:crypto');
    const { cleanupArchivedExport, resolveExportDirectory } =
      await import('../lib/history/archive.ts');
    const original = 'full exported original';
    const hash = createHash('sha256').update(original).digest('hex');
    writeFileSync(join(f.exported, 'original.mp4'), original);
    writeFileSync(join(f.exported, 'source.sha256'), `${hash}  original.mp4\n`);
    writeFileSync(
      join(f.exported, 'metadata.json'),
      JSON.stringify({
        caseId: f.exportId,
        source: {
          files: [
            { file: 'original.mp4', sha256: hash, sizeBytes: original.length },
          ],
        },
      }),
    );
    await assert.rejects(
      cleanupArchivedExport(f.index, f.caseId, f.exportId),
      /审核通过/,
    );
    const get = f.index.getHistoryCase.bind(f.index);
    f.index.getHistoryCase = (id) => {
      const row = get(id);
      return row ? { ...row, workflowState: 'approved' } : null;
    };
    await assert.rejects(
      cleanupArchivedExport(f.index, f.caseId, f.exportId),
      /保存完整/,
    );
    const archived = await archiveCaseExport(f.index, f.caseId, f.exportId);
    assert.equal(
      (await archiveCaseExport(f.index, f.caseId, f.exportId)).directory,
      archived.directory,
      'unchanged archives do not create duplicate generations',
    );
    writeFileSync(join(f.exported, '03_after.jpg'), 'user edit');
    const result = await cleanupArchivedExport(f.index, f.caseId, f.exportId);
    assert.ok(result.deletedBytes > original.length);
    assert.deepEqual(result.retained, ['03_after.jpg']);
    assert.equal(
      readFileSync(join(f.exported, '03_after.jpg'), 'utf8'),
      'user edit',
    );
    assert.equal(
      readFileSync(join(f.exported, 'whole-card.mp4'), 'utf8'),
      'must not copy',
    );
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
    assert.equal(
      readFileSync(
        await archivedExportFile(f.index, f.caseId, f.exportId, 'upload.mp4'),
        'utf8',
      ),
      'upload.mp4',
    );
    assert.equal(
      await resolveExportDirectory(f.index, f.exported),
      join(archived.directory!, 'versions', f.exportId),
    );
    await assert.rejects(resolveExportDirectory(f.index, f.root), /已记录/);
    assert.equal(
      (await cleanupArchivedExport(f.index, f.caseId, f.exportId)).deletedBytes,
      0,
    );
    writeFileSync(archived.zipPath!, 'tampered');
    await assert.rejects(
      cleanupArchivedExport(f.index, f.caseId, f.exportId),
      /保存完整/,
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('automatic material-only archive stays playable without a duplicate ZIP and can later save a ZIP', async () => {
  const f = fixture();
  try {
    const archived = await archiveCaseExport(f.index, f.caseId, f.exportId, {
      materialOnly: true,
    });
    assert.equal(archived.status, 'ready');
    assert.equal(archived.zipPath, null);
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
    assert.equal(
      readFileSync(
        await archivedExportFile(f.index, f.caseId, f.exportId, 'upload.mp4'),
        'utf8',
      ),
      'upload.mp4',
    );
    rmSync(f.exported, { recursive: true });
    assert.ok(
      (await openCaseArchive(f.index, f.caseId, f.exportId)).sizeBytes > 0,
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('material-only migration removes verified duplicate ZIP, but never cleans rejected exports without consent', async () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.exported, 'metadata.json'),
      JSON.stringify({ caseId: f.exportId }),
    );
    const full = await archiveCaseExport(f.index, f.caseId, f.exportId);
    const { existsSync } = await import('node:fs');
    assert.ok(existsSync(full.zipPath!));
    const migrated = await archiveCaseExport(f.index, f.caseId, f.exportId, {
      materialOnly: true,
    });
    assert.equal(migrated.directory, full.directory);
    assert.equal(migrated.zipPath, null);
    assert.equal(existsSync(full.zipPath!), false);
    const original = f.index.getHistoryCase.bind(f.index);
    f.index.getHistoryCase = (id) => {
      const row = original(id);
      return row ? { ...row, workflowState: 'rejected' } : null;
    };
    const { cleanupArchivedExport } = await import('../lib/history/archive.ts');
    await assert.rejects(
      cleanupArchivedExport(f.index, f.caseId, f.exportId),
      /审核通过|确认/,
    );
    assert.ok(
      (
        await cleanupArchivedExport(f.index, f.caseId, f.exportId, {
          allowRejected: true,
        })
      ).deletedBytes > 0,
    );
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

void test('explicit archive deletion removes all generations but preserves case, receipts and original exports', async () => {
  const f = fixture();
  try {
    const record = f.index.createSubmissionRecord(f.caseId, {
      exportId: f.exportId,
    });
    const receiptImage = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const receipt = await persistSubmissionAttachment(
      f.index,
      f.caseId,
      record.submissionId,
      {
        kind: 'submission_screenshot',
        mimeType: 'image/png',
        body: receiptImage,
      },
    );
    const first = await archiveCaseExport(f.index, f.caseId, f.exportId);
    f.index.createSubmissionRecord(f.caseId, { exportId: f.exportId });
    const second = await archiveCaseExport(f.index, f.caseId, f.exportId);
    assert.notEqual(first.directory, second.directory);
    await assert.rejects(
      deleteCaseArchive(f.index, f.caseId, f.exportId, false),
      /确认/,
    );
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
    const result = await deleteCaseArchive(f.index, f.caseId, f.exportId, true);
    assert.ok(result.deletedBytes > 0);
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'none',
    );
    assert.ok(f.index.getHistoryCase(f.caseId));
    assert.ok(
      f.index
        .listSubmissionRecords(f.caseId, f.exportId)
        .some((r) => r.submissionId === record.submissionId),
    );
    const { openSubmissionAttachment } =
      await import('../lib/history/submissions.ts');
    const retainedReceipt = await openSubmissionAttachment(
      f.index,
      f.caseId,
      record.submissionId,
      receipt.attachment.attachmentId,
    );
    assert.deepEqual(readFileSync(retainedReceipt.file.path), receiptImage);
    assert.equal(
      readFileSync(join(f.exported, 'upload.mp4'), 'utf8'),
      'upload.mp4',
    );
    const { existsSync } = await import('node:fs');
    assert.equal(existsSync(first.directory!), false);
    assert.equal(existsSync(second.directory!), false);
    assert.equal(
      (await deleteCaseArchive(f.index, f.caseId, f.exportId, true))
        .deletedBytes,
      0,
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
void test('archive deletion refuses linked paths and concurrent archive writes', async () => {
  const f = fixture();
  try {
    const write = archiveCaseExport(f.index, f.caseId, f.exportId);
    await assert.rejects(
      deleteCaseArchive(f.index, f.caseId, f.exportId, true),
      /正在/,
    );
    const archive = await write;
    symlinkSync(f.exported, join(archive.directory!, 'foreign'));
    await assert.rejects(
      deleteCaseArchive(f.index, f.caseId, f.exportId, true),
      /链接/,
    );
    assert.equal(
      readFileSync(join(f.exported, 'upload.mp4'), 'utf8'),
      'upload.mp4',
    );
    assert.equal(
      (await getCaseArchive(f.index, f.caseId, f.exportId)).status,
      'ready',
    );
  } finally {
    f.index.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

function legacyReportMetadata(f: ReturnType<typeof fixture>) {
  return {
    schemaVersion: 1,
    caseId: f.exportId,
    event: {
      time: '2026-09-15T00:00:05.000Z',
      plate: '粤BOLD01',
      road: '历史导出路',
      direction: '东',
      violationType: '历史已确认行为',
      confirmation: { humanConfirmed: true, evidenceFramesConfirmed: true },
    },
    upload: {
      file: 'upload.mp4',
      sha256: createHash('sha256').update('upload.mp4').digest('hex'),
      actualSizeBytes: Buffer.byteLength('upload.mp4'),
      durationSeconds: 12,
      hasAudio: false,
    },
  };
}

void test('legacy report restores only inside the archive from its frozen metadata and survives offline rebuild', async () => {
  const f = fixture();
  try {
    rmSync(join(f.exported, '举报信息.txt'));
    const metadata = legacyReportMetadata(f);
    metadata.event.plate = '粤BOLD01';
    writeFileSync(join(f.exported, 'metadata.json'), JSON.stringify(metadata));
    const before = readFileSync(join(f.exported, 'metadata.json'));
    const first = await archiveCaseExport(f.index, f.caseId, f.exportId, { materialOnly: true });
    assert.equal(first.status, 'ready');
    const report = first.manifest!.files.find(file => file.path.endsWith('/举报信息.txt'))!;
    assert.deepEqual(report.restoredFrom, {
      path: `versions/${f.exportId}/metadata.json`,
      contentHash: createHash('sha256').update(before).digest('hex'),
      method: 'export-metadata-v1',
    });
    const text = readFileSync(join(first.directory!, report.path), 'utf8');
    assert.match(text, /粤BOLD01/);
    assert.match(text, /历史导出路/);
    assert.match(text, /根据历史导出清单恢复/);
    assert.equal(existsSync(join(f.exported, '举报信息.txt')), false, 'source export is not rewritten');
    assert.deepEqual(readFileSync(join(f.exported, 'metadata.json')), before);
    const submission = f.index.createSubmissionRecord(f.caseId, { exportId: f.exportId });
    assert.ok(submission.submissionId);
    rmSync(f.exported, { recursive: true });
    const second = await archiveCaseExport(f.index, f.caseId, f.exportId, { materialOnly: true });
    assert.equal(second.status, 'ready');
    assert.notEqual(second.directory, first.directory, 'changed receipt history creates a generation');
    assert.equal(readFileSync(join(second.directory!, report.path), 'utf8'), text);
    assert.deepEqual(second.manifest!.files.find(file => file.path === report.path)?.restoredFrom, report.restoredFrom);
  } finally { f.index.close(); rmSync(f.root, { recursive: true, force: true }); }
});

void test('report restoration rejects wrong versions, unconfirmed metadata, changed videos and missing evidence', async () => {
  for (const scenario of ['wrong-id', 'unconfirmed', 'wrong-hash', 'missing-metadata', 'missing-frame', 'report-link']) {
    const f = fixture();
    try {
      rmSync(join(f.exported, '举报信息.txt'));
      const metadata = legacyReportMetadata(f);
      if (scenario === 'wrong-id') metadata.caseId = 'another-export';
      if (scenario === 'unconfirmed') metadata.event.confirmation.humanConfirmed = false;
      if (scenario === 'wrong-hash') metadata.upload.sha256 = '0'.repeat(64);
      writeFileSync(join(f.exported, 'metadata.json'), JSON.stringify(metadata));
      if (scenario === 'missing-metadata') rmSync(join(f.exported, 'metadata.json'));
      if (scenario === 'missing-frame') rmSync(join(f.exported, '01_before.jpg'));
      if (scenario === 'report-link') symlinkSync(join(f.root, 'index.sqlite'), join(f.exported, '举报信息.txt'));
      const before = readFileSync(join(f.exported, 'upload.mp4'));
      const result = await archiveCaseExport(f.index, f.caseId, f.exportId, { materialOnly: true });
      assert.equal(result.status, 'incomplete', scenario);
      assert.equal((await getCaseArchive(f.index, f.caseId, f.exportId)).status, 'none', scenario);
      assert.deepEqual(readFileSync(join(f.exported, 'upload.mp4')), before, scenario);
    } finally { f.index.close(); rmSync(f.root, { recursive: true, force: true }); }
  }
});

void test('changing archive location without migration keeps historical archives accessible', async () => {
  const f = fixture();
  try {
    const archived = await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    const target = join(f.root,'new-archives'); mkdirSync(target);
    await changeArchiveSettings(f.index,target,false,30);
    const reopened = await getCaseArchive(f.index,f.caseId,f.exportId);
    assert.equal(reopened.status,'ready');
    assert.equal(reopened.directory,archived.directory);
    assert.equal(f.index.getPreference('archiveDirectory'),target);
    assert.equal(f.index.getPreference('archiveRetentionDays'),'30');
  } finally { f.index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

void test('archive migration preserves all generations and opens materials from the new location', async () => {
  const f = fixture();
  try {
    const archived = await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    const target = join(f.root,'new-archives'); mkdirSync(target);
    const result = await changeArchiveSettings(f.index,target,true,null);
    assert.deepEqual(result,{migrated:1,retained:0});
    const reopened = await getCaseArchive(f.index,f.caseId,f.exportId);
    assert.equal(reopened.status,'ready');
    assert.ok(reopened.directory?.startsWith(target+'/'));
    assert.equal(existsSync(archived.directory!),false);
    assert.equal(readFileSync(await archivedExportFile(f.index,f.caseId,f.exportId,'upload.mp4'),'utf8'),'upload.mp4');
  } finally { f.index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

void test('archive migration collision leaves the old archive and settings intact', async () => {
  const f = fixture();
  try {
    const archived = await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    const target = join(f.root,'new-archives'); mkdirSync(join(target,f.caseId,f.exportId),{recursive:true});
    await assert.rejects(changeArchiveSettings(f.index,target,true,30),/目标归档已存在/);
    assert.equal(f.index.getPreference('archiveDirectory'),null);
    assert.equal(f.index.getPreference('archiveRetentionDays'),null);
    assert.equal((await getCaseArchive(f.index,f.caseId,f.exportId)).directory,archived.directory);
  } finally { f.index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

void test('archive expiration uses archive creation time and keeps history and exported originals', async () => {
  const f = fixture();
  try {
    const archived = await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    f.index.setPreference('archiveRetentionDays','30');
    const time = Date.parse(archived.manifest!.archivedAt);
    await cleanupExpiredArchives(f.index,time+29*86400000);
    assert.equal((await getCaseArchive(f.index,f.caseId,f.exportId)).status,'ready');
    await cleanupExpiredArchives(f.index,time+31*86400000);
    assert.equal((await getCaseArchive(f.index,f.caseId,f.exportId)).status,'none');
    assert.ok(f.index.getReview(f.caseId));
    assert.ok(existsSync(join(f.exported,'upload.mp4')));
  } finally { f.index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

void test('new archives use the configured location and expiry preserves symlinked archive trees', async () => {
  const f = fixture();
  try {
    const target = join(f.root,'new-archives'); mkdirSync(target);
    await changeArchiveSettings(f.index,target,false,1);
    const archived = await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    assert.ok(archived.directory?.startsWith(target+'/'));
    symlinkSync(f.exported,join(archived.directory!,'foreign'));
    await cleanupExpiredArchives(f.index,Date.parse(archived.manifest!.archivedAt)+2*86400000);
    assert.equal(existsSync(join(f.exported,'upload.mp4')),true);
    assert.equal(existsSync(archived.directory!),true);
  } finally { f.index.close(); rmSync(f.root,{recursive:true,force:true}); }
});

void test('an archive left in an earlier location can later migrate into the current location', async () => {
  const f=fixture();
  try {
    await archiveCaseExport(f.index,f.caseId,f.exportId,{materialOnly:true});
    const old=join(f.root,'archives'), target=join(f.root,'new-archives');mkdirSync(target);
    await changeArchiveSettings(f.index,target,false,null);
    const progress:string[]=[];
    assert.deepEqual(await changeArchiveSettings(f.index,target,true,null,old,p=>progress.push(p.phase)),{migrated:1,retained:0});
    assert.ok((await getCaseArchive(f.index,f.caseId,f.exportId)).directory?.startsWith(target+'/'));
    assert.ok(progress.includes('复制文件'));assert.ok(progress.includes('校验副本'));
  } finally {f.index.close();rmSync(f.root,{recursive:true,force:true});}
});
