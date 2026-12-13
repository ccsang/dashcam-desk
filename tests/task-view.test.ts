import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskViews, taskCounts, filterTasks, caseTaskViews, caseTaskCounts } from '../lib/tasks/task-view.ts';
import type { SubmissionJob } from '../lib/submission/types.ts';
import type { ManualArchiveJob } from '../lib/history/archive-queue.ts';
const remote = (
  id: string,
  extra: Partial<SubmissionJob> = {},
): SubmissionJob => ({
  id,
  caseId: `case-${id}`,
  exportId: 'export',
  fingerprint: 'source',
  action: 'sync',
  state: 'succeeded',
  plate: '粤B·12345',
  eventTime: '2026-10-29T00:01:02Z',
  type: 99,
  createdAt: '2026-10-29T00:00:00Z',
  updatedAt: '2026-10-29T00:02:00Z',
  message: '审核未通过：原图不清晰',
  progress: 100,
  ...extra,
});
const local = (
  id: string,
  extra: Partial<ManualArchiveJob> = {},
): ManualArchiveJob => ({
  id,
  batchId: 'batch',
  caseId: `case-${id}`,
  exportId: 'export',
  fingerprint: 'source',
  plate: '粤B·12345',
  eventTime: '2026-10-29T00:01:02Z',
  createdAt: '2026-10-29T00:00:00Z',
  updatedAt: '2026-10-29T00:03:00Z',
  archive: { state: 'failed', message: '材料缺失，原导出保留' },
  ...extra,
});

void test('mixed task rows retain queue identity and keep successful sync distinct from failed archive work', () => {
  const submission = remote('same', {
      archive: { state: 'failed', message: '归档失败' },
    }),
    manual = local('same');
  const rows = taskViews([submission], [manual]);
  assert.equal(
    new Set(rows.map((row) => row.key)).size,
    3,
    'identical IDs in different queues never share a row key',
  );
  assert.deepEqual(taskCounts(rows), {
    all: 3,
    running: 0,
    attention: 2,
    finished: 1,
  });
  const main = rows.find((row) => row.source === 'submission')!;
  assert.equal(
    main.group,
    'finished',
    'a rejected platform verdict is still a completed sync',
  );
  assert.equal(main.job, submission);
  assert.equal(
    rows.find((row) => row.source === 'manual-archive')!.job,
    manual,
  );
  assert.equal(
    rows.find((row) => row.source === 'submission-archive')!.job,
    submission,
  );
});
void test('intervention precedes running work and completed history, with stable time ordering', () => {
  const rows = taskViews(
    [
      remote('done', { updatedAt: '2026-10-29T10:00:00Z' }),
      remote('login', { state: 'auth_required' }),
      remote('working', { state: 'uploading', action: 'submit' }),
      remote('uncertain', { state: 'uncertain', action: 'submit' }),
    ],
    [
      local('queued', {
        archive: { state: 'queued', message: '等待归档' },
        updatedAt: '2026-10-29T00:01:00Z',
      }),
    ],
  );
  assert.deepEqual(
    rows.map((row) => row.job.id),
    ['login', 'uncertain', 'working', 'queued', 'done'],
  );
  assert.deepEqual(taskCounts(rows), {
    all: 5,
    running: 2,
    attention: 2,
    finished: 1,
  });
  assert.equal(rows.find((row) => row.job.id === 'login')!.status, '等待登录');
});
void test('search and filters cover manual archives and receipts without changing source jobs', () => {
  const jobs = [remote('remote', { receipt: '3564758' })],
    archives = [
      local('local', {
        archive: { state: 'succeeded', message: '已补齐旧版举报信息' },
      }),
    ];
  const before = JSON.stringify({ jobs, archives });
  const rows = taskViews(jobs, archives);
  assert.equal(filterTasks(rows, 'all', 'all', '粤B12345').length, 2);
  assert.equal(
    filterTasks(rows, 'finished', 'archive', '补齐旧版')[0].source,
    'manual-archive',
  );
  assert.equal(filterTasks(rows, 'all', 'sync', '3564758')[0].job.id, 'remote');
  assert.equal(filterTasks(rows, 'running', 'archive', '').length, 0);
  assert.equal(JSON.stringify({ jobs, archives }), before);
});

void test('case view combines kinds, uses newer outcomes and preserves older actions in history', () => {
  const rows = taskViews([
    remote('old', {caseId:'case-one', action:'submit', state:'failed', updatedAt:'2026-10-29T01:00:00Z'}),
    remote('new', {caseId:'case-one', action:'submit', state:'succeeded', updatedAt:'2026-10-29T02:00:00Z'}),
    remote('sync', {caseId:'case-one', action:'sync', state:'succeeded', result:'rejected', updatedAt:'2026-10-29T03:00:00Z'}),
  ], [local('archive', {caseId:'case-one'})]);
  const [item] = caseTaskViews(rows);
  assert.equal(item.current.submit?.job.id, 'new');
  assert.equal(item.current.sync?.job.id, 'sync');
  assert.equal(item.current.archive?.job.id, 'archive');
  assert.equal(item.history[0].job.id, 'old');
  assert.equal(item.group, 'attention');
  assert.deepEqual(caseTaskCounts([item]), {all:1,running:0,attention:1,finished:0});
});

void test('a sync for an older export is not presented as the current submission result', () => {
  const rows = taskViews([
    remote('submit-new', {caseId:'same', action:'submit', exportId:'v2', createdAt:'2026-10-30T00:00:00Z'}),
    remote('sync-old', {caseId:'same', action:'sync', exportId:'v1', result:'approved', updatedAt:'2026-10-31T00:00:00Z'}),
  ], []);
  const [item] = caseTaskViews(rows);
  assert.equal(item.current.submit?.job.exportId, 'v2');
  assert.equal(item.current.sync, undefined);
  assert.equal(item.history[0].job.exportId, 'v1');
});
