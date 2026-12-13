import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  linkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MediaIndex } from '../lib/storage/media-index.ts';
import {
  buildStatistics,
  durationStatistic,
  normalizedRoad,
  shanghaiMonth,
  statisticsCaseIds,
  type StatisticsRecord,
} from '../lib/statistics/model.ts';
import {
  measureStatisticsStorage,
  readStatisticsUsage,
} from '../lib/statistics/server.ts';

const record = (
  caseId: string,
  changes: Partial<StatisticsRecord> = {},
): StatisticsRecord => ({
  caseId,
  eventId: caseId,
  plate: '粤B·HG8595',
  road: '南光高速公路（K20）',
  violationCode: '1117',
  violationType: '违反禁止标线',
  eventTime: '2026-09-30T15:00:00Z',
  submittedAt: '2026-09-30T16:00:00Z',
  latestSubmittedAt: '2026-09-30T16:00:00Z',
  result: null,
  resultObservedAt: null,
  ...changes,
});
void test('reports are unique cases, Shanghai months use submission not incident time, pending is excluded from approval denominator', () => {
  const cases = [
    record('a', { result: 'approved' }),
    record('a', { result: 'approved' }),
    record('b', { result: 'rejected' }),
    record('c'),
    record('unsubmitted', { submittedAt: null }),
    record('old', { submittedAt: '2026-09-30T15:59:59Z' }),
  ];
  const stats = buildStatistics(cases, '2026-10');
  assert.equal(stats.total, 3);
  assert.equal(stats.approved, 1);
  assert.equal(stats.rejected, 1);
  assert.equal(stats.pending, 1);
  assert.equal(stats.approvalRate, 0.5);
  assert.equal(stats.previousTotal, 1);
  assert.equal(stats.violations[0].count, 3);
  assert.equal(shanghaiMonth('2026-09-30T16:00:00Z'), '2026-10');
  assert.equal(shanghaiMonth('2026-10-01 00:00:00'), '2026-10');
  assert.equal(shanghaiMonth('broken'), null);
  assert.throws(() => buildStatistics(cases, '2026-13'), /月份/);
  assert.equal(buildStatistics([record('pending')], 'all').approvalRate, null);
});
void test('real violation codes stay separate from platform other; highway segments and plate punctuation merge for drilldown', () => {
  const cases = [
    record('a'),
    record('b', {
      plate: '粤B HG8595',
      road: '南光高速K30',
      violationCode: '89370',
      violationType: '违法停车',
    }),
    record('c', { plate: 'VF 2359', road: '北环大道' }),
    record('d', { plate: 'VF2359', road: '北环大道' }),
    record('e', { plate: '未知' }),
  ];
  const stats = buildStatistics(cases, 'all');
  assert.equal(stats.violations.length, 2);
  assert.equal(stats.roads.find((r) => r.key === '南光高速')?.count, 3);
  assert.equal(stats.repeatedVehicles.length, 2);
  assert.equal(stats.unidentifiedPlates, 1);
  assert.deepEqual(
    statisticsCaseIds(cases, {
      dimension: 'plate',
      key: 'VF2359',
      month: 'all',
    }),
    ['c', 'd'],
  );
  assert.deepEqual(
    statisticsCaseIds(cases, {
      dimension: 'violation',
      key: '89370',
      month: '2026-10',
    }),
    ['b'],
  );
  assert.deepEqual(
    statisticsCaseIds(cases, {
      dimension: 'road',
      key: '北环大道',
      month: '2026-09',
    }),
    [],
  );
  assert.equal(
    statisticsCaseIds(cases, {
      dimension: 'outcome',
      key: 'all',
      month: '2026-10',
    }).length,
    5,
  );
  assert.deepEqual(
    statisticsCaseIds([record('unsubmitted', { submittedAt: null })], {
      dimension: 'case',
      key: 'unsubmitted',
      month: 'all',
    }),
    ['unsubmitted'],
  );
  assert.equal(
    normalizedRoad('广东省深圳市南山区南光高速公路（匝道）'),
    '南光高速',
  );
  const aliases = [
    record('old-name', { violationCode: '', violationType: '变道不打灯' }),
    record('new-code', {
      violationCode: '81001',
      violationType: '变更车道不按规定使用转向灯',
    }),
  ];
  assert.equal(buildStatistics(aliases, 'all').violations.length, 1);
  assert.deepEqual(
    statisticsCaseIds(aliases, {
      dimension: 'violation',
      key: '81001',
      month: 'all',
    }),
    ['old-name', 'new-code'],
  );
});
void test('duration samples ignore missing and reversed timestamps, sync jobs, and untracked QA telemetry', () => {
  const stats = buildStatistics(
    [
      record('a', {
        result: 'approved',
        resultObservedAt: '2026-10-02T00:00:00+08:00',
      }),
      record('b', {
        result: 'approved',
        resultObservedAt: '2026-09-30T15:00:00Z',
      }),
    ],
    '2026-10',
    [
      {
        name: 'review_active',
        eventId: 'a',
        sessionId: 's1',
        receivedAt: '2026-10-01T00:00:00+08:00',
        durationMs: 15_000,
      },
      {
        name: 'review_active',
        eventId: 'a',
        sessionId: 's2',
        receivedAt: '2026-10-01T00:00:00+08:00',
        durationMs: 10_000,
      },
      {
        name: 'review_active',
        eventId: 'QA',
        sessionId: 'qa',
        receivedAt: '2026-10-01T00:00:00+08:00',
        durationMs: 15_000,
      },
      {
        name: 'export_complete',
        eventId: 'a',
        sessionId: 's1',
        receivedAt: '2026-10-01T00:00:00+08:00',
        durationMs: 2000,
      },
    ],
    [
      {
        action: 'submit',
        state: 'succeeded',
        createdAt: '2026-10-01T00:00:00+08:00',
        submittedAt: '2026-10-01T00:01:00+08:00',
      },
      {
        action: 'sync',
        state: 'succeeded',
        createdAt: '2026-10-01T00:00:00+08:00',
        submittedAt: '2026-10-01T00:01:00+08:00',
      },
      {
        action: 'submit',
        state: 'failed',
        createdAt: '2026-10-01T00:00:00+08:00',
      },
    ],
  );
  assert.deepEqual(stats.efficiency.review, {
    medianMs: 25_000,
    p90Ms: 25_000,
    samples: 1,
  });
  assert.equal(stats.efficiency.result.samples, 1);
  assert.equal(stats.efficiency.result.medianMs, 86400_000);
  assert.equal(stats.efficiency.submission.samples, 1);
  assert.equal(stats.efficiency.failedSubmissions, 1);
  assert.deepEqual(durationStatistic([20, NaN, -1, 10]), {
    medianMs: 15,
    p90Ms: 20,
    samples: 2,
  });
});
void test('monthly summary includes explicit zero months and current audit cohort, with empty values rather than invented results', () => {
  const stats = buildStatistics(
    [],
    '2026-10',
    [],
    [],
    0,
    new Date('2026-10-10T00:00:00Z'),
  );
  assert.equal(stats.trend.length, 12);
  assert.equal(stats.trend[0].month, '2025-11');
  assert.ok(stats.trend.every((r) => r.count === 0));
  assert.match(stats.summary, /共举报 0 起/);
  assert.match(stats.summary, /暂无结果/);
  assert.match(stats.summary, /当前已同步结果/);
  assert.equal(stats.efficiency.analysis.medianMs, null);
});

