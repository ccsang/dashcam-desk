import { caseSubmissionBlock, submissionBlockMessage } from './case-lock.ts';
import {
  PROVIDER_SWITCHED_DURING_CHECK_MESSAGE,
  SESSION_PROVIDER_SWITCHED_MESSAGE,
  TARGET_TRANSPORT_ENQUEUE_MESSAGE,
  TARGET_TRANSPORT_UNAVAILABLE_MESSAGE,
  type SubmissionTransportRequest,
} from './transport-target.ts';
import type { UsageIdentity, UsageOutcome, UsageReason } from '../telemetry/schema.ts';
import type { PlatformTransport, PlatformTransportClient } from '../plugins/contracts.ts';
import { resolveReviewedGps } from '../review/gps.ts';
import { checkSubmissionSession, maskProfilePreview } from './check-session.ts';
import {
  configuredViolationType,
  readViolationCatalog,
} from '../review/violation-catalog.ts';
import {
  resolvePlatformViolation,
  isPlatformViolationType,
  isPlatformVehicleType,
  requiredPlatformVehicleType,
  platformPlateNumber,
  plateFormatHint,
  type PlatformViolationType,
} from './catalog.ts';
import { randomUUID } from 'node:crypto';
import type { MediaIndex } from '../storage/media-index.ts';
import {
  activeExport,
  contentFingerprint,
} from '../history/lifecycle-server.ts';
import type { ReviewDraft } from '../review/document.ts';
import type { HistoryStorageRow } from '../history/types.ts';
import { parseSubmissionSession, sessionOwner } from './session.ts';
import {
  submissionProfile,
  type SubmissionProfile,
  type SubmissionProfileStore,
} from './profile-store.ts';
import {
  SubmissionError,
  AmbiguousReportError,
  type SubmissionJob,
  type SubmissionSession,
  type SubmissionAction,
  type ReportMatchMethod,
  type ScheduledSubmissionIssue,
} from './types.ts';
import {
  findRemoteReport,
  reportId,
  reportReviewUpdate,
  RemoteReportList,
} from './sync.ts';
import { reportEvidenceIdentity, sameReportEvidence } from './report-evidence.ts';
import { needsLegacySyncRecovery } from './sync-recovery.ts';
import { platformReportTime, submissionWindowFor } from './report-match.ts';
import { EXPIRED_SUBMISSION_MESSAGE, parseScheduledAt, submissionDeadline } from './schedule.ts';
import {
  parseDescriptionOverrides,
  submissionDescription,
} from './description.ts';
import { formatSummaryTime } from '../export/case-summary.ts';
import { formatReportLocation } from '../review/report-location.ts';
import {
  archiveCaseExport,
  withArchiveOperation,
  cleanupArchivedExport,
} from '../history/archive.ts';
export interface SubmissionStore {
  listAutomaticSubmissions(): SubmissionJob[];
  saveAutomaticSubmission(job: SubmissionJob): void;
  saveAutomaticSubmissions?(jobs: SubmissionJob[]): void;
  applyAutomaticSubmission(job: SubmissionJob): void;
}
export interface SubmissionAdapter {
  awaitingReviewCases?(): HistoryStorageRow[];
  /** Null means this export no longer represents the current case. */
  auditState?(job: SubmissionJob): string | null;
  archive?(
    job: SubmissionJob,
    allowRejected: boolean,
    signal?: AbortSignal,
  ): Promise<{ deletedBytes: number; retained: string[] }>;
  violationType?(draft: ReviewDraft): {
    type?: PlatformViolationType;
    source: 'verified' | 'manual';
  };
  materialId?(caseId: string): string | undefined;
  snapshot(
    caseId: string,
    action: SubmissionAction,
  ): { draft: ReviewDraft; exportId: string; eventTime?: string };
  prepare(
    job: SubmissionJob,
    progress: (n: number, message: string) => void,
  ): Promise<string>;
  upload(
    job: SubmissionJob,
    client: PlatformTransportClient,
    progress: (n: number, message: string) => void,
    transport?: PlatformTransport,
  ): Promise<Record<string, unknown>>;
}

function assertConfirmedCoordinates(draft: ReviewDraft) {
  const gps = resolveReviewedGps(draft.gps);
  if (!gps || !draft.gps?.confirmed) {
    throw new SubmissionError('failed', '请先确认举报位置。');
  }
}
export function submissionType(draft: ReviewDraft): PlatformViolationType {
  const value = resolvePlatformViolation(
    draft.fields.violationCode,
    draft.fields.violationType,
  );
  if (value !== undefined) return value;
  throw new SubmissionError(
    'failed',
    '该举报类别尚未验证，不能自动归入“其他”。请核对举报类别或手动提交。',
  );
}
export function localSubmissionAdapter(
  index: MediaIndex,
  prepare: (
    caseId: string,
    progress: (n: number, message: string) => void,
  ) => Promise<string>,
  defaultChannel = 'online',
): SubmissionAdapter {
  return {
    awaitingReviewCases() {
      const cases: HistoryStorageRow[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = index.listHistoryCases({
          stage: 'awaiting_review',
          limit: 100,
          offset,
        });
        cases.push(...page.rows);
        if (offset + page.limit >= page.total) return cases;
      }
    },
    auditState(job) {
      const row = index.getHistoryCase(job.caseId);
      return row?.review &&
        activeExport(row.review.draft, row.exports)?.caseId === job.exportId &&
        contentFingerprint(row.review.draft) === job.fingerprint
        ? row.workflowState
        : null;
    },
    async archive(job, allowRejected, signal) {
      return withArchiveOperation(index, job.caseId, job.exportId, async () => {
        const eligible = () => {
          signal?.throwIfAborted();
          const row = index.getHistoryCase(job.caseId);
          if (
            !row?.review ||
            row.workflowState !== (allowRejected ? 'rejected' : 'approved') ||
            activeExport(row.review.draft, row.exports)?.caseId !==
              job.exportId ||
            contentFingerprint(row.review.draft) !== job.fingerprint
          )
            throw Error(
              '案件状态或材料版本已变化，未清理，请重新同步当前版本。',
            );
        };
        eligible();
        const archived = await archiveCaseExport(
          index,
          job.caseId,
          job.exportId,
          { materialOnly: true, signal },
        );
        if (archived.status !== 'ready')
          throw Error(
            `归档缺少文件：${archived.missing.map((p) => p.split('/').at(-1)).join('、')}；原导出已保留。`,
          );
        eligible();
        return cleanupArchivedExport(index, job.caseId, job.exportId, {
          allowRejected,
          expectedFingerprint: job.fingerprint,
          signal,
        });
      });
    },
    violationType(draft) {
      return configuredViolationType(
        draft.fields.violationCode,
        draft.fields.violationType,
        readViolationCatalog(index),
      );
    },
    materialId(caseId) {
      return index.getReview(caseId)?.draft.targetPlatformId;
    },
    snapshot(caseId, action) {
      const row = index.getHistoryCase(caseId),
        draft = row?.review?.draft;
      if (row?.offlineReferral)
        throw new SubmissionError(
          'failed',
          '案件已转线下反馈，不能通过线上平台提交或同步。',
        );
      if (
        action === 'submit' &&
        draft &&
        (!draft.fields.plate.trim() ||
          !draft.evidence?.some((frame) => frame.plateReadable))
      )
        throw new SubmissionError(
          'failed',
          '请核对可辨认的车牌与证据图后再提交。',
        );
      if (
        !row ||
        !draft ||
        draft.status !== 'confirmed' ||
        row.workflowState === 'ignored'
      )
        throw new SubmissionError(
          'failed',
          '请先完成人工研判，已忽略案件不能提交。',
        );
      if (
        action === 'submit' &&
        !['awaiting_export', 'awaiting_submission'].includes(row.workflowState)
      )
        throw new SubmissionError(
          'failed',
          '该案件已经登记提交，请使用同步状态。',
        );
      if (
        action === 'sync' &&
        ![
          'awaiting_review',
          'approved',
          'rejected',
          'awaiting_submission',
        ].includes(row.workflowState)
      )
        throw new SubmissionError('failed', '该案件尚无可同步的提交版本。');
      assertConfirmedCoordinates(draft);
      const previousExport = activeExport(draft, row.exports, defaultChannel)
        ?? activeExport(draft, row.exports);
      const exportedTime = previousExport?.evidenceEventTime;
      const hasExportedTime =
        exportedTime !== undefined && Number.isFinite(Date.parse(exportedTime));
      // The active export freezes the decoded key-frame time for this version.
      // Reuse that time when a later scan no longer indexes the source clips.
      const timing =
        action === 'submit' && !hasExportedTime
          ? index.evidenceTimingForDraft(draft)
          : null;
      if (action === 'submit' && !hasExportedTime && !timing)
        throw new SubmissionError(
          'failed',
          '请重新核对前、中、后三张证据截图及其源视频时间。',
        );
      // Old artifacts may report the camera-photo time. Regenerate those whose
      // report time differs from the selected key frame; historical sync keeps
      // the original submitted time instead of rewriting an existing report.
      const exported =
        previousExport &&
        timing &&
        (exportedTime !== undefined ||
          formatSummaryTime(timing.eventTime) !==
            formatSummaryTime(draft.eventTime))
          ? undefined
          : previousExport;
      if (exported && !exported.contentFingerprint)
        throw new SubmissionError(
          'failed',
          '旧导出缺少版本校验，请重新导出一次。',
        );
      return {
        draft,
        exportId: exported?.caseId ?? '',
        eventTime:
          action === 'sync'
            ? (exported?.evidenceEventTime ?? draft.eventTime)
            : (exported?.evidenceEventTime ??
              timing?.eventTime ??
              draft.eventTime),
      };
    },
    async prepare(job, progress) {
      return job.exportId || (await prepare(job.caseId, progress));
    },
    async upload(job, client, progress, transport) {
      const draft = index.getReview(job.caseId)?.draft;
      if (!draft) throw new SubmissionError('failed', '案件复核记录不存在。');
      if (!transport) {
        throw new SubmissionError('failed', '未安装或未启用平台提交插件，无法执行提交。');
      }
      return transport.upload(index, job, draft, client, progress);
    },
  };
}
function assertReviewedExport(expected: unknown, current: string) {
  if (expected !== undefined && (!current || expected !== current))
    throw Error('当前成品版本已变化，请打开本案实际成品重新复核。');
}

