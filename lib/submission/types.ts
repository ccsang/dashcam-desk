import type { UsageIdentity, UsageTrigger } from '../telemetry/schema.ts';
import type { PlatformVehicleType, PlatformViolationType } from './catalog.ts';
export type SubmissionAction = 'submit' | 'sync';
export type SubmissionJobState =
  | 'queued'
  | 'preparing'
  | 'uploading'
  | 'submitting'
  | 'syncing'
  | 'auth_required'
  | 'failed'
  | 'expired'
  | 'uncertain'
  | 'succeeded'
  | 'cancelled';
export interface SubmissionArchive {
  trigger?: 'audit_transition' | 'manual';
  state:
    | 'awaiting_confirmation'
    | 'queued'
    | 'archiving'
    | 'succeeded'
    | 'failed'
    | 'skipped'
    | 'deleted';
  message: string;
  deletedBytes?: number;
  retained?: string[];
  allowRejected?: boolean;
}
export interface ReportEvidenceIdentity {
  version: 1;
  images: string[];
  videos: string[];
}
/** A small, displayable subset; never retain remote media URLs or profile data. */
export interface ReportCandidate {
  id: string;
  receipt?: string;
  reportedAt?: string;
  location?: string;
  status?: number;
  failureReason?: string;
}
export interface SubmissionTimeWindow {
  startedAt: string;
  finishedAt?: string;
  source: 'client-request' | 'legacy-client-ack';
}
export type ReportMatchMethod = 'bound-id' | 'case' | 'receipt' | 'evidence' | 'submission-time' | 'submission-time-location';
export interface SubmissionSchedule {
  at: string;
  deadline: string;
  retryAt?: string;
}
export type ScheduledSubmissionIssue = Extract<SubmissionJobState, 'auth_required' | 'failed' | 'expired' | 'uncertain'>;
export interface SubmissionJob {
  id: string;
  caseId: string;
  exportId: string;
  fingerprint: string;
  action: SubmissionAction;
  state: SubmissionJobState;
  plate: string;
  eventTime: string;
  type: PlatformViolationType;
  typeSource?: 'verified' | 'manual';
  /** Frozen description for an Other-category submission; absent on legacy jobs. */
  description?: string;
  carType?: PlatformVehicleType;
  vehicleConfirmed?: boolean;
  createdAt: string;
  updatedAt: string;
  schedule?: SubmissionSchedule;
  usage?: UsageIdentity;
  usageTrigger?: UsageTrigger;
  message: string;
  progress: number;
  owner?: string;
  remoteId?: string;
  /** Hashes of the exact uploaded media identifiers, saved before the final POST. */
  reportEvidence?: ReportEvidenceIdentity;
  reportCandidates?: ReportCandidate[];
  reportCandidateCount?: number;
  /** One-time historical lookup recovery; never triggers historical auto-archive. */
  lookupRecoveryVersion?: 1;
  receipt?: string;
  submittedAt?: string;
  /** Actual final POST interval, distinct from preparation/queue/lookup times. */
  submissionWindow?: SubmissionTimeWindow;
  /** Location sent in that POST, never a later edited draft. */
  reportLocation?: string;
  matchMethod?: ReportMatchMethod;
  /** Durable intent for a one-time sync after a confirmed successful submit. */
  syncAfterSubmit?: boolean;
  reconciles?: string;
  remoteStatus?: number;
  result?: 'approved' | 'rejected';
  /** Platform-provided rejection text from the verified report detail, never inferred. */
  failureReason?: string;
  applied?: boolean;
  archive?: SubmissionArchive;
  /** No tokens, profile identity, signed URLs or full remote bodies are persisted. */
}
export interface SubmissionSession {
  token: string;
  name: string;
  mobile: string;
  id_card: string;
  wechat_unionid: string;
  wechat_openid: string;
  wechat_mini_openid: string;
  is_real_name: number;
  queryToken?: string;
}
export class SubmissionError extends Error {
  readonly kind: 'auth' | 'failed' | 'uncertain' | 'transient' | 'expired';
  readonly notSent?: boolean;
  constructor(kind: SubmissionError['kind'], message: string, options?: { notSent?: boolean }) {
    super(message);
    this.kind = kind;
    if (options?.notSent === true) this.notSent = true;
  }
}
export class AmbiguousReportError extends SubmissionError {
  readonly candidates: ReportCandidate[];
  readonly total: number;
  constructor(candidates: ReportCandidate[], total: number) {
    super('failed', `找到 ${total} 条相同车牌、时间和类型的举报，请点击“选择回执”核对提交时间与位置。`);
    this.candidates = candidates;
    this.total = total;
  }
}
