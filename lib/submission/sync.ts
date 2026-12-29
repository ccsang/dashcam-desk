import { formatSummaryTime } from '../export/case-summary.ts';
import type { PlatformTransportClient } from '../plugins/contracts.ts';
import {
  AmbiguousReportError,
  SubmissionError,
  type SubmissionJob,
  type ReportCandidate,
  type ReportMatchMethod,
} from './types.ts';
import {
  sameReportEvidence,
  reportEvidenceIdentity,
} from './report-evidence.ts';
import { platformPlateNumber } from './catalog.ts';
import {
  matchReportBySubmissionTime,
  platformReportTime,
  submissionWindowFor,
} from './report-match.ts';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SubmissionError('failed', '平台响应缺少预期字段。');
  return value as Record<string, unknown>;
}

export type ReportListFilter = '' | '0';
export const PENDING_LOOKUP_MAX_ROWS = 30;
const PAGE_SIZE = 10;
const LIST_PAGE_CONCURRENCY = 4;
const PENDING_LOOKUP_MAX_PAGES = Math.ceil(PENDING_LOOKUP_MAX_ROWS / PAGE_SIZE);

type PendingProbeResult =
  | { status: 'rows'; rows: Record<string, unknown>[] }
  | {
      status: 'aborted';
      reason: 'over-cap' | 'filter-ignored' | 'filter-rejected' | 'multiple-matches';
    };
export function sameReport(
  row: Record<string, unknown>,
  job: SubmissionJob,
): boolean {
  const plate = (value: unknown) =>
    typeof value === 'string' ? platformPlateNumber(value) : '';
  return (
    plate(row.car_num) === plate(job.plate) &&
    row.illegal_time === formatSummaryTime(job.eventTime) &&
    row.type === job.type
  );
}
export function reportId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
    return String(value);
  if (typeof value === 'string' && /^\d{1,24}$/.test(value)) return value;
}

function knownReceiptFor(job: SubmissionJob): string | undefined {
  return job.receipt?.trim() && job.receipt !== `${job.plate} · ${job.eventTime}`
    ? job.receipt
    : undefined;
}

export function canUsePendingLookup(job: SubmissionJob): boolean {
  if (job.remoteId || job.lookupRecoveryVersion) return false;
  if (knownReceiptFor(job)) return true;
  return Boolean(
    job.reportEvidence &&
    submissionWindowFor(job)?.source === 'client-request',
  );
}

const locationKey = (value: unknown) =>
  typeof value === 'string'
    ? value
        .normalize('NFKC')
        .replace(/[\s,，。；;、]/gu, '')
        .trim()
    : '';

function sameSessionAccount(
  row: Record<string, unknown>,
  session: PlatformTransportClient['session'],
): boolean {
  if (
    typeof row.id_card === 'string' &&
    row.id_card &&
    row.id_card !== session.id_card
  )
    return false;
  if (
    typeof row.wechat_unionid === 'string' &&
    row.wechat_unionid &&
    row.wechat_unionid !== session.wechat_unionid
  )
    return false;
  return true;
}

function locationMatchesOrUnknown(
  row: Record<string, unknown>,
  job: SubmissionJob,
): boolean {
  const expected = locationKey(job.reportLocation);
  const actual = locationKey(row.location ?? row.display_location);
  return !expected || !actual || expected === actual;
}

function withinSubmissionWindow(
  row: Record<string, unknown>,
  window: ReturnType<typeof submissionWindowFor>,
): boolean {
  if (!window || window.source !== 'client-request') return false;
  const start = platformReportTime(window.startedAt)!.getTime();
  const end = platformReportTime(window.finishedAt)!.getTime();
  const at = platformReportTime(row.report_time)?.getTime();
  return at !== undefined && Math.max(start - at, at - end, 0) <= 60_000;
}
/** Platform states confirmed against the mini-program by the user. */
export function reviewResult(
  status: unknown,
): 'approved' | 'rejected' | undefined {
  if (status === 3) return 'approved';
  if (status === 4) return 'rejected';
  return undefined;
}

function displayText(value: unknown, maximum = 300): string | undefined {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maximum)
    : undefined;
}

export function reportFailureReason(
  row: Record<string, unknown>,
): string | undefined {
  return reviewResult(row.status) === 'rejected'
    ? displayText(row.failure_reason, 500)
    : undefined;
}