const pending = new Set([
  'queued',
  'preparing',
  'uploading',
  'submitting',
  'syncing',
  'auth_required',
]);
const REVIEW_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const SCHEDULE_CLOCK_CHECK_MS = 60_000;
const SCHEDULE_AUTH_LEAD_MS = 60 * 60 * 1000;

function scheduledAttempt(job: Pick<SubmissionJob, 'schedule'>) {
  return job.schedule ? Date.parse(job.schedule.retryAt ?? job.schedule.at) : 0;
}

interface ReviewSyncOptions {
  readLocalToken: (expectedProvider?: string) => Promise<string>;
  canSync?: () => boolean;
  intervalMs?: number;
  onPass?: (result: {
    outcome: UsageOutcome;
    reason?: UsageReason;
    durationMs: number;
    counts: {selected:number;checked:number;updated:number;ambiguous:number;failures:number};
  }) => void;
}

export interface SubmissionTransportLease {
  adapter: PlatformTransport;
  deadlineMs?: number;
  pluginId?: string;
  exclusive?: boolean;
  record?(job: SubmissionJob): void;
  release(): void;
}

export class SubmissionQueue {
  private store: SubmissionStore;
  private adapter: SubmissionAdapter;
  private request: typeof fetch;
  private readonly captureTransport?: (request?: SubmissionTransportRequest) => SubmissionTransportLease | undefined;
  private readonly defaultChannel: string;
  private session: SubmissionSession | null = null;
  private sessionProvider: string | null = null;
  private profile: SubmissionProfile | null = null;
  private discoveredProfile: SubmissionProfile | null = null;
  private profileStore: SubmissionProfileStore | null;
  private verifiedLocalToken: string | null = null;
  private verifiedLocalProvider: string | null = null;
  private activeTokenVerified = false;
  private running = false;
  private archiveRunning: Promise<void> | null = null;
  private stopped = false;
  private archiveController = new AbortController();
  private authGeneration = 0;
  private localCheckSequence = 0;
  private reviewSync?: ReviewSyncOptions;
  private reviewSyncTimer?: ReturnType<typeof setInterval>;
  private reviewSyncDue = false;
  private reviewSyncController?: AbortController;
  private scheduleTimer?: ReturnType<typeof setTimeout>;
  private scheduledAuthCheckedAt = -Infinity;
  private onScheduledIssue?: (issue: ScheduledSubmissionIssue) => void;
  private onTransition?: (job: SubmissionJob, previous?: SubmissionJob, reason?: UsageReason) => void;
  constructor(
    store: SubmissionStore,
    adapter: SubmissionAdapter,
    request: typeof fetch = fetch,
    profileStore: SubmissionProfileStore | null = null,
    onScheduledIssue?: (issue: ScheduledSubmissionIssue) => void,
    onTransition?: (job: SubmissionJob, previous?: SubmissionJob, reason?: UsageReason) => void,
    captureTransport?: (request?: SubmissionTransportRequest) => SubmissionTransportLease | undefined,
    defaultChannel = 'online',
  ) {
    this.store = store;
    this.adapter = adapter;
    this.request = request;
    this.captureTransport = captureTransport;
    this.profileStore = profileStore;
    this.onScheduledIssue = onScheduledIssue;
    this.onTransition = onTransition;
    this.defaultChannel = defaultChannel;
    const savedSession = profileStore?.loadSession?.() ?? null;
    this.session = savedSession;
    this.sessionProvider = savedSession
      ? (profileStore?.loadSessionProvider?.() ?? null)
      : null;
    this.profile =
      (savedSession ? submissionProfile(savedSession) : null) ??
      profileStore?.load() ??
      null;
    this.activeTokenVerified = Boolean(savedSession);
    for (const job of this.list()) {
      if (job.state === 'submitting')
        this.update(job, {
          state: 'uncertain',
          message: '上次提交已中断，先同步核对，避免重复举报。',
        }, 'interrupted');
      else if (
        job.action === 'submit' &&
        pending.has(job.state) &&
        !job.vehicleConfirmed
      )
        this.update(job, {
          state: 'failed',
          message: '车型定义已修正，请取消旧任务并重新选择蓝牌或小型新能源车。',
        });
      else if (needsLegacySyncRecovery(job))
        this.update(job, {
          lookupRecoveryVersion: 1,
          state: 'auth_required',
          progress: 0,
          reportCandidates: undefined,
          reportCandidateCount: undefined,
          message: '旧回执查询已恢复，登录后将自动补查',
        });
      else if (pending.has(job.state)) {
        const canResume =
          savedSession &&
          (!job.owner || job.owner === sessionOwner(savedSession));
        this.update(
          job,
          canResume
            ? {
                state: 'queued',
                message: this.waitingMessage(job),
              }
            : {
                state: 'auth_required',
                message: '请提供本次登录信息后继续。',
              },
          'interrupted',
        );
      }
      else if (job.state === 'succeeded' && !job.applied)
        this.store.applyAutomaticSubmission(job);
    }
    for (const job of this.list()) this.schedulePostSubmitSync(job);
    if (this.adapter.archive) {
      for (const job of this.list()) {
        if (
          !job.archive ||
          !['queued', 'archiving', 'awaiting_confirmation'].includes(
            job.archive.state,
          )
        )
          continue;
        // Old builds backfilled historical audits on startup. Never resume those tasks.
        if (!job.archive.trigger)
          this.update(job, {
            archive: {
              ...job.archive,
              state: 'skipped',
              message: '历史补归档已取消，可按需手动归档',
            },
          });
        else if (job.archive.state === 'archiving')
          this.update(job, {
            archive: {
              ...job.archive,
              state: 'queued',
              message: '继续上次未完成的归档',
            },
          });
      }
      queueMicrotask(() => void this.drainArchives());
    }
    if (this.list().some((job) => job.schedule && (pending.has(job.state) || job.state === 'failed')))
      this.kick();
  }
  list() {
    return this.store.listAutomaticSubmissions();
  }
  transportAvailable() {
    if (!this.captureTransport) return false;
    const lease = this.captureTransport();
    lease?.release();
    return Boolean(lease);
  }
  private transportRequest(
    job: Pick<SubmissionJob, 'id' | 'caseId' | 'exportId' | 'reconciles'>,
  ): SubmissionTransportRequest {
    return {
      jobId: job.id,
      caseId: job.caseId,
      exportId: job.exportId,
      reconciles: job.reconciles,
      materialId: this.adapter.materialId?.(job.caseId),
    };
  }
  private loginProviderId(): string | undefined {
    const lease = this.captureTransport?.();
    const id = lease?.pluginId;
    lease?.release();
    return id;
  }
  private enforceSessionProvider() {
    if (!this.session || !this.captureTransport) return;
    const lease = this.captureTransport();
    if (!lease) return;
    const id = lease.pluginId;
    const exclusive = lease.exclusive;
    lease.release();
    if (!id || this.sessionProvider === id) return;
    if (this.sessionProvider === null && exclusive) {
      this.sessionProvider = id;
      this.profileStore?.saveSession?.(this.session, id);
      return;
    }
    this.pauseForTokenRefresh(SESSION_PROVIDER_SWITCHED_MESSAGE);
  }
  transportChanged() {
    this.enforceSessionProvider();
    queueMicrotask(() => void this.drain());
  }
  private async checkTransportSession(
    session: Pick<SubmissionSession, 'token'> | null,
    expectedProvider?: string,
  ) {
    const lease = this.captureTransport?.();
    if (this.captureTransport && !lease) {
      return {
        status: 'unknown' as const,
        message: '平台提交插件已停用。',
        checkedAt: new Date().toISOString(),
        providerId: undefined as string | undefined,
      };
    }
    if (expectedProvider !== undefined && lease?.pluginId && lease.pluginId !== expectedProvider) {
      lease.release();
      return {
        status: 'unknown' as const,
        message: PROVIDER_SWITCHED_DURING_CHECK_MESSAGE,
        checkedAt: new Date().toISOString(),
        providerId: undefined as string | undefined,
      };
    }
    try {
      const result = await checkSubmissionSession(
        session,
        this.request,
        lease ? (s, req) => lease.adapter.client(s, req) : undefined,
      );
      if (lease?.pluginId && this.loginProviderId() !== lease.pluginId) {
        return {
          ...result,
          status: 'unknown' as const,
          message: PROVIDER_SWITCHED_DURING_CHECK_MESSAGE,
          providerId: undefined as string | undefined,
        };
      }
      return { ...result, providerId: lease?.pluginId };
    } finally {
      lease?.release();
    }
  }
  private deadline(eventTime: string | null) {
    const lease = this.captureTransport?.();
    try {return submissionDeadline(eventTime, lease?.deadlineMs);}
    finally {lease?.release();}
  }
  private resolveType(draft: ReviewDraft) {
    return this.adapter.violationType
      ? this.adapter.violationType(draft)
      : {
          type: resolvePlatformViolation(
            draft.fields.violationCode,
            draft.fields.violationType,
          ),
          source: 'verified' as const,
        };
  }
  auth() {
    this.enforceSessionProvider();
    return {
      ready: Boolean(this.session),
      providerId: this.sessionProvider,
      profileReady: Boolean(this.profile),
      queryReady: Boolean(this.session),
      profilePreview: this.profile ? maskProfilePreview(this.profile) : null,
    };
  }
  reporterContact() {
    return {
      name: this.profile?.name ?? '',
      phone: this.profile?.mobile ?? '',
    };
  }
  /** Only the explicit token viewer uses this; ordinary auth/status responses stay secret-free. */
  tokenForDisplay(): string | null {
    this.enforceSessionProvider();
    return this.session?.token ?? null;
  }
  async checkSession(
    value?: unknown,
    tokenOverride?: unknown,
    source: 'preferred' | 'manual' | 'local' = 'preferred',
    expectedProvider?: string,
  ) {
    this.enforceSessionProvider();
    const generation = this.authGeneration;
    let session =
      value === undefined ? this.session : parseSubmissionSession(value);
    if (tokenOverride !== undefined) {
      const token = this.validateToken(tokenOverride);
      session = session
        ? { ...session, token }
        : ({ token } as SubmissionSession);
    } else if (source === 'local') {
      session = this.verifiedLocalToken
        ? ({ token: this.verifiedLocalToken } as SubmissionSession)
        : null;
    } else if (source !== 'manual' && session && value !== undefined) {
      const sameOwner =
        this.session && sessionOwner(session) === sessionOwner(this.session);
      const preferred =
        this.verifiedLocalToken ??
        (sameOwner && this.activeTokenVerified ? this.session!.token : null);
      if (preferred) session = { ...session, token: preferred };
    }
    const expected =
      source === 'local'
        ? (expectedProvider ?? this.verifiedLocalProvider ?? undefined)
        : expectedProvider;
    const result = await this.checkTransportSession(session, expected);
    if (generation !== this.authGeneration)
      return {
        ...result,
        status: 'unknown' as const,
        message: '检查期间登录信息已变更，请重新检查。',
        providerId: undefined,
      };
    return result;
  }
  private validateToken(value: unknown): string {
    if (typeof value !== 'string' || !/^[0-9a-fA-F]{32}$/u.test(value.trim()))
      throw Error('token 格式无效，请输入 32 位十六进制 token。');
    return value.trim();
  }
  saveProfile(value: unknown) {
    const profile = submissionProfile(parseSubmissionSession(value));
    this.profileStore?.save(profile);
    this.profile = profile;
  }
  async checkLocalToken(token: string, rawUserInfo?: unknown, expectedProvider?: string) {
    const sequence = ++this.localCheckSequence;
    this.verifiedLocalToken = null;
    this.verifiedLocalProvider = null;
    this.discoveredProfile = null;
    const generation = this.authGeneration;
    const validToken = this.validateToken(token);
    let candidateProfile: SubmissionProfile | null = null;
    if (rawUserInfo && typeof rawUserInfo === 'object' && !Array.isArray(rawUserInfo)) {
      try {
        const record = rawUserInfo as Record<string, unknown>;
        const normalized = {
          ...record,
          ...(typeof record.wechat_openid === 'string' ? {} : { wechat_openid: '' }),
          token: validToken,
        };
        candidateProfile = submissionProfile(parseSubmissionSession(normalized));
      } catch {
        candidateProfile = null;
      }
    }
    const result = await this.checkTransportSession({ token: validToken }, expectedProvider);
    if (
      generation !== this.authGeneration ||
      sequence !== this.localCheckSequence
    )
      return {
        ...result,
        status: 'unknown' as const,
        message: '检查期间登录信息已变更，请重新检查。',
        profileReady: Boolean(this.profile),
        autoProfileReady: false,
        profilePreview: this.profile ? maskProfilePreview(this.profile) : null,
      };
    if (result.status === 'valid') {
      this.verifiedLocalToken = validToken;
      this.verifiedLocalProvider = result.providerId ?? null;
      this.discoveredProfile = candidateProfile;
    }
    const previewSource = this.discoveredProfile ?? this.profile;
    return {
      ...result,
      profileReady: Boolean(this.profile),
      autoProfileReady: Boolean(this.discoveredProfile),
      profilePreview: previewSource ? maskProfilePreview(previewSource) : null,
    };
  }
  discardLocalToken() {
    this.verifiedLocalToken = null;
    this.verifiedLocalProvider = null;
    this.discoveredProfile = null;
    this.localCheckSequence++;
  }
  async updateToken(value?: unknown, options?: { useDiscoveredProfile?: boolean }) {
    const profile = (options?.useDiscoveredProfile ? this.discoveredProfile : null) ??
      this.session ??
      this.profile ??
      this.discoveredProfile;
    if (!profile)
      throw Error('仅有 token 无法填写举报人资料，请先粘贴完整登录响应。');
    const usesLocal = value === undefined;
    const token = this.validateToken(value ?? this.verifiedLocalToken);
    const expected = usesLocal ? (this.verifiedLocalProvider ?? undefined) : undefined;
    const generation = this.authGeneration;
    const result = await this.checkTransportSession({ token }, expected);
    if (generation !== this.authGeneration)
      throw Error('检查期间登录信息已变更，请重试。');
    if (result.status !== 'valid') throw Error(result.message);
    this.setSession({ ...profile, token }, token, false, 'preferred', result.providerId);
    this.activeTokenVerified = true;
    return result;
  }
  setSession(
    value: unknown,
    tokenOverride?: unknown,
    useLocalToken = false,
    source: 'preferred' | 'manual' = 'preferred',
    provider?: string,
  ) {
    const parsed = parseSubmissionSession(value);
    if (useLocalToken && tokenOverride !== undefined)
      throw Error('请选择一种 token 更新方式。');
    const sameOwner =
      this.session && sessionOwner(parsed) === sessionOwner(this.session);
    const selectedToken =
      tokenOverride !== undefined
        ? this.validateToken(tokenOverride)
        : useLocalToken
          ? this.validateToken(this.verifiedLocalToken)
          : source === 'manual'
            ? parsed.token
            : (this.verifiedLocalToken ??
              (sameOwner && this.activeTokenVerified
                ? this.session!.token
                : parsed.token));
    const current = this.loginProviderId();
    const usesLocal =
      selectedToken === this.verifiedLocalToken && this.verifiedLocalToken !== null;
    const owner =
      provider ?? (usesLocal ? (this.verifiedLocalProvider ?? undefined) : current);
    if (current !== undefined && owner !== current) {
      throw Error(PROVIDER_SWITCHED_DURING_CHECK_MESSAGE);
    }
    const session = { ...parsed, token: selectedToken };
    const profile = submissionProfile(session);
    this.profileStore?.save(profile);
    this.profileStore?.saveSession?.(session, owner);
    this.profile = profile;
    this.activeTokenVerified =
      source !== 'manual' &&
      tokenOverride === undefined &&
      (Boolean(this.verifiedLocalToken) ||
        Boolean(sameOwner && this.activeTokenVerified));
    this.session = session;
    this.sessionProvider = owner ?? null;
    this.verifiedLocalToken = null;
    this.verifiedLocalProvider = null;
    this.authGeneration++;
    this.scheduledAuthCheckedAt = -Infinity;
    for (const job of this.list().filter((j) => j.state === 'auth_required')) {
      const accountOwner = sessionOwner(session);
      if (!job.owner || job.owner === accountOwner)
        this.update(job, {
          state: 'queued',
          message: this.waitingMessage(job),
          ...(job.schedule ? { owner: accountOwner } : {}),
        });
    }
    if (this.reviewSync) this.reviewSyncDue = true;
    this.kick();
  }
  clearSession() {
    this.reviewSyncController?.abort();
    this.session = null;
    this.sessionProvider = null;
    this.profile = null;
    this.discoveredProfile = null;
    this.profileStore?.clear();
    this.verifiedLocalToken = null;
    this.verifiedLocalProvider = null;
    this.activeTokenVerified = false;
    this.authGeneration++;
    for (const job of this.list().filter((j) => j.state === 'queued'))
      this.update(job, {
        state: 'auth_required',
        message: '登录已清除，等待更新登录信息',
      });
  }
  pauseForTokenRefresh(message = '等待微信写入新的登录态') {
    this.reviewSyncController?.abort();
    this.session = null;
    this.sessionProvider = null;
    this.profileStore?.clearSession?.();
    this.verifiedLocalToken = null;
    this.verifiedLocalProvider = null;
    this.activeTokenVerified = false;
    this.authGeneration++;
    for (const job of this.list().filter((j) => j.state === 'queued'))
      this.update(job, {
        state: 'auth_required',
        message,
      });
  }
  private observeTransition(job: SubmissionJob, previous?: SubmissionJob, reason?: UsageReason) {
    if (previous?.state === job.state && previous.result === job.result && previous.archive?.state === job.archive?.state) return;
    try { this.onTransition?.(job,previous,reason); } catch { /* Telemetry must not influence submission. */ }
  }
  private update(job: SubmissionJob, patch: Partial<SubmissionJob>, reason?: UsageReason, isNew = false) {
    const result = { ...job, ...patch, updatedAt: new Date().toISOString() };
    if (this.stopped) return result;
    this.store.saveAutomaticSubmission(result);
    this.observeTransition(result,isNew ? undefined : job,reason);
    if (job.state !== result.state) this.notifyScheduledIssue(result);
    Object.assign(job, result);
    return result;
  }
  private notifyScheduledIssue(job: SubmissionJob) {
    if (job.schedule && (job.state === 'auth_required' || job.state === 'failed' ||
      job.state === 'expired' || job.state === 'uncertain')) this.onScheduledIssue?.(job.state);
  }
  preview(caseIds: unknown, reviewedExportId?: unknown) {
    if (
      !Array.isArray(caseIds) ||
      !caseIds.length ||
      caseIds.length > 100 ||
      caseIds.some((id) => typeof id !== 'string' || !id || id.length > 128)
    )
      throw Error('请选择 1–100 个案件。');
    const existing = this.list();
    return [...new Set(caseIds as string[])].map((caseId) => {
      const block = caseSubmissionBlock(existing, caseId);
      if (block) throw Error(submissionBlockMessage(block));
      const { draft, eventTime, exportId } = this.adapter.snapshot(caseId, 'submit');
      assertReviewedExport(reviewedExportId, exportId);
      return {
        caseId,
        plate: draft.fields.plate,
        violationCode: draft.fields.violationCode,
        violationType: draft.fields.violationType,
        location: formatReportLocation(draft.fields),
        type: this.resolveType(draft).type,
        deadline: this.deadline(eventTime ?? draft.eventTime),
      };
    });
  }
  enqueue(
    caseIds: string[],
    action: SubmissionAction,
    carType: unknown,
    categoryOverrides?: unknown,
    descriptionOverrides?: unknown,
    scheduledAt?: unknown,
    usage?: UsageIdentity,
    reviewedExportId?: unknown,
  ) {
    if (
      !Array.isArray(caseIds) ||
      !caseIds.length ||
      caseIds.length > 100 ||
      caseIds.some((id) => typeof id !== 'string' || !id || id.length > 128)
    )
      throw Error('请选择 1–100 个案件。');
    if (action !== 'submit' && action !== 'sync') throw Error('任务类型无效。');
    this.enforceSessionProvider();
    if (!this.transportAvailable()) throw Error('平台提交插件已停用，队列已暂停。');
    if (action !== 'submit' && scheduledAt !== undefined) throw Error('仅举报提交支持预约。');
    const now = Date.now();
    const at = parseScheduledAt(scheduledAt, now);
    const descriptions = parseDescriptionOverrides(descriptionOverrides);
    const selection = new Set(caseIds);
    if (selection.size > 1 && usage?.source === 'workbench') {
      usage = {sessionId:usage.sessionId,clientVersion:usage.clientVersion,source:'library'};
    }

    const jobs: SubmissionJob[] = [],
      existing = this.list();
    // Validate the entire selection before inserting any jobs.
    for (const caseId of selection) {
      const previous = existing
        .toReversed()
        .find(
          (j) =>
            j.caseId === caseId &&
            j.action === 'submit' &&
            (j.state === 'succeeded' || j.state === 'uncertain'),
        );
      const snapshot = this.adapter.snapshot(caseId, action);
      if (action === 'submit') assertReviewedExport(reviewedExportId, snapshot.exportId);
      const fingerprint = contentFingerprint(snapshot.draft);
      const active = existing.find(
        (j) => j.caseId === caseId && pending.has(j.state),
      );
      if (active) {
        if (action === 'submit' && (at || active.schedule) &&
          (active.action !== action || active.schedule?.at !== at || active.fingerprint !== fingerprint))
          throw Error('该案件已有提交任务，请在“提交任务”中处理。');
        jobs.push(active);
        continue;
      }
      if (
        action === 'submit' &&
        existing.some(
          (j) =>
            j.caseId === caseId &&
            j.action === 'submit' &&
            j.state === 'failed' &&
            j.fingerprint === fingerprint,
        )
      )
        throw Error(
          '该版本已有失败的提交任务，请在“提交任务”中重试，勿重新加入队列。',
        );
      if (action === 'submit') {
        const block = caseSubmissionBlock(existing, caseId);
        if (block) throw Error(submissionBlockMessage(block));
      }
      if (
        action === 'submit' &&
        existing.some(
          (j) =>
            j.caseId === caseId &&
            j.action === 'submit' &&
            j.state === 'succeeded' &&
            j.fingerprint === fingerprint,
        )
      )
        throw Error('该版本已提交或结果待核对，请同步状态，勿重复提交。');
      if (action === 'sync' && previous && previous.fingerprint !== fingerprint)
        throw Error('案件已修改，请从原提交任务同步其历史版本。');
      if (this.captureTransport) {
        const probe = this.captureTransport({
          caseId,
          exportId: snapshot.exportId,
          reconciles: action === 'sync' ? previous?.id : undefined,
          materialId: this.adapter.materialId?.(caseId),
        });
        if (!probe) {
          throw Error(`${snapshot.draft.fields.plate}：${TARGET_TRANSPORT_ENQUEUE_MESSAGE}`);
        }
        probe.release();
      }
      const specialPlate = plateFormatHint(snapshot.draft.fields.plate);
      if (action === 'submit' && specialPlate)
        throw Error(
          `${snapshot.draft.fields.plate}：疑似${specialPlate}，平台车型编码尚未核实，暂不能自动提交。`,
        );
      const selectedCarType =
        action === 'sync'
          ? previous?.carType
          : isPlatformVehicleType(carType)
            ? carType
            : carType && typeof carType === 'object'
              ? (carType as Record<string, unknown>)[caseId]
              : undefined;
      if (action === 'submit' && !isPlatformVehicleType(selectedCarType))
        throw Error(
          `${snapshot.draft.fields.plate}：号牌格式无法可靠预选车型，请选择已核实的平台车型。`,
        );
      const requiredCarType = requiredPlatformVehicleType(
        snapshot.draft.fields.plate,
      );
      if (
        action === 'submit' &&
        requiredCarType &&
        selectedCarType !== requiredCarType.value
      )
        throw Error(
          `${snapshot.draft.fields.plate}：${requiredCarType.label}必须选择对应平台车型（${requiredCarType.value}）。`,
        );
      const mapped = this.resolveType(snapshot.draft);
      const mappedType = mapped.type;
      const override =
        categoryOverrides && typeof categoryOverrides === 'object'
          ? (categoryOverrides as Record<string, unknown>)[caseId]
          : undefined;
      if (override !== undefined && !isPlatformViolationType(override))
        throw Error(
          `${snapshot.draft.fields.plate}：请选择有效的平台举报类别。`,
        );
      const type =
        action === 'sync' && previous
          ? previous.type
          : (override ?? mappedType);
      if (!isPlatformViolationType(type))
        throw Error(
          `${snapshot.draft.fields.plate}：${snapshot.draft.fields.violationCode || snapshot.draft.fields.violationType} 尚未映射平台举报类别，请先按平台实际类别手动选择。`,
        );
      const description =
        action === 'submit'
          ? submissionDescription(
              snapshot.draft.fields,
              type,
              descriptions[caseId],
            )
          : previous?.description;
      const eventTime = action === 'sync' && previous
        ? previous.eventTime
        : (snapshot.eventTime ?? snapshot.draft.eventTime);
      const deadline = at ? this.deadline(eventTime) : null;
      if (at && (!deadline || at >= deadline))
        throw Error(`${snapshot.draft.fields.plate}：预约时间须在事发后 72 小时内${deadline ? `，截止 ${formatSummaryTime(deadline)}（北京时间）` : ''}。`);
      const schedule = at && deadline ? { at, deadline } : undefined;
      const account = this.session ?? (schedule ? this.profile : null);
      const createdAt = new Date(now).toISOString();
      jobs.push({
        id: randomUUID(),
        caseId,
        exportId: snapshot.exportId,
        fingerprint,
        action,
        carType: isPlatformVehicleType(selectedCarType)
          ? selectedCarType
          : undefined,
        vehicleConfirmed: action === 'submit',
        type,
        ...(type === 99 && description !== undefined ? { description } : {}),
        typeSource:
          action === 'sync' && previous
            ? previous.typeSource
            : override !== undefined
              ? 'manual'
              : mapped.source,
        state: this.session ? 'queued' : 'auth_required',
        plate: snapshot.draft.fields.plate,
        eventTime,
        createdAt,
        updatedAt: createdAt,
        ...(schedule ? { schedule } : {}),
        usage,
        usageTrigger:schedule ? 'scheduled' : 'manual',
        message: this.session ? this.waitingMessage({ schedule }) : '需要登录信息',
        progress: 0,
        ...(account ? { owner: sessionOwner(account) } : {}),
        ...(action === 'sync' && previous
          ? {
              owner: previous.owner,
              remoteId: previous.remoteId,
              receipt: previous.receipt,
              submittedAt: previous.submittedAt,
              submissionWindow: previous.submissionWindow,
              reportLocation: previous.reportLocation,
              reportEvidence: previous.reportEvidence,
              reconciles: previous.id,
            }
          : {}),
      });
    }
    const created = jobs.filter((job) => !existing.some((previous) => previous.id === job.id));
    if (this.store.saveAutomaticSubmissions) this.store.saveAutomaticSubmissions(created);
    else for (const job of created) this.store.saveAutomaticSubmission(job);
    for (const job of created) {
      const lease = this.captureTransport?.(this.transportRequest(job));
      try { lease?.record?.(job); } finally { lease?.release(); }
    }
    for (const job of created) {this.observeTransition(job);this.notifyScheduledIssue(job);}
    this.kick();
    return jobs;
  }
  action(
    id: string,
    action: 'retry' | 'cancel' | 'sync' | 'archive' | 'keep_materials' | 'confirm_unsubmitted',
    remoteId?: string,
    usage?: UsageIdentity,
    automatic = false,
  ) {
    const job = this.list().find((j) => j.id === id);
    if (!job) throw Error('任务不存在。');
    if (action === 'archive' || action === 'keep_materials') {
      if (
        !this.adapter.archive ||
        !job.archive ||
        job.state !== 'succeeded' ||
        !job.result ||
        !['awaiting_confirmation', 'failed', 'skipped'].includes(
          job.archive.state,
        )
      )
        throw Error('这个归档任务当前不可操作。');
      if (action === 'keep_materials') {
        if (job.result !== 'rejected')
          throw Error('仅未通过案件需要选择保留材料。');
        return this.update(job, {
          archive: {
            ...job.archive,
            trigger: job.archive.trigger ?? 'manual',
            state: 'skipped',
            message: '已选择保留原导出材料',
          },
        });
      }
      const updated = this.update(job, {
        archive: {
          state: 'queued',
          trigger: 'manual',
          message: '等待归档',
          allowRejected: job.result === 'rejected',
        },
      });
      queueMicrotask(() => void this.drainArchives());
      return updated;
    }
    if (action === 'cancel') {
      if (!['queued', 'auth_required', 'failed'].includes(job.state))
        throw Error('该任务已经发送或正在执行，不能取消。');
      const cancelled = this.update(job, { state: 'cancelled', message: '已取消' });
      if (job.schedule) this.kick();
      return cancelled;
    }
    if (action === 'sync') {
      if (
        remoteId !== undefined &&
        (typeof remoteId !== 'string' || !reportId(remoteId))
      )
        throw Error('请输入数字形式的平台详情编号（queryById 的 id）。');
      if (job.action === 'sync') {
        if (job.state !== 'failed') throw Error('请等待同步结果后再选择回执。');
        const next = this.update(job, { remoteId, reportCandidates: undefined, reportCandidateCount: undefined,
          state: this.session ? 'queued' : 'auth_required', progress: 0,
          message: remoteId ? '等待核对所选回执' : '等待重新查询匹配回执' });
        this.kick();
        return next;
      }
      if (!['uncertain', 'succeeded'].includes(job.state))
        throw Error('请等待提交结果后再同步。');
      const active = this.list().find(
        (j) => j.reconciles === job.id && pending.has(j.state),
      );
      if (active) return active;
      const now = new Date().toISOString();
      const next: SubmissionJob = {
        ...job,
        id: randomUUID(),
        action: 'sync',
        usage,
        usageTrigger:automatic ? 'automatic' : 'manual',
        state: this.session ? 'queued' : 'auth_required',
        reconciles: job.id,
        schedule: undefined,
        syncAfterSubmit: undefined,
        remoteId: remoteId || job.remoteId,
        createdAt: now,
        updatedAt: now,
        progress: 0,
        message: '等待核对平台记录',
        applied: false,
        archive: undefined,
        reportCandidates: undefined,
        reportCandidateCount: undefined,
      };
      this.store.saveAutomaticSubmission(next);
      const freezeLease = this.captureTransport?.(this.transportRequest(next));
      try { freezeLease?.record?.(next); } finally { freezeLease?.release(); }
      this.observeTransition(next);
      this.kick();
      return next;
    }
    if (action === 'confirm_unsubmitted') {
      if (job.action !== 'submit' || job.state !== 'uncertain')
        throw Error('只有结果待核对的提交任务可以确认未提交。');
      if (
        this.list().some(
          (other) => other.reconciles === job.id && pending.has(other.state),
        )
      )
        throw Error('请先等待当前核对任务完成或取消后再操作。');
      if (
        job.remoteId ||
        this.list().some(
          (other) => other.reconciles === job.id && other.state === 'succeeded',
        )
      )
        throw Error('该任务已关联平台回执，请勿重置。');
      return this.update(job, {
        state: 'failed',
        progress: 0,
        message: '已确认平台未收到，可重试提交。',
        reportCandidates: undefined,
        reportCandidateCount: undefined,
      });
    }
    if (action !== 'retry' || job.state !== 'failed')
      throw Error('只有明确失败的任务可以重试；结果不明请先同步。');
    this.assertScheduleDeadline(job);
    if (
      job.action === 'submit' &&
      this.list().some(
        (other) =>
          other.id !== job.id &&
          other.caseId === job.caseId &&
          other.action === 'submit' &&
          other.fingerprint === job.fingerprint &&
          (pending.has(other.state) ||
            other.state === 'succeeded' ||
            other.state === 'uncertain'),
      )
    )
      throw Error('该版本已有提交任务或结果待核对，请勿重复重试。');
    if (job.action === 'submit') {
      const block = caseSubmissionBlock(this.list(), job.caseId);
      if (block) throw Error(submissionBlockMessage(block));
    }
    this.update(job, {
      state: this.session ? 'queued' : 'auth_required',
      message: '等待重试',
      progress: 0,
      ...(job.schedule ? { schedule: { ...job.schedule, retryAt: undefined } } : {}),
      reportCandidates: undefined,
      reportCandidateCount: undefined,
    });
    this.kick();
    return job;
  }
  private kick() {
    this.reviewSyncController?.abort();
    queueMicrotask(() => {
      void this.drain();
    });
  }
  private waitingMessage(job: Pick<SubmissionJob, 'schedule'>) {
    if (job.schedule?.retryAt)
      return `等待自动重试 · ${formatSummaryTime(job.schedule.retryAt)}`;
    if (job.schedule && scheduledAttempt(job) > Date.now())
      return `预约于 ${formatSummaryTime(job.schedule.at)} 提交`;
    return '等待处理';
  }
  private wakeForSchedule() {
    clearTimeout(this.scheduleTimer);
    if (this.stopped) return;
    const now = Date.now();
    let next = Infinity;
    for (const job of this.list()) {
      if (!job.schedule || (!pending.has(job.state) && job.state !== 'failed')) continue;
      const deadline = Date.parse(job.schedule.deadline);
      next = Math.min(next, this.running && deadline <= now ? now + SCHEDULE_CLOCK_CHECK_MS : deadline);
      if (job.state === 'queued' && this.session) {
        const attempt = scheduledAttempt(job);
        if (attempt > now) next = Math.min(next, attempt);
      }
    }
    if (Number.isFinite(next)) {
      this.scheduleTimer = setTimeout(() => {
        if (this.reviewSyncController && this.list().some((job) =>
          job.schedule && job.state === 'queued' && scheduledAttempt(job) <= Date.now()))
          this.reviewSyncController.abort();
        if (this.running) this.wakeForSchedule();
        else void this.drain();
      }, Math.min(SCHEDULE_CLOCK_CHECK_MS, Math.max(1, next - now)));
      this.scheduleTimer.unref();
    }
  }
  private assertScheduleDeadline(job: SubmissionJob) {
    if (job.schedule && Date.now() >= Date.parse(job.schedule.deadline))
      throw new SubmissionError('expired', EXPIRED_SUBMISSION_MESSAGE);
  }
  private retryScheduledUpload(job: SubmissionJob, message: string) {
    const schedule = job.schedule!;
    const now = Date.now();
    const remaining = Date.parse(schedule.deadline) - now;
    const delay = remaining > 5 * SCHEDULE_CLOCK_CHECK_MS ? SCHEDULE_CLOCK_CHECK_MS : 10_000;
    const retryAt = new Date(now + delay).toISOString();
    this.update(job, {
      state: 'queued',
      schedule: { ...schedule, retryAt },
      progress: 0,
      message: `${message} ${retryAt < schedule.deadline ? `自动重试 ${formatSummaryTime(retryAt)}。` : '已无足够时间重试。'}`,
    }, 'network');
  }
  private schedulePostSubmitSync(job: SubmissionJob, afterFreshSubmit = false) {
    if (
      job.action !== 'submit' ||
      job.state !== 'succeeded' ||
      !job.syncAfterSubmit ||
      job.remoteId ||
      this.list().some((other) =>
        other.reconciles === job.id &&
        (!afterFreshSubmit || pending.has(other.state) || other.state === 'succeeded'),
      )
    )
      return;
    this.action(job.id, 'sync',undefined,undefined,true);
  }
  startReviewSync(options: ReviewSyncOptions) {
    if (this.stopped || this.reviewSync || !this.adapter.awaitingReviewCases)
      return;
    this.reviewSync = options;
    const schedule = () => {
      this.reviewSyncDue = true;
      queueMicrotask(() => void this.drain());
    };
    this.reviewSyncTimer = setInterval(
      schedule,
      options.intervalMs ?? REVIEW_SYNC_INTERVAL_MS,
    );
    this.reviewSyncTimer.unref();
    schedule();
  }
  /** Local serial work resumes without a platform login and never re-submits a report. */
  stop() {
    this.stopped = true;
    this.session = null;
    clearInterval(this.reviewSyncTimer);
    clearTimeout(this.scheduleTimer);
    this.reviewSyncController?.abort();
    this.archiveController.abort();
  }
  drainArchives(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.archiveRunning) return this.archiveRunning;
    if (!this.adapter.archive) return Promise.resolve();
    this.archiveRunning = this.runArchives().finally(() => {
      this.archiveRunning = null;
    });
    return this.archiveRunning;
  }
  private async runArchives() {
    for (;;) {
      if (this.stopped) return;
      const job = this.list().find(
        (j) => j.state === 'succeeded' && j.archive?.state === 'queued',
      );
      if (!job) break;
      this.update(job, {
        archive: {
          ...job.archive!,
          state: 'archiving',
          message: '正在归档并校验材料',
        },
      });
      try {
        const saved = await this.adapter.archive!(
          job,
          job.archive?.allowRejected === true,
          this.archiveController.signal,
        );
        if (this.stopped) return;
        this.update(job, {
          archive: {
            ...job.archive!,
            ...saved,
            state: 'succeeded',
            message: `已归档 · 释放 ${(saved.deletedBytes / 1_000_000).toFixed(1)} MB${saved.retained.length ? ' · 修改过的文件已保留' : ''}`,
          },
        });
      } catch (error) {
        if (this.stopped) return;
        this.update(job, {
          archive: {
            ...job.archive!,
            state: 'failed',
            message:
              error instanceof Error
                ? error.message
                : '归档未完成，原材料保留，可重试',
          },
        });
      }
    }
  }
  private planArchive(job: SubmissionJob) {
    if (!this.adapter.archive || !job.result || !job.exportId) return;
    if (
      this.list().some(
        (previous) =>
          previous.caseId === job.caseId &&
          previous.exportId === job.exportId &&
          previous.archive?.state === 'deleted',
      )
    )
      return;
    if (job.result === 'approved')
      for (const previous of this.list())
        if (
          previous.id !== job.id &&
          previous.caseId === job.caseId &&
          previous.exportId === job.exportId &&
          previous.archive?.state === 'awaiting_confirmation'
        )
          this.update(previous, {
            archive: {
              state: 'skipped',
              message: '最新结果已通过，改为自动归档',
            },
          });
    const previous = this.list().find(
      (j) =>
        j.id !== job.id &&
        j.caseId === job.caseId &&
        j.exportId === job.exportId &&
        j.archive &&
        (j.archive.trigger || j.archive.state === 'succeeded') &&
        (job.result === 'rejected'
          ? j.result === 'rejected' || j.archive.state === 'succeeded'
          : j.result === 'approved'),
    );
    if (previous) return;
    this.update(job, {
      archive: {
        trigger: 'audit_transition',
        state: job.result === 'approved' ? 'queued' : 'awaiting_confirmation',
        message:
          job.result === 'approved'
            ? '等待自动归档'
            : '审核未通过，请选择归档清理或保留原材料',
      },
    });
    if (job.result === 'approved')
      queueMicrotask(() => void this.drainArchives());
  }
  /** Public for deterministic tests; at most one in-flight job. */
  async drain() {
    if (this.running || this.stopped) return;
    this.running = true;
    const reportList = new RemoteReportList();
    try {
      while (!this.stopped) {
        this.enforceSessionProvider();
        const session = this.session;
        const now = Date.now();
        const jobs = this.list();
        for (const item of jobs)
          if (item.schedule && ['queued', 'auth_required', 'failed'].includes(item.state) &&
            now >= Date.parse(item.schedule.deadline))
            this.update(item, { state: 'expired', message: EXPIRED_SUBMISSION_MESSAGE }, 'deadline');
        const queued = session
          ? jobs.filter((j) => j.state === 'queued' && scheduledAttempt(j) <= now)
          : [];
        const due = queued.filter((j) => j.schedule)
          .sort((a, b) => a.schedule!.deadline.localeCompare(b.schedule!.deadline));
        const job = due[0] ?? queued.find((j) => j.action === 'sync') ?? queued[0];
        if (!this.transportAvailable()) break;
        if (!session || !job) {
          const unprepared = jobs.find((j) => j.schedule && !j.exportId &&
            ['queued', 'auth_required'].includes(j.state));
          if (unprepared) {
            // Freeze local material while its source is still available.
            try {
              await this.prepareSubmission(unprepared);
              if (this.stopped) return;
              const ready = this.session && (!unprepared.owner || unprepared.owner === sessionOwner(this.session));
              this.update(unprepared, {
                state: ready ? 'queued' : 'auth_required',
                progress: 0,
                message: ready ? this.waitingMessage(unprepared) : '材料已准备，等待更新登录。',
              });
            } catch (error) {
              const message = error instanceof SubmissionError ? error.message : '预约材料未生成，请检查原片或导出目录后重试。';
              this.update(unprepared, {
                state: error instanceof SubmissionError && error.kind === 'expired' ? 'expired' : 'failed',
                message,
              });
            }
            continue;
          }
          if (session && now - this.scheduledAuthCheckedAt >= REVIEW_SYNC_INTERVAL_MS &&
            jobs.some((j) => j.schedule && j.state === 'queued' &&
              j.owner === sessionOwner(session) &&
              scheduledAttempt(j) - now >= SCHEDULE_CLOCK_CHECK_MS &&
              scheduledAttempt(j) - now <= SCHEDULE_AUTH_LEAD_MS)) {
            this.scheduledAuthCheckedAt = now;
            const generation = this.authGeneration;
            const check = await this.checkTransportSession(session);
            if (check.status === 'expired' && !this.stopped && generation === this.authGeneration)
              this.pauseForTokenRefresh('登录已失效，请更新登录以继续预约提交。');
            continue;
          }
          if (!this.reviewSyncDue) break;
          this.reviewSyncDue = false;
          await this.syncPendingReviews().catch(() => {
            // Keep pending cases eligible for the next read after a temporary failure.
          });
          continue;
        }
        const generation = this.authGeneration,
          owner = sessionOwner(session);
        if (job.owner && job.owner !== owner) {
          this.update(job, {
            state: 'auth_required',
            message: '请使用创建该任务的同一账号。',
          });
          continue;
        }
        this.update(job, { owner });
        const lease = this.captureTransport?.(this.transportRequest(job));
        if (!lease) {
          if (this.transportAvailable()) {
            this.update(job, { state: 'failed', message: TARGET_TRANSPORT_UNAVAILABLE_MESSAGE });
            continue;
          }
          break;
        }
        if (lease.pluginId && lease.pluginId !== this.sessionProvider) {
          lease.release();
          this.pauseForTokenRefresh(SESSION_PROVIDER_SWITCHED_MESSAGE);
          continue;
        }
        const client = lease.adapter.client(session, this.request);
        try {
          lease?.record?.(job);
          if (job.action === 'sync') await this.sync(job, client, reportList);
          else {
            // A successful or uncertain POST can add a new row to the platform.
            reportList.clear();
            await this.prepareSubmission(job, lease?.deadlineMs);
            if (this.stopped) return;
            if (generation !== this.authGeneration)
              throw new SubmissionError('auth', '登录信息已变更，请重新继续任务。');
            this.update(job, {
              state: 'uploading',
              message: '开始上传材料',
              progress: 5,
            });
            const body = await this.adapter.upload(
              job,
              client,
              (progress, message) => this.update(job, { progress, message }),
              lease?.adapter,
            );
            if (this.stopped) return;
            this.assertScheduleDeadline(job);
            this.assertSnapshot(job);
            if (generation !== this.authGeneration)
              throw new SubmissionError(
                'auth',
                '登录信息已变更，请重新继续任务。',
              );
            this.update(job, {
              state: 'submitting',
              submissionWindow: { startedAt: new Date().toISOString(), source: 'client-request' },
              reportLocation: typeof body.location === 'string' ? body.location : undefined,
              reportEvidence: reportEvidenceIdentity(body),
              progress: 95,
              message: '正在提交举报',
            });
            await client.post('report/submit', body, false, job.schedule ? Date.parse(job.schedule.deadline) : undefined);
            if (this.stopped) return;
            // Receipt is durable BEFORE any optional lookup. A failed lookup never re-submits.
            this.update(job, {
              state: 'succeeded',
              progress: 100,
              submittedAt: new Date().toISOString(),
              submissionWindow: job.submissionWindow ? { ...job.submissionWindow, finishedAt: new Date().toISOString() } : undefined,
              receipt: `${job.plate} · ${job.eventTime}`,
              syncAfterSubmit: true,
              message: '已提交，已安排自动同步平台编号。',
            });
            this.schedulePostSubmitSync(job, true);
            this.store.applyAutomaticSubmission(job);
          }
        } catch (error) {
          if (this.stopped) return;
          // Once success is durable, retry only the local projection on restart.
          if (job.state === 'succeeded') continue;
          if (job.action === 'submit' && job.state === 'submitting' && job.submissionWindow && !job.submissionWindow.finishedAt)
            this.update(job, { submissionWindow: { ...job.submissionWindow, finishedAt: new Date().toISOString() } });
          const kind = error instanceof SubmissionError ? error.kind : 'failed';
          if (job.schedule && error instanceof SubmissionError && kind === 'transient' && job.state === 'uploading' &&
            Date.now() < Date.parse(job.schedule.deadline)) {
            this.retryScheduledUpload(job, error.message);
            continue;
          }
          if (
            kind === 'auth' &&
            generation !== this.authGeneration &&
            this.session &&
            sessionOwner(this.session) === job.owner
          ) {
            this.update(job, {
              state: 'queued',
              message: '使用更新后的登录信息继续',
            });
            continue;
          }
          const definitelyNotSent = error instanceof SubmissionError && error.notSent === true;
          const state =
            kind === 'expired'
              ? 'expired'
              : kind === 'auth'
              ? 'auth_required'
              : kind === 'uncertain' || (job.state === 'submitting' && !definitelyNotSent)
                ? 'uncertain'
                : 'failed';
          this.update(job, {
            state,
            reportCandidates: error instanceof AmbiguousReportError ? error.candidates : undefined,
            reportCandidateCount: error instanceof AmbiguousReportError ? error.total : undefined,
            message:
              error instanceof SubmissionError
                ? error.message
                : '任务未完成，请检查材料或稍后重试。',
          }, error instanceof AmbiguousReportError ? 'ambiguous' :
            kind==='expired' ? 'deadline' : kind==='auth' ? 'auth' : kind==='transient' ? 'network' : 'request_error');
          if (state === 'auth_required' && generation === this.authGeneration) {
            this.pauseForTokenRefresh('登录已失效，队列暂停');
          }
        } finally {lease?.release();}
      }
    } finally {
      this.running = false;
      this.wakeForSchedule();
    }
  }
  private async prepareSubmission(job: SubmissionJob, deadlineMs?: number) {
    this.assertScheduleDeadline(job);
    const before = this.assertSnapshot(job);
    this.update(job, {
      state: 'preparing',
      message: '准备已确认的举报材料',
      ...(job.schedule && !job.exportId ? { exportId: before.exportId } : {}),
    });
    const exportId = await this.adapter.prepare(job, (progress, message) => this.update(job, { progress, message }));
    if (this.stopped) return;
    if (job.schedule && !exportId) throw new SubmissionError('failed', '预约材料未生成，请重新导出。');
    this.update(job, { exportId });
    const { eventTime } = this.assertSnapshot(job);
    if (eventTime) {
      const actualDeadline = job.schedule && submissionDeadline(eventTime, deadlineMs);
      const schedule = job.schedule && actualDeadline && actualDeadline < job.schedule.deadline
        ? { ...job.schedule, deadline: actualDeadline }
        : job.schedule;
      this.update(job, { eventTime, ...(schedule ? { schedule } : {}) });
    }
    this.assertScheduleDeadline(job);
    if (job.schedule && job.schedule.at >= job.schedule.deadline)
      throw new SubmissionError('failed', '实际材料的举报时限早于预约时间，请取消后重新提交。');
  }
  private assertSnapshot(job: SubmissionJob) {
    if (!job.vehicleConfirmed)
      throw new SubmissionError(
        'failed',
        '请取消旧任务，重新选择车辆类型后提交。',
      );
    const snapshot = this.adapter.snapshot(job.caseId, 'submit');
    if (
      contentFingerprint(snapshot.draft) !== job.fingerprint ||
      (job.exportId && snapshot.exportId !== job.exportId)
    )
      throw new SubmissionError(
        'failed',
        '案件或导出版本已变化，已停止提交。请重新选择当前版本。',
      );
    return snapshot;
  }

  private pendingReviewJob(
    row: HistoryStorageRow,
    jobs: SubmissionJob[],
    owner: string,
  ) {
    const draft = row.review?.draft;
    if (!draft || row.workflowState !== 'awaiting_review') return;
    const exported = activeExport(draft, row.exports, this.defaultChannel)
      ?? activeExport(draft, row.exports);
    if (!exported) return;
    const fingerprint = contentFingerprint(draft);
    const related = jobs.filter(
      (job) =>
        job.exportId === exported.caseId &&
        job.fingerprint === fingerprint &&
        (job.state === 'succeeded' ||
          (job.action === 'sync' && job.state === 'auth_required')),
    );
    if (related.some((job) => job.owner && job.owner !== owner)) return;
    const boundJobs = related.filter(
      (job) => job.state === 'succeeded' && job.remoteId,
    );
    const bindings = new Set(boundJobs.map((job) => job.remoteId));
    if (bindings.size > 1) return;
    const bound = boundJobs.at(-1);
    const original = related.findLast(
      (job) => job.state === 'succeeded' && job.action === 'submit',
    );
    const waiting = related.findLast(
      (job) => job.action === 'sync' && job.state === 'auth_required',
    );
    if (waiting?.remoteId && bound && waiting.remoteId !== bound.remoteId) return;
    const previous = bound ?? original ?? waiting;
    const type = previous?.type ?? this.resolveType(draft).type;
    if (type === undefined) return;
    const now = new Date().toISOString();
    const exportTime = Date.parse(exported.exportedAt);
    const earliestReportTime =
      row.exports.length > 1 && Number.isFinite(exportTime)
        ? Math.floor(exportTime / 1000) * 1000
        : undefined;
    const registeredAt = row.submission.submittedAt ?? undefined;
    const currentRegistration =
      earliestReportTime === undefined ||
      Date.parse(registeredAt ?? '') >= earliestReportTime;
    const job: SubmissionJob = {
      id: waiting?.id ?? randomUUID(),
      caseId: row.caseId,
      exportId: exported.caseId,
      fingerprint,
      owner,
      action: 'sync',
      usage:waiting?.usage,
      usageTrigger:waiting?.usageTrigger ?? 'automatic',
      state: waiting?.state ?? 'succeeded',
      plate: previous?.plate ?? draft.fields.plate,
      eventTime:
        previous?.eventTime ?? exported.evidenceEventTime ?? draft.eventTime,
      type,
      typeSource: previous?.typeSource,
      createdAt: waiting?.createdAt ?? now,
      updatedAt: now,
      message: '',
      progress: 100,
      remoteId: bound?.remoteId ?? waiting?.remoteId,
      receipt: bound?.receipt ?? original?.receipt ??
        (earliestReportTime === undefined ? row.submission.receipt ?? undefined : undefined),
      submittedAt:
        original?.submittedAt ?? bound?.submittedAt ?? waiting?.submittedAt ??
        (currentRegistration ? registeredAt : undefined),
      submissionWindow: previous && submissionWindowFor(previous, original),
      reportLocation: previous?.reportLocation ?? original?.reportLocation,
      reportEvidence: previous?.reportEvidence ?? original?.reportEvidence,
      reconciles: original?.id,
    };
    return { job, waiting, earliestReportTime, source: bound ?? original ?? waiting };
  }

  private async syncPendingReviews() {
    this.enforceSessionProvider();
    const options = this.reviewSync;
    const profile = this.profile;
    if (!options || !profile || options.canSync?.() === false) return;
    const generation = this.authGeneration;
    const originalSession = this.session;
    const owner = sessionOwner(originalSession ?? profile);
    const jobs = this.list();
    const jobsByCase = Map.groupBy(jobs, (job) => job.caseId);
    const rows = this.adapter.awaitingReviewCases?.() ?? [];
    const plans = rows.flatMap((row) => {
      const plan = this.pendingReviewJob(row, jobsByCase.get(row.caseId) ?? [], owner);
      return plan ? [plan] : [];
    });
    if (!plans.length) return;
    const started = performance.now();
    const counts = {selected:plans.length,checked:0,updated:0,ambiguous:0,failures:0};
    let reason: UsageReason | undefined;

    const lease = this.captureTransport?.();
    if (!lease) return;
    const controller = new AbortController();
    this.reviewSyncController = controller;
    const current = () =>
      !controller.signal.aborted &&
      generation === this.authGeneration &&
      options.canSync?.() !== false &&
      (Boolean(originalSession) || this.profile === profile);
    const list = new RemoteReportList();
    let listAvailable = true;
    const version = (job: SubmissionJob) =>
      JSON.stringify([job.caseId, job.exportId, job.fingerprint]);
    const claimed = new Map<string, string | null>();
    for (const job of jobs) {
      if (
        job.state !== 'succeeded' || !job.remoteId || (job.owner && job.owner !== owner)
      )
        continue;
      const key = version(job);
      const previous = claimed.get(job.remoteId);
      claimed.set(job.remoteId, previous === undefined || previous === key ? key : null);
    }
    const sameEvent = Map.groupBy(plans, ({ job }) =>
      JSON.stringify([platformPlateNumber(job.plate), formatSummaryTime(job.eventTime), job.type]),
    );
    const ambiguous = new Set([...sameEvent.values()].filter((group) => group.length > 1).flat());
    counts.ambiguous = [...ambiguous].filter(({job})=>!job.remoteId).length;
    plans.sort((a, b) => Number(Boolean(b.job.remoteId)) - Number(Boolean(a.job.remoteId)));
    try {
      // A discovered token is used by this read pass only. Activating the
      // submit queue still goes through the explicit login flow.
      const session = originalSession ?? {
        ...profile,
        token: this.validateToken(await options.readLocalToken(lease.pluginId)),
      };
      const request: typeof fetch = (input, init) => {
        if (!current()) return Promise.reject(Error('后台同步已暂停'));
        const signal = init?.signal
          ? AbortSignal.any([controller.signal, init.signal])
          : controller.signal;
        return this.request(input, { ...init, signal });
      };
      const client = lease.adapter.client(session, request);
      for (const plan of plans) {
        if (!current()) return;
        const { job, waiting, earliestReportTime, source } = plan;
        if (lease.pluginId) {
          const own = this.captureTransport?.(
            source
              ? {
                  jobId: source.id,
                  caseId: job.caseId,
                  exportId: job.exportId,
                  reconciles: source.reconciles ?? job.reconciles,
                  materialId: this.adapter.materialId?.(job.caseId),
                }
              : { caseId: job.caseId, exportId: job.exportId },
          );
          const same = own?.pluginId === lease.pluginId;
          own?.release();
          if (!same) continue;
        }
        if (!job.remoteId && (!listAvailable || ambiguous.has(plan))) continue;
        counts.checked++;
        try {
          if (!job.remoteId) {
            try {
              // One complete list for unbound cases. Bound cases use detail directly.
              await list.read(client);
            } catch (error) {
              listAvailable = false;
              throw error;
            }
          }
          let matchMethod: ReportMatchMethod = 'case';
          const row = await findRemoteReport(client, job, undefined, list, (method) => {
            matchMethod = method;
          });
          if (!current()) return;
          if (this.adapter.auditState?.(job) !== 'awaiting_review') continue;
          if (
            waiting &&
            !this.list().some((item) => item.id === waiting.id && item.state === 'auth_required')
          )
            continue;
          const patch = reportReviewUpdate(row);
          const key = version(job);
          const existingClaim = claimed.get(patch.remoteId);
          if (existingClaim !== undefined && existingClaim !== key) continue;
          if (
            (typeof row.id_card === 'string' && row.id_card && row.id_card !== session.id_card) ||
            (typeof row.wechat_unionid === 'string' && row.wechat_unionid &&
              row.wechat_unionid !== session.wechat_unionid)
          )
            continue;
          const reportedAt = platformReportTime(row.report_time);
          if (!job.remoteId) {
            // An earlier attempt may have the same plate, incident time and
            // category. A record predating this export cannot identify it.
            if (
              earliestReportTime !== undefined &&
              (!reportedAt || reportedAt.getTime() < earliestReportTime)
            )
              continue;
            const receipt = job.receipt;
            if (
              receipt && receipt !== `${job.plate} · ${job.eventTime}` &&
              receipt !== patch.receipt && receipt !== patch.remoteId
            )
              continue;
            if (
              job.reportEvidence && reportEvidenceIdentity(row) &&
              !sameReportEvidence(row, job.reportEvidence)
            )
              continue;
          }
          if (
            !patch.result && !waiting &&
            job.remoteId === patch.remoteId && job.receipt === patch.receipt
          )
            continue;
          this.completeSync(job, {
            ...patch,
            matchMethod,
            submittedAt: job.submittedAt ?? reportedAt?.toISOString() ?? new Date().toISOString(),
          }, !waiting);
          lease.record?.(job);
          claimed.set(patch.remoteId, key);
          counts.updated++;
        } catch (error) {
          counts.failures++;
          if (error instanceof AmbiguousReportError) counts.ambiguous++;
          reason ??= error instanceof AmbiguousReportError ? 'ambiguous'
            : error instanceof SubmissionError && error.kind==='transient' ? 'network' : 'request_error';
          if (!(error instanceof SubmissionError) || error.kind !== 'auth') continue;
          reason = 'auth';
          if (originalSession && current()) {
            this.pauseForTokenRefresh();
            this.reviewSyncDue = true;
          }
          return;
        }
      }
    } catch (error) {
      reason = error instanceof SubmissionError && error.kind==='auth' ? 'auth' : 'unavailable';
      throw error;
    } finally {
      lease?.release();
      this.reviewSyncController = undefined;
      try {
        options.onPass?.({
          counts, reason:reason ?? (!counts.checked && counts.ambiguous?'ambiguous':undefined),
          durationMs:performance.now()-started,
          outcome:reason==='auth' || reason==='unavailable'?'blocked':controller.signal.aborted?'cancelled'
            :counts.failures?'failed':counts.checked?'success':'skipped',
        });
      } catch { /* Diagnostics cannot affect automatic sync. */ }
    }
  }

  private async sync(job: SubmissionJob, client: PlatformTransportClient, reportList: RemoteReportList) {
    // Manual submissions also acquire a durable binding after their first sync.
    // Only reuse a verified binding for this account and this exact case version.
    const bindings = new Set(this.list().filter(previous =>
      previous.state === 'succeeded' && previous.remoteId &&
      previous.owner === job.owner && previous.caseId === job.caseId &&
      previous.exportId === job.exportId && previous.fingerprint === job.fingerprint &&
      previous.plate === job.plate && previous.eventTime === job.eventTime && previous.type === job.type,
    ).map(previous => previous.remoteId!));
    const remoteId = job.remoteId ?? (bindings.size === 1 ? [...bindings][0] : undefined);
    const original = job.reconciles ? this.list().find(previous => previous.id === job.reconciles &&
      previous.owner === job.owner && previous.fingerprint === job.fingerprint) : undefined;
    const submissionWindow = submissionWindowFor(job, original);
    const syncJob: SubmissionJob = {
      ...job,
      remoteId,
      submissionWindow,
      reportLocation: job.reportLocation ?? original?.reportLocation,
      reportEvidence: job.reportEvidence ?? original?.reportEvidence,
    };
    this.update(job, {
      state: 'syncing',
      message: remoteId
        ? '正在按已关联编号查询回执'
        : reportList.canProbePending(client, syncJob)
          ? '正在查询受理中记录（本批共享列表）'
          : '正在查询平台记录（本批共享列表）',
      progress: 20,
    });
    let matchMethod: ReportMatchMethod = 'case';
    const row = await findRemoteReport(client, syncJob, (read, total, scope) => {
      if (this.stopped) throw new SubmissionError('failed', '同步已停止。');
      this.update(job, {
        progress: 20 + Math.round(60 * (total ? read / total : 1)),
        message: `${scope === 'pending' ? '正在查询受理中记录' : '正在查询平台记录'}（${read}/${total}）`,
      });
    }, reportList, method => { matchMethod = method; });
    if (this.stopped) return;
    const priorAudit = this.adapter.auditState?.(job);
    const patch = {
      ...reportReviewUpdate(row),
      matchMethod,
      submissionWindow,
      reportCandidates: undefined,
      reportCandidateCount: undefined,
      submittedAt: job.submittedAt ?? new Date().toISOString(),
    };
    this.completeSync(job, patch);
    const { result } = patch;
    if (
      !job.lookupRecoveryVersion && // Historical lookup recovery must not backfill auto-archive.
      priorAudit != null &&
      result &&
      priorAudit !== result &&
      this.adapter.auditState?.(job) === result
    )
      this.planArchive(this.list().find((j) => j.id === job.id)!);
  }

  private completeSync(job: SubmissionJob, patch: Partial<SubmissionJob>, isNew = false) {
    if (job.reconciles) {
      const original = this.list().find((j) => j.id === job.reconciles);
      if (original) {
        this.update(original, {
          ...patch,
          result: undefined, // The sync job records the platform result once.
          state: 'succeeded',
          progress: 100,
          applied: false,
        });
        this.store.applyAutomaticSubmission(original);
      }
    }
    this.update(job, { ...patch, state: 'succeeded', progress: 100 }, undefined, isNew);
    this.store.applyAutomaticSubmission(job);
  }
}
