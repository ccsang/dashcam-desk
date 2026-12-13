import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchReportBySubmissionTime,
  platformReportTime,
  submissionWindowFor,
} from '../lib/submission/report-match.ts';
import type { SubmissionJob } from '../lib/submission/types.ts';
const job: SubmissionJob = {
  id: 'sync',
  action: 'sync',
  state: 'syncing',
  caseId: 'case',
  exportId: 'export',
  fingerprint: 'fp',
  owner: 'owner',
  plate: '粤B12345',
  eventTime: '2026-10-20T00:00:00Z',
  type: 4,
  createdAt: '2026-10-29T04:00:00Z',
  updatedAt: '2026-10-29T04:00:00Z',
  message: '',
  progress: 0,
  submissionWindow: {
    startedAt: '2026-10-20T04:05:00Z',
    finishedAt: '2026-10-20T04:05:10Z',
    source: 'client-request',
  },
};

void test('platform report times use Shenzhen timezone and reject impossible or ambiguous input', () => {
  assert.equal(
    platformReportTime('2026-10-20 12:05:00')?.toISOString(),
    '2026-10-20T04:05:00.000Z',
  );
  assert.equal(
    platformReportTime('2026-10-20T04:05:00Z')?.toISOString(),
    '2026-10-20T04:05:00.000Z',
  );
  for (const bad of [
    '2026-02-30 12:00:00',
    '2026-10-20',
    '2026-10-20 25:00:00',
    '2026-10-20 12:05:00\u0000anything',
    123,
    null,
  ])
    assert.equal(platformReportTime(bad), null);
});

void test('only actual request windows or acknowledged original submits provide matching time', () => {
  const generic = {
    ...job,
    submissionWindow: undefined,
    submittedAt: '2026-10-29T04:00:00Z',
  };
  assert.equal(
    submissionWindowFor(generic),
    undefined,
    'synchronization time is never a submission reference',
  );
  assert.equal(
    submissionWindowFor({
      ...job,
      submissionWindow: {
        ...job.submissionWindow!,
        finishedAt: '2026-10-20T04:09:00Z',
      },
    }),
    undefined,
  );
  const original: SubmissionJob = {
    ...generic,
    id: 'original',
    action: 'submit',
    state: 'succeeded',
    syncAfterSubmit: true,
  };
  assert.equal(
    submissionWindowFor(generic, original)?.source,
    'legacy-client-ack',
  );
  assert.equal(
    submissionWindowFor(generic, { ...original, syncAfterSubmit: false }),
    undefined,
  );
  assert.equal(
    submissionWindowFor(generic, { ...original, owner: 'another-owner' }),
    undefined,
  );
  assert.equal(
    submissionWindowFor(generic, { ...original, fingerprint: 'other-version' }),
    undefined,
  );
});

void test('time rule can select an older rejected report and ignores newest or approved status', () => {
  const rows = [
    { id: 1, status: 4, report_time: '2026-10-20 12:05:02' },
    { id: 2, status: 3, report_time: '2026-10-20 13:00:00' },
  ];
  assert.equal(matchReportBySubmissionTime(rows, job)?.row.id, 1);
  assert.equal(
    matchReportBySubmissionTime([...rows].reverse(), job)?.row.id,
    1,
  );
  assert.equal(
    matchReportBySubmissionTime(
      [{ ...rows[0], report_time: '2026-10-20 12:35:00' }, rows[1]],
      job,
    ),
    undefined,
    'large clock differences must not be guessed',
  );
});

void test('nearby ties, missing rival times, and small distance advantages stay ambiguous', () => {
  const a = { id: 1, report_time: '2026-10-20 12:05:02' };
  for (const b of [
    { id: 2, report_time: '2026-10-20 12:05:20' },
    { id: 2, report_time: '2026-10-20 12:06:20' },
    { id: 2 },
    { id: 2, report_time: 'not-a-time' },
  ])
    assert.equal(matchReportBySubmissionTime([a, b], job), undefined);
});

void test('exact submitted location can distinguish close times but never override far times or an unknown rival location', () => {
  const located = {
    ...job,
    reportLocation: '深圳市南山区 合成测试路南行近测试路口',
  };
  const a = {
    id: 1,
    report_time: '2026-10-20 12:05:02',
    display_location: '深圳市南山区合成测试路南行近测试路口',
  };
  const b = {
    id: 2,
    report_time: '2026-10-20 12:05:03',
    location: '深圳市另一区合成路口',
  };
  assert.equal(
    matchReportBySubmissionTime([a, b], located)?.method,
    'submission-time-location',
  );
  assert.equal(
    matchReportBySubmissionTime([a, { ...b, location: undefined }], located),
    undefined,
  );
  assert.equal(
    matchReportBySubmissionTime(
      [{ ...a, report_time: '2026-10-20 13:00:00' }, b],
      located,
    ),
    undefined,
  );
});