export function reportReviewUpdate(row: Record<string, unknown>) {
  const remoteId = reportId(row.id);
  if (!remoteId) throw new SubmissionError('failed', '平台详情缺少编号。');
  const result = reviewResult(row.status);
  const failureReason = reportFailureReason(row);
  const receipt =
    typeof row.report_num === 'string' && row.report_num.length <= 300 && row.report_num.trim()
      ? row.report_num
      : remoteId;
  const remoteStatus = typeof row.status === 'number' ? row.status : undefined;
  const message = result === 'approved'
    ? '审核通过'
    : result === 'rejected'
      ? failureReason ? `审核未通过：${failureReason}` : '审核未通过（平台未提供原因）'
      : remoteStatus === 0
        ? '受理中'
        : `已提交，平台状态 ${remoteStatus ?? '未知'} 尚未验证，保留当前审核结果。`;
  return { remoteId, result, receipt, failureReason, remoteStatus, message };
}

function reportCandidate(row: Record<string, unknown>): ReportCandidate {
  return {
    id: reportId(row.id)!,
    receipt: displayText(row.report_num),
    reportedAt: displayText(row.report_time, 100),
    location: displayText(row.location ?? row.display_location, 500),
    status: typeof row.status === 'number' ? row.status : undefined,
    failureReason: reportFailureReason(row),
  };
}

/** One complete list per filter and read-only queue pass. Details are always fetched fresh. */
export class RemoteReportList {
  private session?: PlatformTransportClient['session'];
  private lists = new Map<ReportListFilter, Record<string, unknown>[]>();
  private pendingDisabled = false;

  private syncSession(session: PlatformTransportClient['session']) {
    if (this.session === session) return;
    this.session = session;
    this.lists.clear();
    this.pendingDisabled = false;
  }

  clear() {
    this.lists.clear();
  }

  has(client: PlatformTransportClient, status: ReportListFilter = ''): boolean {
    return this.session === client.session && this.lists.has(status);
  }

  canProbePending(client: PlatformTransportClient, job: SubmissionJob): boolean {
    if (this.session === client.session) {
      if (this.lists.has('') || this.pendingDisabled) return false;
    }
    return canUsePendingLookup(job);
  }

  disablePendingProbe(client: PlatformTransportClient) {
    this.syncSession(client.session);
    this.pendingDisabled = true;
  }

  async read(
    client: PlatformTransportClient,
    onProgress?: (read: number, total: number) => void,
    status: ReportListFilter = '',
  ) {
    this.syncSession(client.session);
    const cached = this.lists.get(status);
    if (cached) return cached;
    const rows = await readRemoteReports(client, onProgress, status);
    // Partial, ambiguous pagination and failed requests never become a cache.
    this.lists.set(status, rows);
    return rows;
  }

  async probePending(
    client: PlatformTransportClient,
    job: SubmissionJob,
    onProgress?: (read: number, total: number) => void,
  ): Promise<PendingProbeResult> {
    this.syncSession(client.session);
    const cached = this.lists.get('0');
    if (cached) return { status: 'rows', rows: cached };
    const probe = await probePendingReports(client, job, onProgress);
    if (probe.status === 'rows') this.lists.set('0', probe.rows);
    else if (
      probe.reason === 'over-cap' ||
      probe.reason === 'filter-ignored' ||
      probe.reason === 'filter-rejected'
    )
      this.pendingDisabled = true;
    return probe;
  }
}

