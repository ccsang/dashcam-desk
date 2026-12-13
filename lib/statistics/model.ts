import { violationOptions } from '../ui/violation-options.ts';
import {buildUsageReport} from '../telemetry/report.ts';
import type {UsageEvent} from '../telemetry/schema.ts';

export interface StatisticsRecord {
  caseId: string;
  eventId: string;
  plate: string;
  road: string;
  violationType: string;
  violationCode: string;
  eventTime: string | null;
  submittedAt: string | null;
  latestSubmittedAt: string | null;
  result: 'approved' | 'rejected' | null;
  resultObservedAt: string | null;
}
export type StatisticsDimension =
  | 'violation'
  | 'road'
  | 'plate'
  | 'outcome'
  | 'case';
export interface StatisticsFilter {
  dimension: StatisticsDimension;
  key: string;
  month: string;
  label: string;
}
export interface StatisticsGroup {
  key: string;
  label: string;
  count: number;
  approved: number;
  rejected: number;
  pending: number;
  firstEventTime: string | null;
  lastEventTime: string | null;
}
export interface DurationStatistic {
  medianMs: number | null;
  p90Ms: number | null;
  samples: number;
}
export interface UsageSample extends UsageEvent {
  receivedAt: string;
  durationMs?: number;
}
export interface StatisticsResponse {
  generatedAt: string;
  month: string;
  months: string[];
  total: number;
  approved: number;
  rejected: number;
  pending: number;
  approvalRate: number | null;
  previousTotal: number | null;
  violations: StatisticsGroup[];
  roads: StatisticsGroup[];
  repeatedVehicles: StatisticsGroup[];
  roadFlows: { road: string; violation: string; count: number }[];
  vehicleEpisodes: {
    caseId: string;
    plate: string;
    road: string;
    violation: string;
    eventTime: string | null;
    result: StatisticsRecord['result'];
  }[];
  unidentifiedPlates: number;
  trend: { month: string; count: number }[];
  efficiency: {
    review: DurationStatistic;
    analysis: DurationStatistic;
    export: DurationStatistic;
    submission: DurationStatistic;
    result: DurationStatistic;
    activeMs: number;
    analysisFailures: number;
    exportFailures: number;
    failedSubmissions: number;
    waitingAuthentication: number;
    telemetryWarnings: number;
    baseline?:Pick<ReturnType<typeof buildUsageReport>,'summary'|'operations'|'cacheCounts'>;
  };
  summary: string;
}
export interface StorageStatistics {
  measuredAt: string;
  categories: { key: string; label: string; bytes: number; files: number }[];
  totalBytes: number;
  skipped: number;
  missingExports: number;
  cases: { caseId: string; plate: string; bytes: number; approved: boolean }[];
}