void test('atlas joint flows preserve unique selected cases, aliases, unknown categories and month boundaries', () => {
  const input = [
    record('a'),
    record('a'),
    record('b', {
      violationCode: '',
      violationType: '压实线',
      road: '南光高速K30',
    }),
    record('c', { road: '', violationType: '', violationCode: '' }),
    record('old', { submittedAt: '2026-09-01T00:00:00Z' }),
    record('draft', { submittedAt: null }),
  ];
  const report = buildStatistics(input, '2026-10');
  assert.equal(
    report.roadFlows.reduce((sum, link) => sum + link.count, 0),
    report.total,
  );
  assert.equal(
    report.roadFlows.find(
      (link) => link.road === '南光高速' && link.violation === '1117',
    )?.count,
    2,
  );
  assert.equal(
    report.roadFlows.find((link) => link.road === '未记录道路')?.violation,
    '未记录类型',
  );
  assert.deepEqual(buildStatistics([], 'all').roadFlows, []);
});
void test('vehicle tracks preserve actual separate events, omit unparseable time from plotting without losing the event', () => {
  const report = buildStatistics(
    [
      record('a'),
      record('b', { eventTime: 'broken', plate: '粤B HG8595' }),
      record('c', { plate: '未知' }),
    ],
    'all',
  );
  assert.equal(report.vehicleEpisodes.length, 2);
  assert.deepEqual(report.vehicleEpisodes.map((e) => e.caseId).sort(), [
    'a',
    'b',
  ]);
  assert.equal(
    report.vehicleEpisodes.find((e) => e.caseId === 'b')?.eventTime,
    null,
  );
  assert.equal(
    report.vehicleEpisodes.find((e) => e.caseId === 'a')?.road,
    '南光高速',
  );
  assert.deepEqual(buildStatistics([], 'all').vehicleEpisodes, []);
});