export async function findRemoteReport(
  client: PlatformTransportClient,
  job: SubmissionJob,
  onProgress?: (read: number, total: number, scope?: 'pending' | 'all') => void,
  list?: RemoteReportList,
  onMatch?: (method: ReportMatchMethod) => void,
) {
  if (job.remoteId) {
    const row = object(
      await client.post('report/queryById', { id: job.remoteId }),
    );
    if (!sameReport(row, job) || reportId(row.id) !== job.remoteId)
      throw new SubmissionError(
        'failed',
        '平台详情与该案件不一致，请人工核对。',
      );
    onMatch?.('bound-id');
    return row;
  }
  const submissionWindow = submissionWindowFor(job);
  const details = new Map<string, Record<string, unknown>>();
  const detailFor = async (id: string) => {
    const existing = details.get(id);
    if (existing) return existing;
    const detail = object(await client.post('report/queryById', { id }));
    if (!sameReport(detail, job) || reportId(detail.id) !== id)
      throw new SubmissionError('failed', '平台详情与案件不一致。');
    details.set(id, detail);
    return detail;
  };
  const knownReceipt = knownReceiptFor(job);

  const verifyDirectDetail = (
    detail: Record<string, unknown>,
  ): ReportMatchMethod | undefined => {
    if (!sameReport(detail, job) || !sameSessionAccount(detail, client.session))
      return;
    if (
      knownReceipt &&
      displayText(detail.report_num) &&
      detail.report_num !== knownReceipt
    )
      return;
    if (
      job.reportEvidence &&
      reportEvidenceIdentity(detail) &&
      !sameReportEvidence(detail, job.reportEvidence)
    )
      return;
    if (
      submissionWindow?.source === 'client-request' &&
      platformReportTime(detail.report_time) &&
      !withinSubmissionWindow(detail, submissionWindow)
    )
      return;
    if (!locationMatchesOrUnknown(detail, job)) return;

    if (knownReceipt && detail.report_num === knownReceipt) return 'receipt';
    if (job.reportEvidence && sameReportEvidence(detail, job.reportEvidence))
      return 'evidence';
    return undefined;
  };

  const allowPending = list
    ? list.canProbePending(client, job)
    : canUsePendingLookup(job);
  if (allowPending) {
    const pendingProgress = onProgress
      ? (read: number, total: number) => onProgress(read, total, 'pending')
      : undefined;
    const probe = list
      ? await list.probePending(client, job, pendingProgress)
      : await probePendingReports(client, job, pendingProgress);
    if (probe.status === 'rows') {
      const pendingFound = new Map<string, Record<string, unknown>>();
      for (const row of probe.rows) {
        if (sameReport(row, job)) pendingFound.set(reportId(row.id)!, row);
      }
      if (pendingFound.size === 1) {
        const candidate = [...pendingFound.values()][0];
        const id = reportId(candidate.id)!;
        const candidateEvidenceMismatch = Boolean(
          job.reportEvidence &&
          reportEvidenceIdentity(candidate) &&
          !sameReportEvidence(candidate, job.reportEvidence),
        );
        const hasPrecheckConflict =
          !sameSessionAccount(candidate, client.session) ||
          Boolean(
            knownReceipt &&
            displayText(candidate.report_num) &&
            candidate.report_num !== knownReceipt,
          ) ||
          candidateEvidenceMismatch ||
          Boolean(
            submissionWindow?.source === 'client-request' &&
            platformReportTime(candidate.report_time) &&
            !withinSubmissionWindow(candidate, submissionWindow),
          ) ||
          !locationMatchesOrUnknown(candidate, job);
        if (!hasPrecheckConflict) {
          const detail = await detailFor(id);
          const method = verifyDirectDetail(detail);
          if (method) {
            onMatch?.(method);
            return detail;
          }
        }
      }
    }
    list?.disablePendingProbe(client);
  }

  const found = new Map<string, Record<string, unknown>>();
  const allProgress = onProgress
    ? (read: number, total: number) => onProgress(read, total, 'all')
    : undefined;
  const rows = await (list
    ? list.read(client, allProgress, '')
    : readRemoteReports(client, allProgress, ''));
  for (const row of rows) {
    if (sameReport(row, job)) found.set(reportId(row.id)!, row);
  }
  if (!found.size)
    throw new SubmissionError(
      'failed',
      '尚未找到对应举报；请稍后同步或在小程序核对。若确认平台未收到，可在原任务更多操作中选择「确认平台未收到」后重试提交。',
    );
  let selected = [...found.values()];
  let matchedBy: ReportMatchMethod | undefined;
  const selectByProof = () => {
    if (selected.length < 2) return;
    // An absent field is unknown, not a negative match. A partially populated
    // list cannot establish uniqueness until the missing details are checked.
    const receiptReady =
      knownReceipt && selected.every((row) => displayText(row.report_num));
    const evidenceReady =
      job.reportEvidence &&
      selected.every((row) => reportEvidenceIdentity(row));
    const receipts = receiptReady
      ? selected.filter((row) => row.report_num === knownReceipt)
      : [];
    const evidence = evidenceReady
      ? selected.filter((row) => sameReportEvidence(row, job.reportEvidence))
      : [];
    if (
      (receipts.length === 1 &&
        evidenceReady &&
        !evidence.includes(receipts[0])) ||
      (evidence.length === 1 && receiptReady && !receipts.includes(evidence[0]))
    )
      return;
    if (receipts.length === 1) {
      selected = receipts;
      matchedBy = 'receipt';
    } else if (evidence.length === 1) {
      selected = evidence;
      matchedBy = 'evidence';
    }
  };
  selectByProof();
  if (selected.length > 1 && selected.length <= 30) {
    // List responses may omit media or receipt identifiers. Only hydrate the
    // missing proofs; complete but conflicting records stay an explicit choice.
    for (const row of selected) {
      if (
        (knownReceipt && !displayText(row.report_num)) ||
        (job.reportEvidence && !reportEvidenceIdentity(row)) ||
        (submissionWindow && !platformReportTime(row.report_time))
      )
        found.set(reportId(row.id)!, await detailFor(reportId(row.id)!));
    }
    selected = [...found.values()];
    selectByProof();
  }
  if (selected.length > 1) {
    const timed = matchReportBySubmissionTime(selected, job);
    if (timed) {
      // Time cannot override contradictory known receipts or material identities.
      const receiptConflict =
        knownReceipt &&
        displayText(timed.row.report_num) &&
        timed.row.report_num !== knownReceipt;
      const evidenceConflict =
        job.reportEvidence &&
        reportEvidenceIdentity(timed.row) &&
        !sameReportEvidence(timed.row, job.reportEvidence);
      if (!receiptConflict && !evidenceConflict) {
        selected = [timed.row];
        matchedBy = timed.method;
      }
    }
  }
  if (selected.length !== 1) {
    const candidates = [...found.values()]
      .map(reportCandidate)
      .sort(
        (a, b) =>
          (b.reportedAt ?? '').localeCompare(a.reportedAt ?? '') ||
          a.id.localeCompare(b.id),
      );
    throw new AmbiguousReportError(candidates.slice(0, 30), candidates.length);
  }
  const id = reportId(selected[0].id)!;
  const detail = await detailFor(id);
  if (
    !sameReport(detail, job) ||
    reportId(detail.id) !== id ||
    (matchedBy === 'receipt' && detail.report_num !== job.receipt) ||
    (matchedBy === 'evidence' &&
      !sameReportEvidence(detail, job.reportEvidence))
  )
    throw new SubmissionError('failed', '平台详情与案件不一致。');
  if (
    matchedBy === 'submission-time' ||
    matchedBy === 'submission-time-location'
  ) {
    const fresh = [...found.values()].map((row) =>
      reportId(row.id) === id ? detail : row,
    );
    if (reportId(matchReportBySubmissionTime(fresh, job)?.row.id) !== id)
      throw new SubmissionError(
        'failed',
        '平台举报时间或位置已变化，请重新同步。',
      );
  }
  onMatch?.(matchedBy ?? 'case');
  return detail;
}

