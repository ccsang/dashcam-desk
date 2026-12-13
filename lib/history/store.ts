import { pluginAttribution } from '../plugins/plugin-attribution.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewExport, ReviewFields } from '../review/document.ts';
import type { MediaIndex } from '../storage/media-index.ts';
import {
  HISTORY_API_VERSION,
  type CaseHistoryDetail,
  type CaseHistorySummary,
  type HistoryExportSummary,
  type HistoryListQuery,
  type HistoryListResponse,
  type HistoryPreview,
  type HistoryStorageRow,
} from './types.ts';

function stringField(
  fields: Partial<ReviewFields> | null | undefined,
  key: keyof ReviewFields,
): string {
  const value = fields?.[key];
  return typeof value === 'string' ? value : '';
}

function fieldsFor(row: HistoryStorageRow): Partial<ReviewFields> {
  const fromReview = row.review?.draft.fields;
  if (fromReview) return fromReview;
  const fromSummary = row.summary.fields;
  return fromSummary &&
    typeof fromSummary === 'object' &&
    !Array.isArray(fromSummary)
    ? (fromSummary as Partial<ReviewFields>)
    : {};
}

function isoTime(milliseconds: number): string {
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime())
    ? date.toISOString()
    : new Date(0).toISOString();
}

function safeExport(value: ReviewExport): HistoryExportSummary | null {
  if (!value || typeof value.caseId !== 'string' || !value.caseId) return null;
  const dynamic = value as ReviewExport & { uploadBytes?: unknown };
  return {
    caseId: value.caseId,
    casePath: typeof value.casePath === 'string' ? value.casePath : undefined,
    exportedAt:
      typeof value.exportedAt === 'string'
        ? value.exportedAt
        : new Date(0).toISOString(),
    revision: Number.isSafeInteger(value.revision) ? value.revision : 0,
    ...(value.uploadSha256 ? { uploadSha256: value.uploadSha256 } : {}),
    ...(typeof dynamic.uploadBytes === 'number' &&
    Number.isFinite(dynamic.uploadBytes)
      ? { uploadBytes: dynamic.uploadBytes }
      : {}),
    qualityReviewed: Boolean(value.qualityReview),
    // Legacy case-level marks have no proven export association.
    // Version-specific submission evidence is read through the attachment API.
  };
}

function previewFor(row: HistoryStorageRow): HistoryPreview {
  const usable = (item: HistoryStorageRow['previews'][number]): boolean =>
    Boolean(
      item.path &&
      existsSync(item.path) &&
      (!item.sourceFingerprint ||
        !row.sourceFingerprint ||
        item.sourceFingerprint === row.sourceFingerprint),
    );
  const cached =
    row.previews.find(
      (item) => item.previewKind === 'thumbnail' && usable(item),
    ) ??
    row.previews.find(
      (item) => item.previewKind === 'during' && usable(item),
    ) ??
    row.previews.find((item) => usable(item));
  if (cached) {
    return {
      kind: cached.previewKind === 'thumbnail' ? 'photo' : 'evidence',
      url: `/api/local/history/${encodeURIComponent(row.caseId)}/preview/${encodeURIComponent(cached.previewKey)}`,
      available: true,
      ...(cached.previewKind !== 'thumbnail'
        ? { role: cached.previewKind }
        : {}),
      sourceCaseId: row.caseId,
    };
  }
  // The indexed event photo is already a bounded, authenticated media source.
  // Do not expose video URLs here: card lists must never trigger raw-video copies.
  if (row.sourceAvailable && row.sourcePath && existsSync(row.sourcePath)) {
    return {
      kind: 'photo',
      url: `/api/local/media/${encodeURIComponent(row.eventId)}`,
      available: true,
      sourceCaseId: row.caseId,
    };
  }
  // An exported evidence JPEG may be available even after the source card is
  // removed. It is resolved lazily by the preview route, with path checks.
  for (const exported of row.exports) {
    if (!exported.casePath) continue;
    const roles = ['before', 'during', 'after'] as const;
    for (const [index, role] of roles.entries()) {
      const path = join(
        exported.casePath,
        `${String(index + 1).padStart(2, '0')}_${role}.jpg`,
      );
      if (existsSync(path)) {
        return {
          kind: 'evidence',
          url: `/api/local/history/${encodeURIComponent(row.caseId)}/export/${encodeURIComponent(exported.caseId)}/${role}`,
          available: true,
          role,
          sourceCaseId: row.caseId,
        };
      }
    }
  }
  return {
    kind: 'none',
    url: null,
    available: false,
    sourceCaseId: row.caseId,
  };
}

