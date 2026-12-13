import { parseReviewDraft, type ReviewDraft, type ReviewRecord } from './document.ts';

export const RECOVERY_SCHEMA_VERSION = 1;

export interface RecoveryDraftEnvelope {
  schemaVersion: number;
  id: string;
  eventId: string;
  savedAt: string;
  reason: string;
  draft: unknown;
}

export interface ParsedRecoveryDraft extends Omit<RecoveryDraftEnvelope, 'draft'> {
  draft: ReviewDraft;
}

export interface CloseRequest {
  requestId: string;
  deadlineAt?: number;
  reason: string;
}

export type CloseRendererResponse =
  | { status: 'saved' }
  | {
      status: 'failed';
      eventId?: string;
      draft?: ReviewDraft;
      message?: string;
      timedOut?: boolean;
    };

export interface RecoveryConflict {
  envelope: ParsedRecoveryDraft;
  latest: ReviewRecord;
}

export type RecoveryRestoreOutcome =
  | { status: 'restored'; envelope: ParsedRecoveryDraft; latest: ReviewRecord | null }
  | { status: 'discarded'; envelope: ParsedRecoveryDraft; latest: ReviewRecord }
  | { status: 'conflict'; conflict: RecoveryConflict }
  | { status: 'failed'; envelope?: RecoveryDraftEnvelope; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Stable JSON is used only for local comparison; it never leaves the renderer. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function reviewDraftsEqual(left: ReviewDraft, right: ReviewDraft): boolean {
  return stableJson(left) === stableJson(right);
}

export function parseRecoveryEnvelope(value: unknown): ParsedRecoveryDraft {
  if (
    !isRecord(value) ||
    value.schemaVersion !== RECOVERY_SCHEMA_VERSION ||
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > 128 ||
    value.id.includes('\0') ||
    typeof value.eventId !== 'string' ||
    value.eventId.length === 0 ||
    value.eventId.length > 128 ||
    value.eventId.includes('\0') ||
    typeof value.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    typeof value.reason !== 'string' ||
    value.reason.length > 80 ||
    value.reason.includes('\0')
  ) {
    throw new Error('恢复草稿格式无效。');
  }
  return {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    id: value.id,
    eventId: value.eventId,
    savedAt: value.savedAt,
    reason: value.reason,
    draft: parseReviewDraft(value.draft,{allowUnidentifiedPlate:true}),
  };
}

export function isReviewRecord(value: unknown): value is ReviewRecord {
  return (
    isRecord(value) &&
    typeof value.eventId === 'string' &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    isRecord(value.draft) &&
    typeof value.status === 'string' &&
    Array.isArray(value.exports)
  );
}