async function queryReportListPage(
  client: PlatformTransportClient,
  page: number,
  status: ReportListFilter,
  expectedTotal: number | undefined,
) {
  let result: Record<string, unknown>;
  for (let attempt = 1; ; attempt++) {
    try {
      result = object(
        await client.post('report/pageQueryList', {
          current_page: page,
          page_size: PAGE_SIZE,
          filter_map: { status_eq: status, id_card_eq: client.session.id_card },
        }),
      );
      break;
    } catch (error) {
      if (attempt < 3 && error instanceof SubmissionError && error.kind === 'transient') {
        await new Promise<void>((resolve) => setImmediate(resolve));
        continue;
      }
      throw error;
    }
  }
  if (
    !Array.isArray(result.rows) ||
    !Number.isSafeInteger(result.total) ||
    Number(result.total) < 0
  )
    throw new SubmissionError('failed', '举报列表响应无效。');
  const total = Number(result.total);
  if (expectedTotal !== undefined && total !== expectedTotal)
    throw new SubmissionError(
      'failed',
      '举报列表查询期间有变化，请重新同步。',
    );
  return { rawRows: result.rows as unknown[], total };
}

function appendPageRows(
  rawRows: readonly unknown[],
  seen: Set<string>,
  rows: Record<string, unknown>[],
) {
  for (const value of rawRows) {
    const row = object(value);
    const id = reportId(row.id);
    if (!id)
      throw new SubmissionError(
        'failed',
        '举报列表缺少有效编号，暂不关联单号。',
      );
    if (seen.has(id))
      throw new SubmissionError(
        'failed',
        '举报列表分页重复，请稍后重试同步。',
      );
    seen.add(id);
    rows.push(row);
  }
}

