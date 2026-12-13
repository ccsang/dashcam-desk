import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

import { caseHistoryDetail, listCaseHistory } from '../lib/history/store.ts';
import { openHistoryPreview } from '../lib/history/preview.ts';
import { MediaIndex } from '../lib/storage/media-index.ts';

void test('history storage keeps an offline photo preview, inclusive date rows, and submission state', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'accidant-history-api-')));
  const photoPath = join(root, '20260906_000000.JPG');
  writeFileSync(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const scanId = index.beginScan(root);
    const info = statSync(photoPath);
    const photo = index.upsertMediaFile({
      path: photoPath,
      rootPath: root,
      relativePath: '20260906_000000.JPG',
      name: '20260906_000000.JPG',
      extension: 'jpg',
      kind: 'photo',
      mimeType: 'image/jpeg',
      size: info.size,
      mtimeMs: info.mtimeMs,
      scanId,
    }).file;
    index.setMediaMetadata(photo.id, { capturedAt: '2026-09-05T16:00:00.000Z', timestampSource: 'filename' });

    const listed = listCaseHistory(index, { from: '2026-09-06', to: '2026-09-06' });
    assert.equal(listed.items.length, 1);
    assert.match(listed.items[0].thumbnailUrl ?? '', /\/preview\/thumbnail$/u);

    // Remove the indexed source after the cache has been created. The durable
    // row remains readable and the cache remains bounded/authenticated.
    rmSync(photoPath);
    const cached = await openHistoryPreview(index, photo.id, 'thumbnail');
    const { readFile } = await import('node:fs/promises');
    assert.deepEqual(await readFile(cached.path), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const detail = caseHistoryDetail(index, photo.id, null);
    assert.ok(detail);
    assert.equal(detail.offline, true);
    assert.equal(detail.event, null);
    assert.equal(detail.case.sourceAvailable, true);

    const submission = index.setCaseSubmission(photo.id, { submitted: true, receipt: '交管-1' });
    assert.equal(submission.status, 'submitted');
    assert.equal(index.getHistoryCase(photo.id)?.submission.receipt, '交管-1');
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('history sorting uses chronological instants across pages with stable ties and unknown dates last', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'history-sort-')));
  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const scanId = index.beginScan(root);
    const ids: string[] = [];
    for(const [i,date] of ['2026-09-06T08:00:00+08:00','2026-09-06T01:00:00Z','2026-09-06T09:00:00+08:00',null].entries()) {
      const path=join(root,`photo-${i}.jpg`);writeFileSync(path,Buffer.from([0xff,0xd8,0xff,0xd9]));
      const media=index.upsertMediaFile({path,rootPath:root,relativePath:`photo-${i}.jpg`,name:`photo-${i}.jpg`,extension:'jpg',kind:'photo',mimeType:'image/jpeg',size:4,mtimeMs:statSync(path).mtimeMs,scanId}).file;
      if(date) index.setMediaMetadata(media.id,{capturedAt:date,timestampSource:'filename'});
      ids.push(media.id);
    }
    const asc=index.listHistoryCases({sort:'eventTime',direction:'asc'}).rows.map(r=>r.caseId);
    const desc=index.listHistoryCases({sort:'eventTime',direction:'desc'}).rows.map(r=>r.caseId);
    const ties=ids.slice(1,3).sort();
    assert.deepEqual(asc,[ids[0],...ties,ids[3]]);
    assert.deepEqual(desc,[...ties,ids[0],ids[3]]);
    assert.deepEqual([0,2].flatMap(offset=>index.listHistoryCases({sort:'eventTime',direction:'asc',limit:2,offset}).rows.map(r=>r.caseId)),asc);
    for(const sort of ['plate','road','violationType'] as const) assert.equal(index.listHistoryCases({sort}).rows.length,4);
  } finally {index.close();rmSync(root,{recursive:true,force:true});}
});