export function shanghaiMonth(time: string | null | undefined): string | null {
  if (!time) return null;
  // Legacy local timestamps without an offset are Shanghai wall-clock times.
  const instant = Date.parse(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(time)
      ? time
      : `${time.replace(' ', 'T')}+08:00`,
  );
  return Number.isFinite(instant)
    ? new Date(instant + 8 * 3600_000).toISOString().slice(0, 7)
    : null;
}
export function validStatisticsMonth(month: string): boolean {
  return month === 'all' || /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(month);
}
export function normalizedPlate(plate: string): string {
  const value = plate.toUpperCase().replace(/[\s·•.．-]/g, '');
  return value &&
    !/未知|待确认|未识别|无法|不清|无车牌/.test(value) &&
    /\d/.test(value)
    ? value
    : '';
}
export function normalizedRoad(road: string): string {
  const value = road
    .trim()
    .replace(/\s+/g, '')
    .replace(/高速公路/g, '高速');
  // Preserve ordinary road names; merge highway segments without losing the saved location.
  const highway = value
    .split(/[（(，,；;]|附近|靠近/)[0]
    .replace(/^.*(?:省|市|区)/, '')
    .match(/^(?:[GS]\d+[-/]?)?([\u4e00-\u9fff]{2,8}高速)/i);
  return highway?.[1] ?? value ?? '';
}
export function groupKey(
  record: StatisticsRecord,
  dimension: StatisticsDimension,
): string {
  if (dimension === 'case') return record.caseId;
  if (dimension === 'plate') return normalizedPlate(record.plate);
  if (dimension === 'road') return normalizedRoad(record.road) || '未记录道路';
  if (dimension === 'outcome') return record.result ?? 'pending';
  const code = record.violationCode.trim().toUpperCase();
  if (code) return code;
  const name = record.violationType.trim().replace(/\s+/g, '');
  // Display-only aliases for our existing shortlist; never infer a code for submission.
  const aliases: Record<string, string> = {
    变道不打灯: '81001',
    变道未打转向灯: '81001',
    压实线: '1117',
    违反禁止标线: '1117',
    占应急车道: '86371',
    占用应急车道: '86371',
    占用导流线: '81030',
    占用导流线行驶: '81030',
  };
  return (
    aliases[name] ??
    violationOptions
      .find((v) => v.name === name && v.code)
      ?.code.toUpperCase() ??
    (name || '未记录类型')
  );
}
export function statisticsCaseIds(
  records: StatisticsRecord[],
  filter: Omit<StatisticsFilter, 'label'>,
): string[] {
  if (filter.dimension === 'case')
    return records.filter((r) => r.caseId === filter.key).map((r) => r.caseId);
  return [
    ...new Set(
      records
        .filter(
          (r) =>
            shanghaiMonth(r.submittedAt) &&
            (filter.month === 'all' ||
              shanghaiMonth(r.submittedAt) === filter.month) &&
            ((filter.dimension === 'outcome' && filter.key === 'all') ||
              groupKey(r, filter.dimension) === filter.key),
        )
        .map((r) => r.caseId),
    ),
  ];
}
function groups(
  records: StatisticsRecord[],
  dimension: StatisticsDimension,
): StatisticsGroup[] {
  const result = new Map<string, StatisticsGroup>();
  for (const record of records) {
    const key = groupKey(record, dimension);
    if (!key && dimension === 'plate') continue;
    const knownViolation =
      dimension === 'violation'
        ? violationOptions.find((v) => v.code.toUpperCase() === key)
        : undefined;
    const label = knownViolation
      ? `${key} · ${knownViolation.name}`
      : dimension === 'violation' && record.violationCode.trim()
        ? `${key} · ${record.violationType.trim() || '未记录名称'}`
        : key;
    const group = result.get(key) ?? {
      key,
      label,
      count: 0,
      approved: 0,
      rejected: 0,
      pending: 0,
      firstEventTime: null,
      lastEventTime: null,
    };
    group.count++;
    group[record.result ?? 'pending']++;
    if (record.eventTime && Number.isFinite(Date.parse(record.eventTime))) {
      if (
        !group.firstEventTime ||
        Date.parse(record.eventTime) < Date.parse(group.firstEventTime)
      )
        group.firstEventTime = record.eventTime;
      if (
        !group.lastEventTime ||
        Date.parse(record.eventTime) > Date.parse(group.lastEventTime)
      )
        group.lastEventTime = record.eventTime;
    }
    result.set(key, group);
  }
  return [...result.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'),
  );
}
export function durationStatistic(values: number[]): DurationStatistic {
  const sorted = values
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  const n = sorted.length;
  return {
    medianMs: n
      ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.ceil((n - 1) / 2)]) / 2
      : null,
    p90Ms: n ? sorted[Math.ceil(n * 0.9) - 1] : null,
    samples: n,
  };
}
function elapsed(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const value = Date.parse(to) - Date.parse(from);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
export function previousMonth(month: string): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
}
export function buildStatistics(
  input: StatisticsRecord[],
  month: string,
  usage: UsageSample[] = [],
  jobs: {
    action: string;
    state: string;
    createdAt: string;
    submittedAt?: string;
  }[] = [],
  telemetryWarnings = 0,
  now = new Date(),
): StatisticsResponse {
  if (!validStatisticsMonth(month)) throw new Error('统计月份无效。');
  const records = [...new Map(input.map((r) => [r.caseId, r])).values()];
  const submitted = records.filter(
    (r) => r.submittedAt && shanghaiMonth(r.submittedAt),
  );
  const selected = submitted.filter(
    (r) => month === 'all' || shanghaiMonth(r.submittedAt) === month,
  );
  const approved = selected.filter((r) => r.result === 'approved').length;
  const rejected = selected.filter((r) => r.result === 'rejected').length;
  const approvalRate =
    approved + rejected ? approved / (approved + rejected) : null;
  const usageInPeriod = usage.filter(
    (s) => month === 'all' || shanghaiMonth(s.receivedAt) === month,
  );
  const eventIds = new Set(records.map((r) => r.eventId));
  const active = new Map<string, number>();
  for (const sample of usageInPeriod) {
    if (
      sample.name === 'review_active' &&
      eventIds.has(sample.eventId) &&
      Number.isFinite(sample.durationMs) &&
      sample.durationMs! >= 0 &&
      sample.durationMs! <= 15_000
    )
      active.set(
        sample.eventId,
        (active.get(sample.eventId) ?? 0) + sample.durationMs!,
      );
  }
  const sampleTimes = (name: string) =>
    usageInPeriod
      .filter((s) => s.name === name && eventIds.has(s.eventId))
      .map((s) => s.durationMs ?? NaN);
  const submittedJobs = jobs.filter(
    (j) =>
      j.action === 'submit' &&
      (month === 'all' || shanghaiMonth(j.createdAt) === month),
  );
  const violations = groups(selected, 'violation');
  const roads = groups(selected, 'road');
  const repeatedVehicles = groups(selected, 'plate').filter(
    (g) => g.count >= 2,
  );
  const repeatedPlateKeys = new Set(repeatedVehicles.map((g) => g.key));
  const endMonth = month === 'all' ? shanghaiMonth(now.toISOString())! : month;
  const calendar: string[] = [endMonth];
  for (let i = 1; i < 12; i++) calendar.push(previousMonth(calendar[i - 1]));
  const months = [
    ...new Set([
      shanghaiMonth(now.toISOString())!,
      ...calendar,
      ...submitted.map((r) => shanghaiMonth(r.submittedAt)!),
      ...usage
        .map((s) => shanghaiMonth(s.receivedAt))
        .filter((v): v is string => Boolean(v)),
    ]),
  ]
    .sort()
    .reverse();
  const trend = [...calendar].reverse().map((m) => ({
    month: m,
    count: submitted.filter((r) => shanghaiMonth(r.submittedAt) === m).length,
  }));
  const title =
    month === 'all'
      ? '全部时间'
      : `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
  const summary = [
    `${title}举报小结`,
    `共举报 ${selected.length} 起，审核通过 ${approved} 起，未通过 ${rejected} 起，待审核 ${selected.length - approved - rejected} 起。`,
    `已出结果的通过率：${approvalRate === null ? '暂无结果' : `${(approvalRate * 100).toFixed(1)}%`}。`,
    `主要违法类型：${
      violations
        .slice(0, 3)
        .map((g) => `${g.label}（${g.count} 起）`)
        .join('、') || '暂无记录'
    }。`,
    `主要道路：${
      roads
        .slice(0, 3)
        .map((g) => `${g.label}（${g.count} 起）`)
        .join('、') || '暂无记录'
    }。`,
    `重复出现的车辆：${repeatedVehicles.length} 辆（按车牌归并，可能包含同次事件的多条案件）。`,
    '口径：本地已记录提交的案件，按首次举报时间归属月份，缺失时采用登记时间；审核结果为当前已同步结果。',
  ].join('\n');
  return {
    generatedAt: now.toISOString(),
    month,
    months,
    total: selected.length,
    approved,
    rejected,
    pending: selected.length - approved - rejected,
    approvalRate,
    previousTotal:
      month === 'all'
        ? null
        : submitted.filter(
            (r) => shanghaiMonth(r.submittedAt) === previousMonth(month),
          ).length,
    violations,
    roads,
    repeatedVehicles,
    roadFlows: [
      ...selected
        .reduce((links, r) => {
          const road = groupKey(r, 'road');
          const violation = groupKey(r, 'violation');
          const key = JSON.stringify([road, violation]);
          const link = links.get(key) ?? { road, violation, count: 0 };
          link.count++;
          links.set(key, link);
          return links;
        }, new Map<string, { road: string; violation: string; count: number }>())
        .values(),
    ],
    vehicleEpisodes: selected
      .filter((r) => repeatedPlateKeys.has(normalizedPlate(r.plate)))
      .map((r) => ({
        caseId: r.caseId,
        plate: normalizedPlate(r.plate),
        road: groupKey(r, 'road'),
        violation: groupKey(r, 'violation'),
        eventTime:
          r.eventTime && Number.isFinite(Date.parse(r.eventTime))
            ? r.eventTime
            : null,
        result: r.result,
      })),
    unidentifiedPlates: selected.filter((r) => !normalizedPlate(r.plate))
      .length,
    trend,
    efficiency: {
      review: durationStatistic([...active.values()]),
      activeMs: [...active.values()].reduce((sum, n) => sum + n, 0),
      analysis: durationStatistic(sampleTimes('analysis_complete')),
      export: durationStatistic(sampleTimes('export_complete')),
      submission: durationStatistic(
        submittedJobs
          .filter((j) => j.state === 'succeeded')
          .map((j) => elapsed(j.createdAt, j.submittedAt ?? null) ?? NaN),
      ),
      result: durationStatistic(
        selected.map(
          (r) => elapsed(r.latestSubmittedAt, r.resultObservedAt) ?? NaN,
        ),
      ),
      analysisFailures: usageInPeriod.filter(
        (s) => eventIds.has(s.eventId) && s.name === 'analysis_failed',
      ).length,
      exportFailures: usageInPeriod.filter(
        (s) => eventIds.has(s.eventId) && s.name === 'export_failed',
      ).length,
      failedSubmissions: submittedJobs.filter((j) =>
        ['failed', 'uncertain'].includes(j.state),
      ).length,
      waitingAuthentication: submittedJobs.filter(
        (j) => j.state === 'auth_required',
      ).length,
      telemetryWarnings,
      baseline:(()=>{const {summary,operations,cacheCounts}=buildUsageReport(usageInPeriod.filter(s=>eventIds.has(s.eventId)));return {summary,operations,cacheCounts};})(),
    },
    summary,
  };
}