async function probePendingReports(
  client: PlatformTransportClient,
  job: SubmissionJob,
  onProgress?: (read: number, total: number) => void,
): Promise<PendingProbeResult> {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const matchedIds = new Set<string>();
  let expectedTotal: number | undefined;
  for (let page = 1; ; page++) {
    let rawRows: unknown[];
    let total: number;
    try {
      ({ rawRows, total } = await queryReportListPage(
        client,
        page,
        '0',
        expectedTotal,
      ));
    } catch (error) {
      if (
        error instanceof SubmissionError &&
        error.kind === 'failed' &&
        /平台未确认请求成功|平台响应无法识别|平台响应格式异常|举报列表响应无效/.test(
          error.message,
        )
      )
        return { status: 'aborted', reason: 'filter-rejected' };
      throw error;
    }
    expectedTotal = total;
    if (
      rawRows.some(
        (value) =>
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          (value as Record<string, unknown>).status !== 0,
      )
    )
      return { status: 'aborted', reason: 'filter-ignored' };
    if (expectedTotal > PENDING_LOOKUP_MAX_ROWS)
      return { status: 'aborted', reason: 'over-cap' };
    const start = rows.length;
    appendPageRows(rawRows, seen, rows);
    for (const row of rows.slice(start)) {
      if (sameReport(row, job)) matchedIds.add(reportId(row.id)!);
    }
    onProgress?.(seen.size, expectedTotal);
    if (seen.size > expectedTotal)
      throw new SubmissionError('failed', '举报列表数量不一致，请重新同步。');
    if (seen.size === expectedTotal) return { status: 'rows', rows };
    if (!rawRows.length)
      throw new SubmissionError('failed', '举报列表分页不完整，暂不关联单号。');
    if (matchedIds.size >= 2)
      return { status: 'aborted', reason: 'multiple-matches' };
    if (page >= PENDING_LOOKUP_MAX_PAGES)
      return { status: 'aborted', reason: 'over-cap' };
  }
}

async function readRemoteReports(
  client: PlatformTransportClient,
  onProgress?: (read: number, total: number) => void,
  status: ReportListFilter = '',
) {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const first = await queryReportListPage(client, 1, status, undefined);
  const expectedTotal = first.total;
  appendPageRows(first.rawRows, seen, rows);
  onProgress?.(seen.size, expectedTotal);
  if (seen.size > expectedTotal)
    throw new SubmissionError('failed', '举报列表数量不一致，请重新同步。');
  if (seen.size === expectedTotal) return rows;
  if (!first.rawRows.length)
    throw new SubmissionError('failed', '举报列表分页不完整，暂不关联单号。');

  // Verify page 2 sequentially before fanning out so broken/repeating pagination fails fast on call 2.
  const second = await queryReportListPage(client, 2, status, expectedTotal);
  appendPageRows(second.rawRows, seen, rows);
  onProgress?.(seen.size, expectedTotal);
  if (seen.size > expectedTotal)
    throw new SubmissionError('failed', '举报列表数量不一致，请重新同步。');
  if (seen.size === expectedTotal) return rows;
  if (!second.rawRows.length)
    throw new SubmissionError('failed', '举报列表分页不完整，暂不关联单号。');

  const pageSize = first.rawRows.length || PAGE_SIZE;
  const plannedPages = Math.max(3, Math.ceil(expectedTotal / pageSize));
  const pageBuckets = new Map<number, Record<string, unknown>[]>();
  let nextPage = 3;
  let aborted = false;
  let firstError: unknown = null;

  const workerCount = Math.min(LIST_PAGE_CONCURRENCY, plannedPages - 2);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!aborted) {
      const page = nextPage++;
      if (page > plannedPages) return;
      try {
        const { rawRows } = await queryReportListPage(
          client,
          page,
          status,
          expectedTotal,
        );
        if (aborted) return;
        const bucket: Record<string, unknown>[] = [];
        appendPageRows(rawRows, seen, bucket);
        pageBuckets.set(page, bucket);
        onProgress?.(seen.size, expectedTotal);
        if (seen.size > expectedTotal) {
          throw new SubmissionError('failed', '举报列表数量不一致，请重新同步。');
        }
        if (!rawRows.length && seen.size < expectedTotal) {
          throw new SubmissionError('failed', '举报列表分页不完整，暂不关联单号。');
        }
      } catch (error) {
        if (!aborted) {
          aborted = true;
          firstError = error;
        }
        return;
      }
    }
  });
  await Promise.all(workers);
  if (firstError !== null) throw firstError;

  for (let page = 3; page <= plannedPages; page++) {
    const bucket = pageBuckets.get(page);
    if (bucket) rows.push(...bucket);
  }

  for (let page = plannedPages + 1; seen.size < expectedTotal; page++) {
    const { rawRows } = await queryReportListPage(
      client,
      page,
      status,
      expectedTotal,
    );
    appendPageRows(rawRows, seen, rows);
    onProgress?.(seen.size, expectedTotal);
    if (seen.size > expectedTotal)
      throw new SubmissionError('failed', '举报列表数量不一致，请重新同步。');
    if (seen.size === expectedTotal) break;
    if (!rawRows.length)
      throw new SubmissionError('failed', '举报列表分页不完整，暂不关联单号。');
  }
  return rows;
}
