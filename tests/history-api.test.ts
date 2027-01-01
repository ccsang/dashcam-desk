import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';

import { caseHistoryDetail, listCaseHistory } from '../lib/history/store.ts';
import { MAX_HISTORY_PREVIEW_BYTES, openHistoryPreview } from '../lib/history/preview.ts';
import { scanMediaDirectory } from '../lib/scanner/media-scanner.ts';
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

void test('scanMediaDirectory caches offline photo previews asynchronously and rejects symlinks and oversized files', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'history-async-cache-')));
  const mediaDir = join(root, 'media');
  mkdirSync(mediaDir);
  const validBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const validPath = join(mediaDir, 'valid.jpg');
  writeFileSync(validPath, validBytes);

  const outsidePath = join(root, 'outside.jpg');
  writeFileSync(outsidePath, validBytes);
  const symlinkPath = join(mediaDir, 'linked.jpg');
  symlinkSync(outsidePath, symlinkPath);

  const oversizedPath = join(mediaDir, 'oversized.jpg');
  writeFileSync(oversizedPath, Buffer.from([0xff, 0xd8]));
  truncateSync(oversizedPath, MAX_HISTORY_PREVIEW_BYTES + 1);

  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    const scan = await scanMediaDirectory(index, mediaDir);
    assert.equal(scan.counts.skippedSymlinks, 1);
    const validFile = scan.files.find((file) => file.name === 'valid.jpg');
    const oversizedFile = scan.files.find((file) => file.name === 'oversized.jpg');
    assert.ok(validFile);
    assert.ok(oversizedFile);

    // Source bytes match the cached offline preview even after removing the source photo.
    rmSync(validPath);
    const cached = await openHistoryPreview(index, validFile.id, 'thumbnail');
    assert.deepEqual(await readFile(cached.path), validBytes);

    // Oversized photo must not have a cached thumbnail preview.
    const oversizedHistory = index.getHistoryCase(oversizedFile.id);
    assert.ok(oversizedHistory);
    assert.equal(oversizedHistory.previews.length, 0);

    // Direct cacheHistoryPhotoAsync also rejects symlinks (e.g. if a source is replaced by a symlink).
    const swapPath = join(mediaDir, 'swap.jpg');
    writeFileSync(swapPath, validBytes);
    const swapStat = statSync(swapPath);
    const swapFile = index.upsertMediaFile({
      path: swapPath,
      rootPath: mediaDir,
      relativePath: 'swap.jpg',
      name: 'swap.jpg',
      extension: 'jpg',
      kind: 'photo',
      mimeType: 'image/jpeg',
      size: swapStat.size,
      mtimeMs: swapStat.mtimeMs,
      scanId: scan.scanId,
    }, { cachePhoto: false }).file;
    rmSync(swapPath);
    symlinkSync(outsidePath, swapPath);
    await index.cacheHistoryPhotoAsync(swapFile);
    assert.equal(index.getHistoryCase(swapFile.id)?.previews.length, 0);

    // No leftover temporary files remain in the preview cache directory.
    const previewDir = join(root, '.history-previews');
    const entries = readdirSync(previewDir);
    assert.equal(entries.some((name) => name.endsWith('.tmp')), false);

    // Closing the index before cacheHistoryPhotoAsync exits cleanly without throwing.
    index.close();
    await index.cacheHistoryPhotoAsync(validFile.id);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});

void test('scanMediaDirectory keeps event loop timer gaps low during cold photo preview caching', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'history-cold-scan-loop-')));
  const mediaDir = join(root, 'media');
  mkdirSync(mediaDir);
  const payload = Buffer.alloc(4 * 1024 * 1024, 0xcd);
  payload[0] = 0xff;
  payload[1] = 0xd8;
  payload[payload.length - 2] = 0xff;
  payload[payload.length - 1] = 0xd9;
  const photoCount = 12;
  for (let i = 0; i < photoCount; i += 1) {
    writeFileSync(join(mediaDir, `photo_${String(i).padStart(2, '0')}.jpg`), payload);
  }

  const index = new MediaIndex(join(root, 'index.sqlite'));
  try {
    let ticks = 0;
    let maxGapMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const gap = now - lastTick;
      if (gap > maxGapMs) maxGapMs = gap;
      lastTick = now;
      ticks += 1;
    }, 10);

    let scan;
    try {
      scan = await scanMediaDirectory(index, mediaDir);
    } finally {
      clearInterval(timer);
    }

    assert.equal(scan.files.length, photoCount);
    assert.ok(ticks > 0, `Expected event loop timer ticks during cold scan, got ${ticks}`);
    assert.ok(maxGapMs < 250, `Expected low event loop timer gap during cold scan, got ${maxGapMs.toFixed(1)} ms`);

    const first = scan.files[0];
    rmSync(first.path);
    const cached = await openHistoryPreview(index, first.id, 'thumbnail');
    assert.equal((await readFile(cached.path)).equals(payload), true);
  } finally {
    index.close();
    rmSync(root, { recursive: true, force: true });
  }
});