function fixture() {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), 'evidence-statistics-')),
  );
  const index = new MediaIndex(join(root, 'index.sqlite'));
  const db = new DatabaseSync(index.databasePath);
  function add(id: string) {
    db.prepare(
      `INSERT INTO case_history(case_id,event_id,first_seen_at_ms,last_seen_at_ms,updated_at_ms,summary_json) VALUES(?,?,0,0,0,?)`,
    ).run(
      id,
      id,
      JSON.stringify({
        fields: {
          plate: '粤B·HG8595',
          road: '南光高速',
          violationType: '压实线',
          violationCode: '1117',
        },
      }),
    );
  }
  return {
    root,
    index,
    db,
    add,
    close() {
      db.close();
      index.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
void test('compact database statistics retain first report month, bind result to latest submission version and do not count an uncommitted receipt', () => {
  const f = fixture();
  try {
    f.add('a');
    f.add('b');
    const insert = f.db.prepare(
      `INSERT INTO submission_records VALUES(?,?,?,?,?,?,NULL)`,
    );
    insert.run(
      's1',
      'a',
      'export1',
      '在线平台',
      '2026-09-30T15:59:00Z',
      '2026-09-30T15:59:00Z',
    );
    insert.run(
      's2',
      'a',
      'export2',
      '在线平台',
      '2026-10-01T00:00:00Z',
      '2026-10-01T00:00:00Z',
    );
    insert.run(
      'draft-receipt',
      'b',
      null,
      '在线平台',
      null,
      '2026-10-01T00:00:00Z',
    );
    f.db
      .prepare('INSERT INTO case_platform VALUES(?,?,?,?,?)')
      .run('a', 'export1', 'approved', '', '2026-10-02T00:00:00Z');
    let records = f.index.statisticsRecords();
    assert.equal(buildStatistics(records, '2026-09').total, 1);
    assert.equal(buildStatistics(records, '2026-10').total, 0);
    assert.equal(records.find((r) => r.caseId === 'a')?.result, null);
    assert.equal(records.find((r) => r.caseId === 'b')?.submittedAt, null);
    f.db
      .prepare("UPDATE case_platform SET export_id='export2' WHERE case_id='a'")
      .run();
    f.db
      .prepare('INSERT INTO platform_result_history VALUES(?,?,?,?,?,?)')
      .run('result1', 'a', 'export2', 'approved', '', '2026-10-02T00:00:00Z');
    f.db
      .prepare('INSERT INTO platform_result_history VALUES(?,?,?,?,?,?)')
      .run('result2', 'a', 'export2', 'approved', '', '2026-10-03T00:00:00Z');
    records = f.index.statisticsRecords();
    assert.equal(
      records.find((r) => r.caseId === 'a')?.resultObservedAt,
      '2026-10-02T00:00:00Z',
    );
    assert.equal(buildStatistics(records, 'all').approved, 1);
    assert.equal(f.index.listHistoryCases({ caseIds: ['a'] }).total, 1);
    assert.equal(f.index.listHistoryCases({ caseIds: [] }).total, 0);
  } finally {
    f.close();
  }
});
void test('storage measures registered export copies and managed archives, skips links and deduplicates hardlinks without touching source media', async () => {
  const f = fixture();
  const previousMediaCache = process.env.LOCAL_MEDIA_CACHE_DIR;
  const previousOcrCache = process.env.LOCAL_OCR_CACHE_DIR;
  try {
    f.add('a');
    const source = join(f.root, 'source.mp4');
    writeFileSync(source, 'original');
    const exported = join(f.root, 'export1');
    mkdirSync(exported);
    writeFileSync(
      join(exported, 'metadata.json'),
      JSON.stringify({ caseId: 'export1' }),
    );
    writeFileSync(join(exported, 'upload.mp4'), 'upload');
    linkSync(join(exported, 'upload.mp4'), join(exported, 'hardlink.mp4'));
    symlinkSync(source, join(exported, 'source-link.mp4'));
    mkdirSync(join(f.root, 'archives'));
    writeFileSync(join(f.root, 'archives', 'case.zip'), 'zip');
    const cache = join(f.root, 'cache');
    mkdirSync(cache);
    writeFileSync(join(cache, 'ocr.json'), '{}');
    process.env.LOCAL_MEDIA_CACHE_DIR = cache;
    process.env.LOCAL_OCR_CACHE_DIR = cache;
    f.db
      .prepare('INSERT INTO event_reviews VALUES(?,1,?,?,?,?)')
      .run(
        'a',
        '2026-10-10T00:00:00Z',
        '{}',
        'unreviewed',
        JSON.stringify([{ caseId: 'export1', casePath: exported }]),
      );
    const result = await measureStatisticsStorage(f.index);
    assert.equal(
      result.categories[0].bytes,
      Buffer.byteLength(JSON.stringify({ caseId: 'export1' })) + 6,
    );
    assert.equal(result.categories[1].bytes, 3);
    assert.equal(result.cases[0].bytes, result.categories[0].bytes);
    assert.equal(result.skipped, 1);
    assert.equal(readFileSync(source, 'utf8'), 'original');
    assert.ok(!JSON.stringify(result).includes(f.root));
  } finally {
    if (previousMediaCache === undefined)
      delete process.env.LOCAL_MEDIA_CACHE_DIR;
    else process.env.LOCAL_MEDIA_CACHE_DIR = previousMediaCache;
    if (previousOcrCache === undefined) delete process.env.LOCAL_OCR_CACHE_DIR;
    else process.env.LOCAL_OCR_CACHE_DIR = previousOcrCache;
    f.close();
  }
});
void test('efficiency reader excludes development sessions and reports corrupt lines, without failing report counts', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'statistics-usage-')));
  try {
    writeFileSync(join(root, 'excluded-sessions.json'), JSON.stringify(['qa']));
    const line = (sessionId: string) =>
      JSON.stringify({
        name: 'export_complete',
        eventId: 'a',
        sessionId,
        durationMs: 2000,
        receivedAt: '2026-10-10T00:00:00Z',
      });
    writeFileSync(
      join(root, '2026-10-10.jsonl'),
      `${line('qa')}\n${line('real')}\ncorrupt\n`,
    );
    const usage = await readStatisticsUsage(root);
    assert.equal(usage.samples.length, 1);
    assert.equal(usage.samples[0].sessionId, 'real');
    assert.equal(usage.warnings, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