function offlineText(
  row: HistoryStorageRow,
  fields: Partial<ReviewFields>,
): string {
  const time = row.eventTime ?? row.originalPhotoTime ?? '时间未知';
  const plate = stringField(fields, 'plate') || '车牌待确认';
  const behavior = stringField(fields, 'violationType') || '待核查行为';
  const road = stringField(fields, 'road');
  return [time, plate, behavior, road].filter(Boolean).join(' · ');
}

/** Convert durable storage into the renderer-facing compact history row. */
export function caseHistorySummary(row: HistoryStorageRow): CaseHistorySummary {
  const fields = fieldsFor(row);
  const preview = previewFor(row);
  const exports = row.exports
    .map((value) => safeExport(value))
    .filter((value): value is HistoryExportSummary => value !== null);
  const snapshot = row.summary._plugins as {exportId?: string} | undefined;
  const plugins = !snapshot?.exportId || snapshot.exportId === row.exports.at(-1)?.caseId ? pluginAttribution(snapshot) : undefined;
  return {
    ...(plugins ? {plugins} : {}),
    caseId: row.caseId,
    id: row.caseId,
    eventId: row.eventId,
    eventTime: row.eventTime,
    originalPhotoTime: row.originalPhotoTime,
    plate: stringField(fields, 'plate'),
    road: stringField(fields, 'road'),
    nearbyIntersection: stringField(fields, 'nearbyIntersection'),
    violationType: stringField(fields, 'violationType'),
    photo: row.eventId
      ? {
          id: row.eventId,
          name: row.fileName,
          relativePath: row.relativePath,
          streamUrl: row.sourceAvailable
            ? `/api/local/media/${encodeURIComponent(row.eventId)}`
            : null,
        }
      : null,
    sourceAvailable: row.sourceAvailable,
    workflowState: row.workflowState,
    platformReview: row.platformReview ?? null,
    offlineReferral: row.offlineReferral ?? null,
    importedNew: row.importedNew,
    status: row.ignored ? 'ignored' : row.latestReviewStatus,
    reviewStatus: row.latestReviewStatus,
    ignored: row.ignored,
    latestReview: row.review,
    exports,
    submission: row.submission,
    preview,
    thumbnailUrl: preview.url,
    offlineSummary: offlineText(row, fields),
    firstSeenAt: isoTime(row.firstSeenAtMs),
    lastSeenAt: isoTime(row.lastSeenAtMs),
  };
}

export function listCaseHistory(
  index: MediaIndex,
  query: HistoryListQuery = {},
): HistoryListResponse {
  const result = index.listHistoryCases(query);
  const items = result.rows.map(caseHistorySummary);
  return {
    schemaVersion: HISTORY_API_VERSION,
    items,
    cases: items,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    query: { ...query, caseIds: undefined },
  };
}

/**
 * Build a stable detail response. The optional event is supplied by the route
 * after it reconstructs a ScanEvent from indexed source metadata; this module
 * stays independent of the scan implementation and works offline.
 */
export function caseHistoryDetail(
  index: MediaIndex,
  caseId: string,
  event: unknown = null,
): CaseHistoryDetail | null {
  const row = index.getHistoryCase(caseId);
  if (!row) return null;
  const summary = caseHistorySummary(row);
  return {
    schemaVersion: HISTORY_API_VERSION,
    case: summary,
    event,
    review: row.review,
    // A retained photo can render an offline card, but reopening review also
    // requires a reconstructed event/video match. Treat a source-only event as
    // offline so clients cannot enable "continue review" prematurely.
    offline:
      event === null || !row.sourceAvailable || !hasReviewableMatch(event),
  };
}

function hasReviewableMatch(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const match = (value as { match?: unknown }).match;
  return Boolean(match && typeof match === 'object' && !Array.isArray(match));
}
