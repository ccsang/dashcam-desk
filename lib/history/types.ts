import type { CasePlugins } from '../plugins/contracts.ts';
import type { CaseState } from './lifecycle.ts';
import type { ReviewExport, ReviewRecord, ReviewStatus } from '../review/document.ts';

/** Version of the local history HTTP contract. Increment when response shape changes. */
export const HISTORY_API_VERSION = 1 as const;

/** Submission is intentionally separate from review/export state. */
export type CaseSubmissionStatus = 'not_submitted' | 'submitted';
export type CaseHistoryStatus = ReviewStatus | 'ignored';

export interface CaseSubmission {
  status: CaseSubmissionStatus;
  submittedAt: string | null;
  /** Optional platform receipt, case number, or user supplied reference. */
  receipt: string | null;
  note: string | null;
  updatedAt: string;
}
export interface OfflineReferral {
  note: string;
  transferredAt: string;
  reportedAt: string | null;
  updatedAt: string;
}

/** Current platform result, bound to the active exported version. */
export interface CasePlatformReview {
  exportId: string;
  result: 'approved' | 'rejected';
  note: string | null;
  updatedAt: string;
}

export interface HistoryPreview {
  /** A preview is a reference to an existing file; history never copies a source video. */
  kind: 'photo' | 'evidence' | 'none';
  url: string | null;
  available: boolean;
  role?: 'before' | 'during' | 'after';
  sourceCaseId?: string;
}

export interface HistoryExportSummary {
  caseId: string;
  casePath?: string;
  exportedAt: string;
  revision: number;
  /** The folder is deliberately omitted from the renderer-facing contract. */
  uploadSha256?: string;
  uploadBytes?: number;
  qualityReviewed: boolean;
  submitted?: CaseSubmission;
}

/**
 * A compact, path-free row suitable for list rendering. `latestReview` carries
 * the saved review only; it does not trigger media analysis or directory scans.
 */
export interface CaseHistorySummary {
  plugins?: CasePlugins;
  platformReview?: CasePlatformReview | null;
  offlineReferral?: OfflineReferral | null;
  caseId: string;
  /** `id` is the short renderer-facing alias for `caseId`. */
  id: string;
  eventId: string;
  eventTime: string | null;
  originalPhotoTime: string | null;
  plate: string;
  road: string;
  nearbyIntersection: string;
  violationType: string;
  photo: {
    id: string | null;
    name: string | null;
    relativePath: string | null;
    streamUrl: string | null;
  } | null;
  sourceAvailable: boolean;
  /** `ignored` is also reflected here for simple list clients. */
  status: CaseHistoryStatus;
  workflowState: CaseState;
  importedNew?: boolean;
  reviewStatus: ReviewStatus;
  ignored: boolean;
  latestReview: ReviewRecord | null;
  exports: HistoryExportSummary[];
  submission: CaseSubmission;
  preview: HistoryPreview;
  thumbnailUrl: string | null;
  /** Stable offline text used when the original photo is unavailable. */
  offlineSummary: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface HistoryListQuery {
  /** Internal exact scope used by statistics drilldowns, never interpreted as paths. */
  caseIds?: string[];
  sort?: 'eventTime' | 'plate' | 'road' | 'violationType';
  direction?: 'asc' | 'desc';
  search?: string;
  stage?: CaseState;
  batchId?: string;
  status?: ReviewStatus | 'ignored' | 'awaiting_export' | 'all';
  ignored?: boolean;
  submitted?: boolean;
  from?: string;
  to?: string;
  before?: string;
  limit?: number;
  offset?: number;
}

export interface HistoryListResponse {
  schemaVersion: typeof HISTORY_API_VERSION;
  /** Preferred name for list clients. */
  items: CaseHistorySummary[];
  /** Backwards-compatible alias used by the first history prototype. */
  cases: CaseHistorySummary[];
  total: number;
  limit: number;
  offset: number;
  query: HistoryListQuery;
}

/**
 * `event` is intentionally structural (`unknown` when the source is offline).
 * The route returns the existing ScanEvent shape when it can be reconstructed;
 * callers can pass it directly to the current open-review flow after checking
 * `sourceAvailable`.
 */
export interface CaseHistoryDetail {
  schemaVersion: typeof HISTORY_API_VERSION;
  case: CaseHistorySummary;
  event: unknown;
  review: ReviewRecord | null;
  offline: boolean;
}

export interface HistorySubmissionInput {
  submitted: boolean;
  submittedAt?: string | null;
  receipt?: string | null;
  note?: string | null;
}

/**
 * A user supplied record of a platform submission.  This is deliberately
 * separate from `CaseSubmission`, which is the backwards-compatible
 * case-level projection used by the first history API.
 */
export const submissionAttachmentKinds = [
  'submission_screenshot',
  'platform_receipt',
  'processing_result',
  'other',
] as const;
export type SubmissionAttachmentKind = typeof submissionAttachmentKinds[number];

export interface SubmissionRecord {
  submissionId: string;
  caseId: string;
  /** Null means that an older mark or an explicitly unassociated record has no known export version. */
  exportId: string | null;
  platform: string;
  submittedAt: string | null;
  recordedAt: string;
  note: string | null;
  attachments: SubmissionAttachment[];
}

export interface SubmissionAttachment {
  attachmentId: string;
  submissionId: string;
  kind: SubmissionAttachmentKind;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  byteSize: number;
  contentHash: string;
  createdAt: string;
  /** API URL; the server never exposes `localPath` to renderer clients. */
  url: string;
  available?: boolean;
}

export interface SubmissionRecordInput {
  exportId?: string | null;
  platform?: string;
  submittedAt?: string | null;
  note?: string | null;
}

export interface SubmissionAttachmentUploadInput {
  kind?: SubmissionAttachmentKind;
  mimeType: SubmissionAttachment['mimeType'];
}

/** Server-side representation used by MediaIndex/history store. */
export interface HistoryStoragePreview {
  previewKey: string;
  previewKind: 'thumbnail' | 'before' | 'during' | 'after';
  path: string;
  sourceFingerprint: string | null;
  mimeType: string;
  sizeBytes: number | null;
  mtimeMs: number | null;
  createdAtMs: number;
}

/** Server-side representation; absolute paths never leave the local backend. */
export interface HistoryStorageRow {
  platformReview?: CasePlatformReview | null;
  offlineReferral?: OfflineReferral | null;
  workflowState: CaseState;
  importedNew?: boolean;
  caseId: string;
  eventId: string;
  sourcePath: string | null;
  sourceFingerprint: string | null;
  rootPath: string | null;
  relativePath: string | null;
  fileName: string | null;
  eventTime: string | null;
  originalPhotoTime: string | null;
  latestReviewRevision: number;
  latestReviewStatus: ReviewStatus;
  ignored: boolean;
  sourceAvailable: boolean;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  updatedAtMs: number;
  summary: Record<string, unknown>;
  review: ReviewRecord | null;
  exports: ReviewExport[];
  submission: CaseSubmission;
  previews: HistoryStoragePreview[];
}
