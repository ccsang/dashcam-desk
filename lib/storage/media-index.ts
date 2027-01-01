import type { CasePlugins } from '../plugins/contracts.ts';
import type { UsageIdentity } from '../telemetry/schema.ts';
import type { SubmittedBehaviorCount } from '../review/violation-catalog.ts';
import type { ReviewExportJob } from '../export/review-job.ts';
import type {ManualArchiveJob} from '../history/archive-queue.ts';
import type {SubmissionJob} from '../submission/types.ts';
import type { StatisticsRecord } from '../statistics/model.ts';
import { resolveCaseState, activeExport, contentFingerprint } from '../history/lifecycle-server.ts';
import {canTransferOffline, offlineStates} from '../history/lifecycle.ts';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { access, copyFile, lstat, mkdir, realpath, rename, unlink } from 'node:fs/promises';
import {
  dirname,
  isAbsolute,
  normalize,
  relative,
  resolve,
  sep,
} from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseReviewDraft, type ReviewDraft, type ReviewRecord, type ReviewExport } from '../review/document.ts';
import { evidenceTiming, validateEvidence } from '../review/evidence.ts';
import {analysisMeasurement,confirmedMeasurement,type ReviewMeasurement} from '../telemetry/snapshots.ts';
import type {OperationKind} from '../telemetry/schema.ts';
import { migrateHistorySchema } from '../history/migration.ts';
import { MAX_HISTORY_PREVIEW_BYTES } from '../history/preview.ts';
import { retainedReviewRoot, retainedReviewSource } from '../media/retained-source.ts';
import { parseVideoClockSegments } from '../media/video-timeline.ts';
import {
  submissionAttachmentKinds,
} from '../history/types.ts';
import type {
  CaseSubmission,
  OfflineReferral,
  HistoryListQuery,
  HistoryStoragePreview,
  HistoryStorageRow,
  SubmissionAttachment,
  SubmissionAttachmentKind,
  SubmissionRecord,
  SubmissionRecordInput,
} from '../history/types.ts';

export type MediaKind = 'photo' | 'video';
export type MediaChange = 'inserted' | 'updated' | 'unchanged';
export type ScanRootStatus = 'scanning' | 'complete' | 'partial' | 'failed';

export interface IndexedMediaFile {
  id: string;
  path: string;
  rootPath: string;
  relativePath: string;
  name: string;
  extension: string;
  kind: MediaKind;
  mimeType: string;
  size: number;
  mtimeMs: number;
  metadata: unknown;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MediaFileUpsertInput {
  path: string;
  rootPath: string;
  relativePath: string;
  name: string;
  extension: string;
  kind: MediaKind;
  mimeType: string;
  size: number;
  mtimeMs: number;
  scanId: string;
}

export interface MediaFileUpsertResult {
  change: MediaChange;
  file: IndexedMediaFile;
}

export interface ScanCompletion {
  scanId: string;
  rootPath: string;
  status: 'complete' | 'partial';
  discovered: number;
  inserted: number;
  updated: number;
  unchanged: number;
  warnings?: readonly string[];
  pruneMissing: boolean;
}

export interface ScanRootRecord {
  rootPath: string;
  lastScanId: string;
  status: ScanRootStatus;
  startedAtMs: number;
  completedAtMs: number | null;
  discovered: number;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  error: string | null;
}

type MediaRow = Record<string, string | number | bigint | Uint8Array | null>;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS scan_roots (
    root_path TEXT PRIMARY KEY,
    last_scan_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('scanning', 'complete', 'partial', 'failed')),
    scan_started_at_ms INTEGER NOT NULL,
    scan_completed_at_ms INTEGER,
    discovered_count INTEGER NOT NULL DEFAULT 0,
    inserted_count INTEGER NOT NULL DEFAULT 0,
    updated_count INTEGER NOT NULL DEFAULT 0,
    unchanged_count INTEGER NOT NULL DEFAULT 0,
    removed_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT
  ) STRICT;

  CREATE TABLE IF NOT EXISTS media_files (
    opaque_id TEXT PRIMARY KEY,
    absolute_path TEXT NOT NULL UNIQUE,
    root_path TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    extension TEXT NOT NULL,
    media_kind TEXT NOT NULL CHECK (media_kind IN ('photo', 'video')),
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    mtime_ms INTEGER NOT NULL CHECK (mtime_ms >= 0),
    scan_generation TEXT NOT NULL,
    metadata_json TEXT,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    FOREIGN KEY (root_path) REFERENCES scan_roots(root_path) ON DELETE CASCADE
  ) STRICT;

  CREATE INDEX IF NOT EXISTS media_files_root_idx
    ON media_files (root_path, relative_path);
  CREATE INDEX IF NOT EXISTS media_files_scan_idx
    ON media_files (root_path, scan_generation);

  CREATE TABLE IF NOT EXISTS event_reviews (
    event_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    draft_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('unreviewed', 'confirmed', 'skipped', 'exported')),
    exports_json TEXT NOT NULL DEFAULT '[]'
  ) STRICT;

  CREATE TABLE IF NOT EXISTS event_dispositions (
    event_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, ignored INTEGER NOT NULL CHECK(ignored IN (0,1))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS review_measurements (
    id TEXT PRIMARY KEY,event_id TEXT NOT NULL,kind TEXT NOT NULL,recorded_at TEXT NOT NULL,
    revision INTEGER,payload_json TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS review_measurements_event_idx ON review_measurements(event_id,recorded_at);
  CREATE TABLE IF NOT EXISTS review_export_requests (
    request_id TEXT PRIMARY KEY, case_id TEXT NOT NULL, background INTEGER NOT NULL, started_at INTEGER NOT NULL, payload TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS review_export_case ON review_export_requests(case_id, background, started_at DESC);
  CREATE INDEX IF NOT EXISTS review_export_list ON review_export_requests(background, started_at DESC);
  CREATE TABLE IF NOT EXISTS local_preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  PRAGMA optimize;
`;

// Keep this contract in sync with SCHEMA and the v7 history migration. A
// version stamp alone does not establish that an existing index is complete.
const sharedV7Columns = {
  scan_roots: 'root_path last_scan_id status scan_started_at_ms scan_completed_at_ms discovered_count inserted_count updated_count unchanged_count removed_count error_message',
  media_files: 'opaque_id absolute_path root_path relative_path file_name extension media_kind mime_type size_bytes mtime_ms scan_generation metadata_json created_at_ms updated_at_ms',
  event_reviews: 'event_id revision updated_at draft_json status exports_json',
  event_dispositions: 'event_id fingerprint ignored',
  review_measurements: 'id event_id kind recorded_at revision payload_json',
  review_export_requests: 'request_id case_id background started_at payload',
  local_preferences: 'key value',
  automatic_submission_jobs: 'id document',
  manual_archive_jobs: 'id document',
  case_offline_referrals: 'case_id active note transferred_at reported_at updated_at',
  export_jobs: 'case_id payload',
  platform_result_history: 'id case_id export_id result note created_at',
  case_platform: 'case_id export_id result note updated_at',
  case_commands: 'request_id case_id command created_at',
  import_batch_items: 'batch_id case_id is_new created_at',
  case_history: 'case_id event_id source_path source_fingerprint root_path relative_path file_name event_time original_photo_time latest_review_revision latest_review_status ignored source_available first_seen_at_ms last_seen_at_ms updated_at_ms summary_json',
  case_source_links: 'case_id source_case_id source_photo_id request_id',
  case_submissions: 'case_id submission_status submitted_at receipt note updated_at',
  submission_records: 'submission_id case_id export_id platform submitted_at recorded_at note',
  submission_attachments: 'attachment_id submission_id kind local_path mime_type byte_size content_hash created_at',
  case_history_previews: 'case_id preview_key preview_kind path source_fingerprint mime_type size_bytes mtime_ms created_at_ms',
};

const sharedV7Indexes = [
  'media_files_root_idx', 'media_files_scan_idx', 'review_measurements_event_idx',
  'review_export_case', 'review_export_list', 'case_history_event_idx',
  'case_history_time_idx', 'case_history_status_idx', 'case_history_source_idx',
  'case_source_links_source_idx', 'submission_records_case_idx',
  'submission_records_export_idx', 'submission_attachments_submission_idx',
];

export class SharedDatabaseError extends Error {
  readonly reason: 'busy' | 'incompatible' | 'invalid';

  constructor(reason: 'busy' | 'incompatible' | 'invalid') {
    super('MyGo shared database startup failed.');
    this.reason = reason;
  }
}

function sharedDatabaseError(error: unknown): SharedDatabaseError {
  if (error instanceof SharedDatabaseError) return error;
  if (error instanceof Error && 'errcode' in error && typeof error.errcode === 'number') {
    const primary = error.errcode & 255;
    if (primary === 5 || primary === 6) return new SharedDatabaseError('busy'); // SQLITE_BUSY, SQLITE_LOCKED
    if (primary === 11 || primary === 26) return new SharedDatabaseError('incompatible'); // SQLITE_CORRUPT, SQLITE_NOTADB
  }
  return new SharedDatabaseError('invalid');
}

function existingSharedDatabase(path: string): URL {
  if (!isAbsolute(path) || realpathSync.native(path) !== path) {
    throw new SharedDatabaseError('invalid');
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const info = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (!info && suffix) continue;
    if (!info?.isFile() || info.nlink !== 1) throw new SharedDatabaseError('invalid');
  }
  // SQLite must fail if the existing file disappears before it opens.
  const url = pathToFileURL(path);
  url.searchParams.set('mode', 'rw');
  return url;
}

function verifySharedDatabase(database: DatabaseSync): void {
  // Taking the exclusive lock before the first WAL access lets SQLite retain
  // the file lock across transactions, including against normal WAL readers.
  database.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
  if (database.prepare('PRAGMA user_version').get()?.user_version !== 7) {
    throw new SharedDatabaseError('incompatible');
  }
  const objects = database.prepare('SELECT type, name FROM main.sqlite_schema').all();
  const tables = new Set(objects.filter(({ type }) => type === 'table').map(({ name }) => name));
  const indexes = new Set(objects.filter(({ type }) => type === 'index').map(({ name }) => name));
  const columns = database.prepare("SELECT name, pk FROM pragma_table_xinfo(?, 'main') WHERE hidden = 0");
  for (const [table, required] of Object.entries(sharedV7Columns)) {
    if (!tables.has(table)) throw new SharedDatabaseError('incompatible');
    const fields = required.split(' ');
    const actual = new Map(columns.all(table).map(({ name, pk }) => [name, pk]));
    // The contract lists each primary key first, including both composite keys.
    const keyLength = table === 'import_batch_items' || table === 'case_history_previews' ? 2 : 1;
    if (!fields.every((name, index) => actual.get(name) === (index < keyLength ? index + 1 : 0))) {
      throw new SharedDatabaseError('incompatible');
    }
  }
  if (!sharedV7Indexes.every(name => indexes.has(name))) {
    throw new SharedDatabaseError('incompatible');
  }
  const uniqueKeys = database.prepare(`
    SELECT group_concat(name, ' ') AS columns FROM (
      SELECT indexes.name AS index_name, columns.name
      FROM pragma_index_list(?, 'main') AS indexes
      JOIN pragma_index_info(indexes.name, 'main') AS columns
      WHERE indexes."unique" = 1 AND indexes.partial = 0
      ORDER BY indexes.name, columns.seqno
    ) GROUP BY index_name
  `);
  for (const [table, key] of [
    ['media_files', 'absolute_path'], ['case_history', 'event_id'],
    ['case_source_links', 'request_id'], ['submission_attachments', 'submission_id content_hash'],
  ]) {
    if (!uniqueKeys.all(table).some(({ columns }) => columns === key)) {
      throw new SharedDatabaseError('incompatible');
    }
  }
  database.exec('PRAGMA synchronous = NORMAL;');
}

/**
 * Produces the canonical storage key used by the local index.
 *
 * This intentionally does not call realpath: callers can normalize paths before
 * they exist, while the scanner separately verifies that selected roots and
 * discovered entries are not symbolic links.
 */
export function normalizeAbsolutePath(
  input: string,
  basePath = process.cwd(),
): string {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new TypeError('Path must be a non-empty string.');
  }
  if (input.includes('\0')) {
    throw new TypeError('Path cannot contain a null byte.');
  }

  const absolute = isAbsolute(input) ? input : resolve(basePath, input);
  return normalize(absolute).normalize('NFC');
}

export function isPathInside(rootPath: string, candidatePath: string): boolean {
  const root = normalizeAbsolutePath(rootPath);
  const candidate = normalizeAbsolutePath(candidatePath);
  const relativePath = relative(root, candidate);
  return (
    relativePath.length > 0 &&
    relativePath !== '..' &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

function integer(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative finite number.`);
  }
  return Math.trunc(value);
}

function numberFromSql(
  value: string | number | bigint | Uint8Array | null,
): number {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return value;
  throw new TypeError('Unexpected non-numeric value in local media index.');
}

function stringFromSql(
  value: string | number | bigint | Uint8Array | null,
): string {
  if (typeof value === 'string') return value;
  throw new TypeError('Unexpected non-string value in local media index.');
}

function parseMetadata(
  value: string | number | bigint | Uint8Array | null,
): unknown {
  if (value === null) return null;
  if (typeof value !== 'string') return null;

  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function mediaFromRow(row: MediaRow): IndexedMediaFile {
  return {
    id: stringFromSql(row.opaque_id),
    path: stringFromSql(row.absolute_path),
    rootPath: stringFromSql(row.root_path),
    relativePath: stringFromSql(row.relative_path),
    name: stringFromSql(row.file_name),
    extension: stringFromSql(row.extension),
    kind: stringFromSql(row.media_kind) as MediaKind,
    mimeType: stringFromSql(row.mime_type),
    size: numberFromSql(row.size_bytes),
    mtimeMs: numberFromSql(row.mtime_ms),
    metadata: parseMetadata(row.metadata_json),
    createdAtMs: numberFromSql(row.created_at_ms),
    updatedAtMs: numberFromSql(row.updated_at_ms),
  };
}

function rootFromRow(row: MediaRow): ScanRootRecord {
  return {
    rootPath: stringFromSql(row.root_path),
    lastScanId: stringFromSql(row.last_scan_id),
    status: stringFromSql(row.status) as ScanRootStatus,
    startedAtMs: numberFromSql(row.scan_started_at_ms),
    completedAtMs:
      row.scan_completed_at_ms === null
        ? null
        : numberFromSql(row.scan_completed_at_ms),
    discovered: numberFromSql(row.discovered_count),
    inserted: numberFromSql(row.inserted_count),
    updated: numberFromSql(row.updated_count),
    unchanged: numberFromSql(row.unchanged_count),
    removed: numberFromSql(row.removed_count),
    error: row.error_message === null ? null : stringFromSql(row.error_message),
  };
}

function nullableString(value: string | number | bigint | Uint8Array | null): string | null {
  return typeof value === 'string' ? value : null;
}

function nullableNumber(value: string | number | bigint | Uint8Array | null): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function jsonObject(value: string | number | bigint | Uint8Array | null): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function jsonArray(value: string | number | bigint | Uint8Array | null): unknown[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Internal form retained by the local backend; localPath never crosses the HTTP boundary. */
export interface SubmissionAttachmentStorage extends SubmissionAttachment {
  localPath: string;
}

function submissionAttachmentKind(value: string | null): SubmissionAttachmentKind {
  if (value === 'platform_receipt' || value === 'processing_result' || value === 'other') return value;
  return 'submission_screenshot';
}

function submissionMimeType(value: string | null): SubmissionAttachment['mimeType'] {
  if (value === 'image/png' || value === 'image/webp') return value;
  return 'image/jpeg';
}

function submissionAttachmentFromRow(row: MediaRow): SubmissionAttachmentStorage {
  return {
    attachmentId: stringFromSql(row.attachment_id),
    submissionId: stringFromSql(row.submission_id),
    kind: submissionAttachmentKind(nullableString(row.kind)),
    localPath: stringFromSql(row.local_path),
    mimeType: submissionMimeType(nullableString(row.mime_type)),
    byteSize: numberFromSql(row.byte_size),
    contentHash: stringFromSql(row.content_hash),
    createdAt: stringFromSql(row.created_at),
    // The route fills this with its case/submission URL. Keep storage rows
    // path-only here so the index remains independent of HTTP routing.
    url: '',
  };
}

function submissionRecordFromRow(row: MediaRow, attachments: SubmissionAttachmentStorage[]): SubmissionRecord {
  return {
    submissionId: stringFromSql(row.submission_id),
    caseId: stringFromSql(row.case_id),
    exportId: nullableString(row.export_id),
    platform: stringFromSql(row.platform),
    submittedAt: nullableString(row.submitted_at),
    recordedAt: stringFromSql(row.recorded_at),
    note: nullableString(row.note),
    attachments,
  };
}

/** Normalize history bounds to instants while keeping date-only UI filters inclusive. */
function historyTimeBoundary(value: string, endOfDay: boolean): string {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    return `${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+08:00`;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : trimmed;
}

/**
 * Synchronous SQLite-backed index. Only derived metadata is written; media files
 * are never opened for writing by this class.
 */
export class MediaIndex {
  readonly databasePath: string;

  private readonly database: DatabaseSync;
  private readonly findByPathStatement: StatementSync;
  private readonly findByIdStatement: StatementSync;
  private readonly upsertFileStatement: StatementSync;
  private readonly listByRootStatement: StatementSync;

  constructor(
    databasePath = resolve(process.cwd(), '.data', 'media-index.sqlite'),
    { sharedExisting = false }: { sharedExisting?: boolean } = {},
  ) {
    this.databasePath = sharedExisting ? databasePath : normalizeAbsolutePath(databasePath);
    const fileExisted = !sharedExisting && existsSync(this.databasePath);
    try {
      if (!sharedExisting) mkdirSync(dirname(this.databasePath), { recursive: true });
      this.database = new DatabaseSync(
        sharedExisting ? existingSharedDatabase(this.databasePath) : this.databasePath,
        { allowExtension: false, enableForeignKeyConstraints: true, timeout: 2_500 },
      );
    } catch (error) {
      throw sharedExisting ? sharedDatabaseError(error) : error;
    }
    try {
      if (sharedExisting) {
        verifySharedDatabase(this.database);
      } else {
        // Back up an existing database before attempting any schema writes.
        migrateHistorySchema(this.database, this.databasePath, { fileExisted });
        this.database.exec(SCHEMA);
        this.database.exec('CREATE TABLE IF NOT EXISTS automatic_submission_jobs (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
        this.database.exec('CREATE TABLE IF NOT EXISTS manual_archive_jobs (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
        this.database.exec(`CREATE TABLE IF NOT EXISTS case_offline_referrals (
          case_id TEXT PRIMARY KEY REFERENCES case_history(case_id), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
          note TEXT NOT NULL, transferred_at TEXT NOT NULL, reported_at TEXT, updated_at TEXT NOT NULL
        ) STRICT`);
      }
      this.database.function('case_stage', (ignored, draft, exports, submitted, bound, result) => {
        return resolveCaseState({ ignored: ignored === 1, draft: typeof draft === 'string' ? JSON.parse(draft) : null,
          exports: typeof exports === 'string' ? JSON.parse(exports) : [], submitted: submitted === 'submitted',
          boundExport: typeof bound === 'string' ? bound : null, result: typeof result === 'string' ? result : null });
      });
      this.findByPathStatement = this.database.prepare(
        'SELECT * FROM media_files WHERE absolute_path = ?',
      );
      this.findByIdStatement = this.database.prepare(
        'SELECT * FROM media_files WHERE opaque_id = ?',
      );
      this.listByRootStatement = this.database.prepare(
        'SELECT * FROM media_files WHERE root_path = ? ORDER BY relative_path COLLATE NOCASE',
      );
      this.upsertFileStatement = this.database.prepare(`
        INSERT INTO media_files (
          opaque_id,
          absolute_path,
          root_path,
          relative_path,
          file_name,
          extension,
          media_kind,
          mime_type,
          size_bytes,
          mtime_ms,
          scan_generation,
          metadata_json,
          created_at_ms,
          updated_at_ms
        ) VALUES (
          $opaqueId,
          $absolutePath,
          $rootPath,
          $relativePath,
          $fileName,
          $extension,
          $mediaKind,
          $mimeType,
          $sizeBytes,
          $mtimeMs,
          $scanGeneration,
          NULL,
          $nowMs,
          $nowMs
        )
        ON CONFLICT (absolute_path) DO UPDATE SET
          root_path = excluded.root_path,
          relative_path = excluded.relative_path,
          file_name = excluded.file_name,
          extension = excluded.extension,
          media_kind = excluded.media_kind,
          mime_type = excluded.mime_type,
          scan_generation = excluded.scan_generation,
          metadata_json = CASE
            WHEN media_files.size_bytes <> excluded.size_bytes
              OR media_files.mtime_ms <> excluded.mtime_ms
            THEN NULL
            ELSE media_files.metadata_json
          END,
          updated_at_ms = CASE
            WHEN media_files.size_bytes <> excluded.size_bytes
              OR media_files.mtime_ms <> excluded.mtime_ms
            THEN excluded.updated_at_ms
            ELSE media_files.updated_at_ms
          END,
          size_bytes = excluded.size_bytes,
          mtime_ms = excluded.mtime_ms
      `);
    } catch (error) {
      this.database.close();
      throw sharedExisting ? sharedDatabaseError(error) : error;
    }
  }

  close(): void {
    if (this.database.isOpen) this.database.close();
  }

  /**
   * Keep the durable case-history projection in step with the source index.
   * This is deliberately public so a scan response can record its calibrated
   * event time without making the renderer scan the card again.
   */
  syncCaseHistory(
    eventId: string,
    cachePhoto = true,
    anchorMeta?: { anchorKind?: 'photo' | 'video'; anchorOffsetSeconds?: number; anchorReason?: string },
  ): void {
    const media = this.getMediaById(eventId);
    const current = this.database
      .prepare('SELECT * FROM case_history WHERE case_id=?')
      .get(eventId) as MediaRow | undefined;
    const review = (() => {
      try { return this.getReview(eventId); } catch { return null; }
    })();
    const disposition = this.database
      .prepare('SELECT fingerprint,ignored FROM event_dispositions WHERE event_id=?')
      .get(eventId) as MediaRow | undefined;
    const storedIgnored = nullableNumber(disposition?.ignored ?? null) === 1;
    const ignored = media
      ? storedIgnored && nullableString(disposition?.fingerprint ?? null) === this.fingerprint(media)
      : storedIgnored;

    const isVideoCase = media?.kind === 'video' && (
      anchorMeta?.anchorKind === 'video' ||
      Boolean(current) ||
      Boolean(review) ||
      Boolean(disposition)
    );
    if (media && (media.kind === 'photo' || isVideoCase)) {
      const metadata = media.metadata && typeof media.metadata === 'object'
        ? media.metadata as { capturedAt?: unknown }
        : null;
      const capturedAt = typeof metadata?.capturedAt === 'string' ? metadata.capturedAt : null;
      const eventTime = typeof review?.draft.eventTime === 'string'
        ? activeExport(review.draft, review.exports)?.evidenceEventTime ?? this.evidenceTimingForDraft(review.draft)?.eventTime ?? review.draft.eventTime
        : nullableString(current?.event_time ?? null) ?? capturedAt;
      const originalPhotoTime = review?.draft.originalPhotoTime ?? (media.kind === 'photo' ? capturedAt : null) ?? nullableString(current?.original_photo_time ?? null);
      const fields = review?.draft.fields ?? null;
      const prevSummary = jsonObject(current?.summary_json ?? null);
      const resolvedAnchorKind = anchorMeta?.anchorKind ?? (typeof prevSummary.anchorKind === 'string' ? prevSummary.anchorKind : media.kind);
      const summary = JSON.stringify({
        ...prevSummary,
        fields,
        sizeBytes: media.size,
        mtimeMs: media.mtimeMs,
        ...(resolvedAnchorKind === 'video' ? { anchorKind: 'video' } : {}),
        ...(anchorMeta?.anchorOffsetSeconds !== undefined ? { anchorOffsetSeconds: anchorMeta.anchorOffsetSeconds } : {}),
        ...(anchorMeta?.anchorReason ? { anchorReason: anchorMeta.anchorReason } : {}),
      });
      const now = Date.now();
      this.database.prepare(`INSERT INTO case_history(
          case_id,event_id,source_path,source_fingerprint,root_path,relative_path,file_name,
          event_time,original_photo_time,latest_review_revision,latest_review_status,ignored,
          source_available,first_seen_at_ms,last_seen_at_ms,updated_at_ms,summary_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(case_id) DO UPDATE SET
          event_id=excluded.event_id,
          source_path=excluded.source_path,
          source_fingerprint=excluded.source_fingerprint,
          root_path=excluded.root_path,
          relative_path=excluded.relative_path,
          file_name=excluded.file_name,
          event_time=COALESCE(excluded.event_time,case_history.event_time),
          original_photo_time=COALESCE(excluded.original_photo_time,case_history.original_photo_time),
          latest_review_revision=excluded.latest_review_revision,
          latest_review_status=excluded.latest_review_status,
          ignored=excluded.ignored,
          source_available=1,
          last_seen_at_ms=excluded.last_seen_at_ms,
          updated_at_ms=excluded.updated_at_ms,
          summary_json=excluded.summary_json`)
        .run(
          eventId,
          eventId,
          media.path,
          this.fingerprint(media),
          media.rootPath,
          media.relativePath,
          media.name,
          eventTime,
          originalPhotoTime,
          review?.revision ?? 0,
          review?.status ?? 'unreviewed',
          ignored ? 1 : 0,
          1,
          nullableNumber(current?.first_seen_at_ms ?? null) ?? now,
          now,
          now,
          summary,
        );
    } else if (current || review || disposition) {
      const eventTime = (review ? activeExport(review.draft, review.exports)?.evidenceEventTime ?? this.evidenceTimingForDraft(review.draft)?.eventTime ?? review.draft.eventTime : null) ?? nullableString(current?.event_time ?? null);
      const originalPhotoTime = review?.draft.originalPhotoTime ?? nullableString(current?.original_photo_time ?? null);
      const existingSummary = jsonObject(current?.summary_json ?? null);
      const summary = JSON.stringify({ ...existingSummary, fields: review?.draft.fields ?? existingSummary.fields ?? null });
      const now = Date.now();
      this.database.prepare(`INSERT INTO case_history(
          case_id,event_id,source_path,source_fingerprint,root_path,relative_path,file_name,
          event_time,original_photo_time,latest_review_revision,latest_review_status,ignored,
          source_available,first_seen_at_ms,last_seen_at_ms,updated_at_ms,summary_json
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(case_id) DO UPDATE SET
          event_time=COALESCE(excluded.event_time,case_history.event_time),
          original_photo_time=COALESCE(excluded.original_photo_time,case_history.original_photo_time),
          latest_review_revision=excluded.latest_review_revision,
          latest_review_status=excluded.latest_review_status,
          ignored=excluded.ignored,
          source_available=0,
          last_seen_at_ms=excluded.last_seen_at_ms,
          updated_at_ms=excluded.updated_at_ms,
          summary_json=excluded.summary_json`)
        .run(
          eventId,
          eventId,
          nullableString(current?.source_path ?? null),
          nullableString(current?.source_fingerprint ?? null),
          nullableString(current?.root_path ?? null),
          nullableString(current?.relative_path ?? null),
          nullableString(current?.file_name ?? null),
          eventTime,
          originalPhotoTime,
          review?.revision ?? nullableNumber(current?.latest_review_revision ?? null) ?? 0,
          review?.status ?? nullableString(current?.latest_review_status ?? null) ?? 'unreviewed',
          ignored ? 1 : 0,
          0,
          nullableNumber(current?.first_seen_at_ms ?? null) ?? now,
          now,
          now,
          summary,
        );
    }
    // Video rows can be hydrated before a photo/event row exists.  The
    // submission table intentionally references case_history, so do not try
    // to create a child row for a media-only update.
    // Use INSERT ... SELECT so a media-only update cannot race a history-row
    // prune between the existence check and the FK insert.
    this.database.prepare(`INSERT INTO case_submissions(case_id,submission_status,submitted_at,receipt,note,updated_at)
      SELECT ?, 'not_submitted', NULL, NULL, NULL, ?
      WHERE EXISTS (SELECT 1 FROM case_history WHERE case_id=?)
      ON CONFLICT(case_id) DO NOTHING`).run(eventId, new Date().toISOString(), eventId);
    if (cachePhoto && media?.kind === 'photo' && this.database.prepare('SELECT 1 FROM case_history WHERE case_id=?').get(eventId)) {
      this.cacheHistoryPhoto(media);
    }
    const linkedCases = this.database.prepare('SELECT case_id FROM case_source_links WHERE source_photo_id=? AND case_id<>?')
      .all(eventId, eventId) as MediaRow[];
    for (const linked of linkedCases) this.syncCaseHistory(stringFromSql(linked.case_id), cachePhoto);
  }

  /**
   * Keep one bounded, authenticated copy of an event photo for offline case
   * cards. This is intentionally best effort: a failed cache write must not
   * make a scan or review save fail. Video bytes are never copied here.
   */
  private cacheHistoryPhoto(media: IndexedMediaFile): void {
    if (media.kind !== 'photo' || media.size < 0 || media.size > MAX_HISTORY_PREVIEW_BYTES) return;
    const extension = media.extension.toLowerCase();
    if (!['jpg', 'jpeg', 'png'].includes(extension)) return;
    let temporary: string | null = null;
    try {
      const info = lstatSync(media.path);
      const canonical = realpathSync(media.path);
      if (!info.isFile() || info.isSymbolicLink() || normalizeAbsolutePath(canonical) !== media.path ||
          info.size !== media.size || Math.trunc(info.mtimeMs) !== Math.trunc(media.mtimeMs)) return;
      const directory = resolve(dirname(this.databasePath), '.history-previews');
      mkdirSync(directory, { recursive: true });
      const path = resolve(directory, `${media.id}.${extension}`);
      const sourceFingerprint = this.fingerprint(media);
      const existing = this.database.prepare(
        'SELECT path,source_fingerprint FROM case_history_previews WHERE case_id=? AND preview_key=?',
      ).get(media.id, 'thumbnail') as MediaRow | undefined;
      if (nullableString(existing?.path ?? null) === path &&
          nullableString(existing?.source_fingerprint ?? null) === sourceFingerprint &&
          existsSync(path)) return;
      temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
      copyFileSync(media.path, temporary);
      // The indexed stat can race a file that is still being written on an SD
      // card. Never make an over-limit or partial copy durable.
      const copied = lstatSync(temporary);
      if (!copied.isFile() || copied.size !== info.size || copied.size > MAX_HISTORY_PREVIEW_BYTES) {
        unlinkSync(temporary);
        temporary = null;
        return;
      }
      renameSync(temporary, path);
      temporary = null;
      const cached = lstatSync(path);
      if (!cached.isFile() || cached.size !== info.size || cached.size > MAX_HISTORY_PREVIEW_BYTES) {
        unlinkSync(path);
        return;
      }
      this.database.prepare(`INSERT INTO case_history_previews(
          case_id,preview_key,preview_kind,path,source_fingerprint,mime_type,size_bytes,mtime_ms,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(case_id,preview_key) DO UPDATE SET
          preview_kind=excluded.preview_kind,path=excluded.path,
          source_fingerprint=excluded.source_fingerprint,mime_type=excluded.mime_type,
          size_bytes=excluded.size_bytes,mtime_ms=excluded.mtime_ms,created_at_ms=excluded.created_at_ms`)
        .run(media.id, 'thumbnail', 'thumbnail', path, sourceFingerprint, media.mimeType,
          cached.size, Math.trunc(cached.mtimeMs), Date.now());
    } catch {
      // Best effort. A missing SD card, an unsupported image, or a read-only
      // cache directory leaves the durable history row usable as text.
      if (temporary && existsSync(temporary)) {
        try { unlinkSync(temporary); } catch { /* Ignore cache cleanup failures. */ }
      }
    }
  }

  /**
   * Async counterpart to `cacheHistoryPhoto` for scans and hydration so photo
   * preview copies do not block the Node.js event loop.
   */
  async cacheHistoryPhotoAsync(mediaOrId: IndexedMediaFile | string): Promise<void> {
    if (!this.database.isOpen) return;
    const media = typeof mediaOrId === 'string' ? this.getMediaById(mediaOrId) : mediaOrId;
    if (!media || media.kind !== 'photo' || media.size < 0 || media.size > MAX_HISTORY_PREVIEW_BYTES) return;
    const extension = media.extension.toLowerCase();
    if (!['jpg', 'jpeg', 'png'].includes(extension)) return;
    if (!this.database.prepare('SELECT 1 FROM case_history WHERE case_id=?').get(media.id)) return;
    let temporary: string | null = null;
    try {
      const info = await lstat(media.path);
      if (!info.isFile() || info.isSymbolicLink()) return;
      const canonical = await realpath(media.path);
      if (normalizeAbsolutePath(canonical) !== media.path ||
          info.size !== media.size || Math.trunc(info.mtimeMs) !== Math.trunc(media.mtimeMs)) return;
      if (!this.database.isOpen) return;
      const directory = resolve(dirname(this.databasePath), '.history-previews');
      await mkdir(directory, { recursive: true });
      const path = resolve(directory, `${media.id}.${extension}`);
      const sourceFingerprint = this.fingerprint(media);
      if (!this.database.isOpen) return;
      const existing = this.database.prepare(
        'SELECT path,source_fingerprint FROM case_history_previews WHERE case_id=? AND preview_key=?',
      ).get(media.id, 'thumbnail') as MediaRow | undefined;
      if (nullableString(existing?.path ?? null) === path &&
          nullableString(existing?.source_fingerprint ?? null) === sourceFingerprint) {
        try {
          await access(path);
          return;
        } catch {
          // Cached preview file is missing on disk; recreate it below.
        }
      }
      temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
      await copyFile(media.path, temporary);
      if (!this.database.isOpen) return;
      // The indexed stat can race a file that is still being written on an SD
      // card. Never make an over-limit or partial copy durable.
      const copied = await lstat(temporary);
      if (!copied.isFile() || copied.size !== info.size || copied.size > MAX_HISTORY_PREVIEW_BYTES) {
        return;
      }
      await rename(temporary, path);
      temporary = null;
      const cached = await lstat(path);
      if (!cached.isFile() || cached.size !== info.size || cached.size > MAX_HISTORY_PREVIEW_BYTES) {
        await unlink(path);
        return;
      }
      if (!this.database.isOpen) return;
      this.database.prepare(`INSERT INTO case_history_previews(
          case_id,preview_key,preview_kind,path,source_fingerprint,mime_type,size_bytes,mtime_ms,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(case_id,preview_key) DO UPDATE SET
          preview_kind=excluded.preview_kind,path=excluded.path,
          source_fingerprint=excluded.source_fingerprint,mime_type=excluded.mime_type,
          size_bytes=excluded.size_bytes,mtime_ms=excluded.mtime_ms,created_at_ms=excluded.created_at_ms`)
        .run(media.id, 'thumbnail', 'thumbnail', path, sourceFingerprint, media.mimeType,
          cached.size, Math.trunc(cached.mtimeMs), Date.now());
    } catch {
      // Best effort. A missing SD card, an unsupported image, or a read-only
      // cache directory leaves the durable history row usable as text.
    } finally {
      if (temporary) {
        try { await unlink(temporary); } catch { /* Ignore cache cleanup failures. */ }
      }
    }
  }

  cacheVideoPreview(caseId: string, video: IndexedMediaFile, jpegBytes: Buffer): { path: string; mimeType: string; sizeBytes: number; mtimeMs: number } | null {
    if (video.kind !== 'video' || !jpegBytes.length || jpegBytes.length > MAX_HISTORY_PREVIEW_BYTES) return null;
    let temporary: string | null = null;
    try {
      const directory = resolve(dirname(this.databasePath), '.history-previews');
      mkdirSync(directory, { recursive: true });
      const target = resolve(directory, `${caseId}.jpg`);
      temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(temporary, jpegBytes);
      renameSync(temporary, target);
      temporary = null;
      const cached = lstatSync(target);
      if (!cached.isFile() || cached.size > MAX_HISTORY_PREVIEW_BYTES) {
        unlinkSync(target);
        return null;
      }
      const sourceFingerprint = this.fingerprint(video);
      this.database.prepare(`INSERT INTO case_history_previews(
          case_id,preview_key,preview_kind,path,source_fingerprint,mime_type,size_bytes,mtime_ms,created_at_ms)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(case_id,preview_key) DO UPDATE SET
          preview_kind=excluded.preview_kind,path=excluded.path,
          source_fingerprint=excluded.source_fingerprint,mime_type=excluded.mime_type,
          size_bytes=excluded.size_bytes,mtime_ms=excluded.mtime_ms,created_at_ms=excluded.created_at_ms`)
        .run(caseId, 'thumbnail', 'thumbnail', target, sourceFingerprint, 'image/jpeg',
          cached.size, Math.trunc(cached.mtimeMs), Date.now());
      return { path: target, mimeType: 'image/jpeg', sizeBytes: cached.size, mtimeMs: cached.mtimeMs };
    } catch {
      if (temporary && existsSync(temporary)) {
        try { unlinkSync(temporary); } catch { /* Ignore cache cleanup failures. */ }
      }
      return null;
    }
  }

  private historyStorageRow(row: MediaRow): HistoryStorageRow {
    const eventId = nullableString(row.event_id) ?? nullableString(row.case_id) ?? '';
    let review: ReviewRecord | null = null;
    try { review = eventId ? this.getReview(eventId) : null; } catch { review = null; }
    const exports = review?.exports ?? jsonArray(row.exports_json).filter((value): value is ReviewExport => {
      return Boolean(value && typeof value === 'object' && typeof (value as Partial<ReviewExport>).caseId === 'string');
    }) as ReviewExport[];
    const statusValue = nullableString(row.latest_review_status) ?? review?.status ?? 'unreviewed';
    const latestReviewStatus: ReviewRecord['status'] = ['unreviewed', 'confirmed', 'skipped', 'exported'].includes(statusValue)
      ? statusValue as ReviewRecord['status']
      : 'unreviewed';
    const submitted = nullableString(row.submission_status) === 'submitted';
    const submission: CaseSubmission = {
      status: submitted ? 'submitted' : 'not_submitted',
      submittedAt: nullableString(row.submitted_at),
      receipt: nullableString(row.receipt),
      note: nullableString(row.note),
      updatedAt: nullableString(row.submission_updated_at) ?? new Date(0).toISOString(),
    };
    const previewRows = this.database
      .prepare('SELECT preview_key,preview_kind,path,source_fingerprint,mime_type,size_bytes,mtime_ms,created_at_ms FROM case_history_previews WHERE case_id=? ORDER BY preview_key')
      .all(nullableString(row.case_id) ?? eventId) as MediaRow[];
    const previews: HistoryStoragePreview[] = previewRows.map(item => ({
      previewKey: nullableString(item.preview_key) ?? '',
      previewKind: (nullableString(item.preview_kind) ?? 'thumbnail') as HistoryStoragePreview['previewKind'],
      path: nullableString(item.path) ?? '',
      sourceFingerprint: nullableString(item.source_fingerprint),
      mimeType: nullableString(item.mime_type) ?? 'image/jpeg',
      sizeBytes: nullableNumber(item.size_bytes),
      mtimeMs: nullableNumber(item.mtime_ms),
      createdAtMs: nullableNumber(item.created_at_ms) ?? 0,
    }));
    const offlineReferral = this.getOfflineReferral(eventId);
    const platform = this.database.prepare('SELECT export_id,result,note,updated_at FROM case_platform WHERE case_id=?').get(eventId) as MediaRow | undefined;
    const currentExport = review ? activeExport(review.draft, exports) : undefined;
    return {
      caseId: nullableString(row.case_id) ?? eventId,
      eventId,
      sourcePath: nullableString(row.source_path),
      sourceFingerprint: nullableString(row.source_fingerprint),
      rootPath: nullableString(row.root_path),
      relativePath: nullableString(row.relative_path),
      fileName: nullableString(row.file_name),
      eventTime: nullableString(row.event_time),
      originalPhotoTime: nullableString(row.original_photo_time),
      latestReviewRevision: nullableNumber(row.latest_review_revision) ?? review?.revision ?? 0,
      offlineReferral,
      workflowState: resolveCaseState({offlineReferral,ignored: nullableNumber(row.ignored) === 1, draft: review?.draft ?? null, exports, submitted,
        boundExport: nullableString(platform?.export_id ?? null),
        result: nullableString(platform?.result ?? null)}),
      platformReview: currentExport && platform?.export_id === currentExport.caseId && (platform.result === 'approved' || platform.result === 'rejected')
        ? {exportId: currentExport.caseId, result: platform.result, note: nullableString(platform.note), updatedAt: String(platform.updated_at)} : null,
      importedNew: row.imported_new === 1,
      latestReviewStatus,
      ignored: nullableNumber(row.ignored) === 1,
      sourceAvailable: nullableNumber(row.source_available) === 1,
      firstSeenAtMs: nullableNumber(row.first_seen_at_ms) ?? 0,
      lastSeenAtMs: nullableNumber(row.last_seen_at_ms) ?? 0,
      updatedAtMs: nullableNumber(row.updated_at_ms) ?? 0,
      summary: jsonObject(row.summary_json),
      review,
      exports,
      submission,
      previews,
    };
  }

  getHistoryCase(caseId: string): HistoryStorageRow | null {
    if (typeof caseId !== 'string' || caseId.length === 0 || caseId.length > 128) return null;
    const row = this.database.prepare(`SELECT h.*,r.draft_json AS exports_source_json,
        r.exports_json,s.submission_status,s.submitted_at,s.receipt,s.note,
        s.updated_at AS submission_updated_at
      FROM case_history h
      LEFT JOIN event_reviews r ON r.event_id=h.event_id
      LEFT JOIN case_submissions s ON s.case_id=h.case_id
      WHERE h.case_id=?`).get(caseId) as MediaRow | undefined;
    return row ? this.historyStorageRow(row) : null;
  }

  listHistoryCases(query: HistoryListQuery = {}): { rows: HistoryStorageRow[]; total: number; limit: number; offset: number } {
    const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50)));
    const offset = Math.min(10_000_000, Math.max(0, Math.trunc(query.offset ?? 0)));
    const values: Array<string | number> = [];
    const where: string[] = [];
    if (query.caseIds) {
      where.push('h.case_id IN (SELECT value FROM json_each(?))');
      values.push(JSON.stringify(query.caseIds));
    }
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 200) : '';
    if (search) {
      const pattern = `%${search.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
      where.push(`(h.case_id LIKE ? ESCAPE '\\' OR h.event_id LIKE ? ESCAPE '\\' OR COALESCE(h.file_name,'') LIKE ? ESCAPE '\\'
        OR COALESCE(h.relative_path,'') LIKE ? ESCAPE '\\' OR COALESCE(h.event_time,'') LIKE ? ESCAPE '\\' OR h.summary_json LIKE ? ESCAPE '\\' OR CASE WHEN json_valid(r.draft_json) THEN json_extract(r.draft_json,'$.fields') ELSE '' END LIKE ? ESCAPE '\\')`);
      values.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    }
    if (query.status && query.status !== 'all') {
      if (query.status === 'ignored') where.push('h.ignored=1');
      // Exported is a completed confirmed review in the case library. Keep
      // the explicit exported filter available while making the confirmed
      // tab include cases that have subsequently been exported.
      else if (query.status === 'awaiting_export') where.push("h.ignored=0 AND h.latest_review_status IN ('confirmed','exported') AND CASE WHEN json_valid(r.exports_json) THEN json_array_length(r.exports_json) ELSE 0 END=0");
      else if (query.status === 'exported') where.push("h.ignored=0 AND CASE WHEN json_valid(r.exports_json) THEN json_array_length(r.exports_json) ELSE 0 END>0");
      else if (query.status === 'confirmed') where.push("h.latest_review_status IN ('confirmed','exported')");
      else { where.push('h.latest_review_status=?'); values.push(query.status); }
    }
    if (query.ignored !== undefined) { where.push('h.ignored=?'); values.push(query.ignored ? 1 : 0); }
    if (query.submitted !== undefined) { where.push("COALESCE(s.submission_status,'not_submitted')=?"); values.push(query.submitted ? 'submitted' : 'not_submitted'); }
    if (typeof query.from === 'string' && query.from.trim()) {
      // SQLite text ordering is wrong when event timestamps carry different
      // offsets. julianday compares the stored instant and includes the lower
      // boundary exactly.
      where.push('julianday(h.event_time)>=julianday(?)');
      values.push(historyTimeBoundary(query.from, false));
    }
    if (typeof query.to === 'string' && query.to.trim()) {
      where.push('julianday(h.event_time)<=julianday(?)');
      values.push(historyTimeBoundary(query.to, true));
    }
    if(query.before) {where.push('julianday(h.event_time)<julianday(?)');values.push(historyTimeBoundary(query.before,false));}
    if (query.stage) { where.push("CASE WHEN o.active=1 THEN CASE WHEN o.reported_at IS NULL THEN 'offline_pending' ELSE 'offline_reported' END ELSE case_stage(h.ignored,r.draft_json,r.exports_json,s.submission_status,p.export_id,p.result) END=?"); values.push(query.stage); }
    if (query.batchId) { where.push('EXISTS (SELECT 1 FROM import_batch_items b WHERE b.case_id=h.case_id AND b.batch_id=?)'); values.push(query.batchId); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = this.database.prepare(`SELECT COUNT(*) AS count FROM case_history h LEFT JOIN event_reviews r ON r.event_id=h.event_id LEFT JOIN case_submissions s ON s.case_id=h.case_id LEFT JOIN case_platform p ON p.case_id=h.case_id LEFT JOIN case_offline_referrals o ON o.case_id=h.case_id ${clause}`).get(...values) as MediaRow;
    const total = nullableNumber(totalRow.count) ?? 0;
    const sortFields: Record<string,string> = {eventTime: 'julianday(h.event_time)', ...Object.fromEntries(['plate','road','violationType'].map(field => [field, `NULLIF(COALESCE(json_extract(r.draft_json,'$.fields.${field}'),json_extract(h.summary_json,'$.fields.${field}')),'')`]))};
    const sortColumn = sortFields[query.sort ?? 'eventTime'] ?? sortFields.eventTime;
    const sortDirection = query.direction === 'asc' ? 'ASC' : 'DESC';
    const rows = this.database.prepare(`SELECT h.*,r.draft_json AS exports_source_json,
        r.exports_json,s.submission_status,s.submitted_at,s.receipt,s.note,
        s.updated_at AS submission_updated_at
      FROM case_history h
      LEFT JOIN event_reviews r ON r.event_id=h.event_id
      LEFT JOIN case_submissions s ON s.case_id=h.case_id
      LEFT JOIN case_platform p ON p.case_id=h.case_id
      LEFT JOIN case_offline_referrals o ON o.case_id=h.case_id
      ${clause}
      ORDER BY ${sortColumn} IS NULL ASC,${sortColumn} ${sortDirection},h.case_id ASC LIMIT ? OFFSET ?`).all(...values, limit, offset) as MediaRow[];
    return { rows: rows.map(row => { const item=this.historyStorageRow(row); if(query.batchId) item.importedNew=Boolean((this.database.prepare('SELECT is_new FROM import_batch_items WHERE batch_id=? AND case_id=?').get(query.batchId,item.caseId) as MediaRow|undefined)?.is_new); return item; }), total, limit, offset };
  }

  /** Compact statistics read: no case hydration, source scans, OCR or signed URLs. */
  statisticsRecords(): StatisticsRecord[] {
    const rows = this.database.prepare(`WITH committed AS (
      SELECT sr.*, COALESCE(sr.submitted_at,cs.submitted_at,sr.recorded_at) AS effective_at
      FROM submission_records sr LEFT JOIN case_submissions cs ON cs.case_id=sr.case_id
      WHERE sr.submitted_at IS NOT NULL
        OR (cs.submission_status='submitted' AND julianday(sr.recorded_at)<=julianday(cs.updated_at))
    ), latest AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY case_id ORDER BY julianday(effective_at) DESC, recorded_at DESC, submission_id DESC) AS rank
      FROM committed
    ), first AS (
      SELECT case_id, MIN(julianday(effective_at)) AS first_jd FROM committed GROUP BY case_id
    ) SELECT h.case_id,h.event_id,h.event_time,
      COALESCE(json_extract(CASE WHEN json_valid(r.draft_json) THEN r.draft_json ELSE '{}' END,'$.fields.plate'),json_extract(CASE WHEN json_valid(h.summary_json) THEN h.summary_json ELSE '{}' END,'$.fields.plate'),'') AS plate,
      COALESCE(json_extract(CASE WHEN json_valid(r.draft_json) THEN r.draft_json ELSE '{}' END,'$.fields.road'),json_extract(CASE WHEN json_valid(h.summary_json) THEN h.summary_json ELSE '{}' END,'$.fields.road'),'') AS road,
      COALESCE(json_extract(CASE WHEN json_valid(r.draft_json) THEN r.draft_json ELSE '{}' END,'$.fields.violationType'),json_extract(CASE WHEN json_valid(h.summary_json) THEN h.summary_json ELSE '{}' END,'$.fields.violationType'),'') AS violation_type,
      COALESCE(json_extract(CASE WHEN json_valid(r.draft_json) THEN r.draft_json ELSE '{}' END,'$.fields.violationCode'),json_extract(CASE WHEN json_valid(h.summary_json) THEN h.summary_json ELSE '{}' END,'$.fields.violationCode'),'') AS violation_code,
      COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',first.first_jd),CASE WHEN s.submission_status='submitted' THEN s.submitted_at END) AS first_submission,
      COALESCE(latest.effective_at,CASE WHEN s.submission_status='submitted' THEN s.submitted_at END) AS latest_submission,
      CASE WHEN latest.export_id=p.export_id OR (latest.export_id IS NULL AND s.submission_status='submitted') THEN p.result END AS result,
      (SELECT MIN(ph.created_at) FROM platform_result_history ph WHERE ph.case_id=h.case_id AND ph.export_id=p.export_id AND ph.result=p.result) AS result_observed_at
    FROM case_history h LEFT JOIN event_reviews r ON r.event_id=h.event_id
    LEFT JOIN case_submissions s ON s.case_id=h.case_id
    LEFT JOIN latest ON latest.case_id=h.case_id AND latest.rank=1
    LEFT JOIN first ON first.case_id=h.case_id
    LEFT JOIN case_platform p ON p.case_id=h.case_id`).all() as MediaRow[];
    return rows.map(r => ({ caseId: String(r.case_id), eventId: String(r.event_id), plate: String(r.plate), road: String(r.road),
      violationType: String(r.violation_type), violationCode: String(r.violation_code), eventTime: nullableString(r.event_time),
      submittedAt: nullableString(r.first_submission), latestSubmittedAt: nullableString(r.latest_submission),
      result: r.result === 'approved' || r.result === 'rejected' ? r.result : null,
      resultObservedAt: r.result ? nullableString(r.result_observed_at) : null }));
  }

  statisticsStorageSources(): { caseId: string; exports: { path: string; exportId: string }[] }[] {
    return (this.database.prepare('SELECT h.case_id,r.exports_json FROM case_history h JOIN event_reviews r ON r.event_id=h.event_id').all() as MediaRow[])
      .map(r => ({ caseId: String(r.case_id), exports: (JSON.parse(String(r.exports_json ?? '[]')) as ReviewExport[]).map(e => ({ path: e.casePath, exportId: e.caseId })) }));
  }

  recentSubmittedBehaviors(now = new Date()): SubmittedBehaviorCount[] {
    const from = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const rows = this.database.prepare(`
      WITH successful AS (
        SELECT case_id, export_id, submitted_at, recorded_at, 1 AS durable
        FROM submission_records
        WHERE julianday(submitted_at) BETWEEN julianday($from) AND julianday($until)
        UNION ALL
        SELECT s.case_id, p.export_id, s.submitted_at, s.updated_at, 0
        FROM case_submissions s LEFT JOIN case_platform p ON p.case_id=s.case_id
        WHERE s.submission_status='submitted'
          AND julianday(s.submitted_at) BETWEEN julianday($from) AND julianday($until)
      ), latest AS (
        SELECT case_id, export_id, ROW_NUMBER() OVER (
          PARTITION BY case_id
          ORDER BY julianday(submitted_at) DESC, export_id IS NOT NULL DESC, durable DESC, recorded_at DESC, export_id DESC
        ) AS position FROM successful
      ), reported_fields AS (
        SELECT COALESCE(
          json_extract(e.value,'$.summary'),
          json_extract(m.payload_json,'$.fields'),
          CASE WHEN latest.export_id IS NULL OR r.revision=json_extract(e.value,'$.revision')
            THEN COALESCE(json_extract(r.draft_json,'$.fields'),json_extract(h.summary_json,'$.fields'))
          END
        ) AS fields
        FROM latest
        JOIN case_history h ON h.case_id=latest.case_id
        LEFT JOIN event_reviews r ON r.event_id=h.event_id
        LEFT JOIN json_each(r.exports_json) e ON json_extract(e.value,'$.caseId')=latest.export_id
        LEFT JOIN review_measurements m ON m.id=(
          SELECT id FROM review_measurements
          WHERE event_id=h.event_id AND kind='confirmed' AND revision=json_extract(e.value,'$.revision')
          ORDER BY recorded_at DESC, id DESC LIMIT 1
        )
        WHERE latest.position=1
      ), behaviors AS (
        SELECT trim(COALESCE(json_extract(fields,'$.violation'),json_extract(fields,'$.violationType'),'')) AS name,
          upper(trim(COALESCE(json_extract(fields,'$.violationCode'),''))) AS code
        FROM reported_fields
      )
      SELECT name, code, count(*) AS count FROM behaviors
      WHERE name <> '' OR code <> ''
      GROUP BY name, code
    `).all({from, until:now.toISOString()});
    return rows.map(row => ({name:String(row.name),code:String(row.code),count:Number(row.count)}));
  }

  saveExportJob(caseId:string, job:Record<string,unknown>) {
    this.database.prepare('INSERT INTO export_jobs VALUES(?,?) ON CONFLICT(case_id) DO UPDATE SET payload=excluded.payload').run(caseId,JSON.stringify(job));
  }
  reviewExportRequest(requestId: string): ReviewExportJob | null {
    const row = this.database.prepare('SELECT payload FROM review_export_requests WHERE request_id=?').get(requestId);
    return row ? JSON.parse(String(row.payload)) : null;
  }
  backgroundExports(offset: number, limit: number, caseId?: string): ReviewExportJob[] {
    const rows = caseId
      ? this.database.prepare('SELECT payload FROM review_export_requests WHERE background=1 AND case_id=? ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?').all(caseId, limit, offset)
      : this.database.prepare('SELECT payload FROM review_export_requests WHERE background=1 ORDER BY started_at DESC, rowid DESC LIMIT ? OFFSET ?').all(limit, offset);
    return rows.map(row => JSON.parse(String(row.payload)));
  }
  writeReviewExportJob(job: ReviewExportJob, result?: Omit<ReviewExport, 'exportedAt' | 'revision'>, plugins?: CasePlugins) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      if (result) this.recordReviewExport(job.caseId, job.revision, {...result, contentFingerprint:job.materialHash});
      if (plugins) this.recordCasePluginSnapshot(job.caseId, plugins, result?.caseId);
      this.database.prepare(`INSERT INTO review_export_requests VALUES(?,?,?,?,?)
        ON CONFLICT(request_id) DO UPDATE SET payload=excluded.payload`)
        .run(job.requestId, job.caseId, Number(job.background), job.startedAt, JSON.stringify(job));
      this.saveExportJob(job.caseId, {...job, running:job.status === 'running', ...(result ? {result} : {})});
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  recordCasePluginSnapshot(caseId: string, snapshot: CasePlugins, exportId?: string) {
    const row = this.database.prepare('SELECT summary_json FROM case_history WHERE case_id=?').get(caseId);
    if (!row) return;
    const summary = jsonObject((row.summary_json ?? null) as string | null);
    if (!exportId && summary._plugins) return;
    this.database.prepare('UPDATE case_history SET summary_json=? WHERE case_id=?')
      .run(JSON.stringify({...summary, _plugins: {...snapshot, ...(exportId ? {exportId} : {})}}), caseId);
  }
  listExportJobs():Array<Record<string,unknown>> {
    return (this.database.prepare('SELECT case_id,payload FROM export_jobs').all() as MediaRow[]).map(row=>({caseId:row.case_id,...JSON.parse(String(row.payload))}));
  }
  platformHistory(caseId:string) {
    return this.database.prepare('SELECT export_id AS exportId,result,note,created_at AS createdAt FROM platform_result_history WHERE case_id=? ORDER BY created_at DESC').all(caseId);
  }
  recordImport(batchId: string, caseId: string, isNew: boolean) {
    this.database.prepare('INSERT OR IGNORE INTO import_batch_items VALUES(?,?,?,?)').run(batchId,caseId,isNew?1:0,new Date().toISOString());
  }
  listManualArchiveJobs(): ManualArchiveJob[] {
    return this.database.prepare('SELECT document FROM manual_archive_jobs ORDER BY rowid').all().map(row=>JSON.parse(String(row.document)) as ManualArchiveJob);
  }
  saveManualArchiveJobs(jobs: ManualArchiveJob[]): void {
    if(!jobs.length)return;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for(const job of jobs) this.database.prepare('INSERT INTO manual_archive_jobs(id,document) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document').run(job.id,JSON.stringify(job));
      this.database.exec('COMMIT');
    } catch(error) {this.database.exec('ROLLBACK');throw error;}
  }
  listAutomaticSubmissions(): SubmissionJob[] {
    return this.database.prepare('SELECT document FROM automatic_submission_jobs ORDER BY rowid').all().map(row=>JSON.parse(String(row.document)) as SubmissionJob);
  }
  saveAutomaticSubmission(job: SubmissionJob): void {
    this.database.prepare('INSERT INTO automatic_submission_jobs(id,document) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document').run(job.id,JSON.stringify(job));
  }
  saveAutomaticSubmissions(jobs: SubmissionJob[]): void {
    if (!jobs.length) return;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const job of jobs) this.saveAutomaticSubmission(job);
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }
  /** Receipt and case projection commit together. Export changes never rebind an old receipt. */
  applyAutomaticSubmission(job: SubmissionJob): void {
    if(job.state!=='succeeded'||job.applied)return;
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current=this.getHistoryCase(job.caseId);
      const exported=current?.review?activeExport(current.review.draft,current.exports):undefined;
      const same=exported?.caseId===job.exportId && current?.review && contentFingerprint(current.review.draft)===job.fingerprint;
      if(job.submittedAt && !job.reconciles && job.action==='submit') {
        this.database.prepare(`INSERT OR IGNORE INTO submission_records(submission_id,case_id,export_id,platform,submitted_at,recorded_at,note) VALUES(?,?,?,?,?,?,?)`).run(job.id,job.caseId,job.exportId,'在线平台',job.submittedAt,new Date().toISOString(),job.receipt??null);
        this.database.prepare('UPDATE submission_records SET note=? WHERE submission_id=?').run(job.receipt??null,job.id);
      }
      if(same && job.submittedAt && current?.workflowState!=='ignored' && !current?.offlineReferral) {
        this.setCaseSubmission(job.caseId,{submitted:true,submittedAt:job.submittedAt,receipt:job.receipt??null,
          note:job.action==='sync' && current.submission.status==='submitted' ? current.submission.note : '平台自动提交'});
        if(job.result) {
          this.database.prepare('INSERT OR IGNORE INTO platform_result_history VALUES(?,?,?,?,?,?)').run(job.id,job.caseId,job.exportId,job.result,job.message,new Date().toISOString());
          this.database.prepare('UPDATE case_platform SET result=?,note=?,updated_at=? WHERE case_id=? AND export_id=?').run(job.result,job.message,new Date().toISOString(),job.caseId,job.exportId);
        }
        this.database.prepare('INSERT OR IGNORE INTO case_commands VALUES(?,?,?,?)').run(job.id,job.caseId,'remote_sync',new Date().toISOString());
      }
      this.saveAutomaticSubmission({...job,applied:true,...(!same?{message:job.message+'；案件已修改，回执保留在原导出版本。'}:{})});
      this.database.exec('COMMIT');
    }catch(error){this.database.exec('ROLLBACK');throw error;}
  }

  workflowRevision(caseId: string): number {
    const commands = this.database.prepare('SELECT COUNT(*) AS count FROM case_commands WHERE case_id=?').get(caseId);
    return (this.getReview(caseId)?.revision ?? 0) + Number(commands?.count ?? 0);
  }
  additionalCaseForRequest(sourceCaseId: string, requestId: string): HistoryStorageRow | null {
    const row = this.database.prepare('SELECT case_id,source_case_id FROM case_source_links WHERE request_id=?')
      .get(requestId) as MediaRow | undefined;
    if (!row) return null;
    if (row.source_case_id !== sourceCaseId) throw Error('重复请求标识冲突。');
    return this.getHistoryCase(stringFromSql(row.case_id));
  }

  createAdditionalCase(sourceCaseId: string, expectedRevision: number, requestId: string, value: ReviewDraft): HistoryStorageRow {
    const draft = parseReviewDraft(value);
    if (draft.status !== 'unreviewed' || draft.fields.plate || draft.fields.violationType ||
        draft.fields.violationCode || draft.evidence?.length || draft.exportRange || draft.analysis)
      throw Error('新增举报请重新选择车辆和证据。');
    this.database.exec('BEGIN IMMEDIATE');
    let created: HistoryStorageRow;
    try {
      const previous = this.additionalCaseForRequest(sourceCaseId, requestId);
      if (previous) {
        this.database.exec('COMMIT');
        return previous;
      }
      if (!this.getHistoryCase(sourceCaseId)) throw Error('案件不存在。');
      if (!Number.isSafeInteger(expectedRevision) || this.workflowRevision(sourceCaseId) !== expectedRevision)
        throw Error('案件已更新，请重新打开后再操作。');
      const photo = this.getReviewPhoto(sourceCaseId, draft.videoId);
      const video = this.getMediaById(draft.videoId);
      const originalPhoto = photo && this.getMediaByPath(photo.path);
      if (!photo || !originalPhoto || !video || !existsSync(photo.path) || !existsSync(video.path))
        throw Error('没有可用的视频素材，请连接原素材后再新增举报。');
      if (draft.sourceKey !== this.reviewSourceKey(sourceCaseId, video.id, draft.timeOffsetSeconds))
        throw Error('源素材已变化，请重新扫描并复核。');
      const caseId = randomUUID();
      this.database.prepare(`INSERT INTO event_reviews(event_id,revision,updated_at,draft_json,status,exports_json)
        VALUES(?,1,?,?,'unreviewed','[]')`)
        .run(caseId, new Date().toISOString(), JSON.stringify(draft));
      // Establish the independent case before linking its shared physical source.
      this.syncCaseHistory(caseId, false);
      this.database.prepare('INSERT INTO case_source_links(case_id,source_case_id,source_photo_id,request_id) VALUES(?,?,?,?)')
        .run(caseId, sourceCaseId, originalPhoto.id, requestId);
      draft.sourceKey = this.reviewSourceKey(caseId, video.id, draft.timeOffsetSeconds);
      this.database.prepare('UPDATE event_reviews SET draft_json=? WHERE event_id=?')
        .run(JSON.stringify(draft), caseId);
      this.syncCaseHistory(caseId, false);
      created = this.getHistoryCase(caseId)!;
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    const photo = this.getMediaById(created.caseId);
    if (photo) this.cacheHistoryPhoto(photo);
    return this.getHistoryCase(created.caseId)!;
  }

  getOfflineReferral(caseId: string): OfflineReferral | null {
    const row=this.database.prepare('SELECT * FROM case_offline_referrals WHERE case_id=? AND active=1').get(caseId);
    return row ? {note:String(row.note),transferredAt:String(row.transferred_at),reportedAt:nullableString(row.reported_at),updatedAt:String(row.updated_at)} : null;
  }
  assertReselectionAllowed(caseId: string, expectedRevision?: number) {
    const row = this.getHistoryCase(caseId);
    if (!row || row.workflowState !== 'rejected' || !row.review)
      throw Error('只有审核未通过的案件可以重新选材。');
    if (expectedRevision !== undefined && this.workflowRevision(caseId) !== expectedRevision)
      throw Error('案件已更新，请重新打开后再操作。');
    const jobs = this.listAutomaticSubmissions().filter(job => job.caseId === caseId);
    if (jobs.some(job => ['preparing','uploading','submitting','syncing','uncertain'].includes(job.state)))
      throw Error('该案件存在进行中或结果未明确的提交任务，请先处理任务后再重新选材。');
    if (this.listExportJobs().some(job => job.caseId === caseId && job.running) ||
        jobs.some(job => job.archive?.state === 'archiving') ||
        this.listManualArchiveJobs().some(job => job.caseId === caseId && ['queued','archiving'].includes(job.archive.state)))
      throw Error('案件材料正在导出或归档，请等待完成后再重新选材。');
    return row;
  }
  /** Remove an abandoned working copy only while no saved review references it. */
  discardRetainedReviewSource(caseId: string, generation: string): boolean {
    const root = retainedReviewRoot(this.databasePath, caseId, generation);
    const used = this.database.prepare(`SELECT 1 FROM event_reviews r JOIN media_files m
      ON m.opaque_id=json_extract(r.draft_json,'$.videoId') WHERE m.root_path=? LIMIT 1`).get(root);
    if (used) return false;
    this.database.prepare('DELETE FROM media_files WHERE root_path=?').run(root);
    this.database.prepare('DELETE FROM scan_roots WHERE root_path=?').run(root);
    return true;
  }
  caseCommand(caseId: string, expectedRevision: number, requestId: string, command: string, note = '', sourceDraft?: ReviewDraft) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.database.prepare('SELECT * FROM case_commands WHERE request_id=?').get(requestId) as MediaRow | undefined;
      if (previous) {
        if (previous.case_id !== caseId || previous.command !== command) throw Error('重复请求标识冲突。');
        this.database.exec('COMMIT'); return this.getHistoryCase(caseId);
      }
      const row = this.getHistoryCase(caseId);
      if (!row) throw Error('案件不存在。');
      if (this.workflowRevision(caseId) !== expectedRevision) throw Error('案件已更新，请重新打开后再操作。');
      const stage = row.workflowState;
      if (['transfer_offline','offline_online','offline_reported','update_offline'].includes(command)) {
        if (typeof note!=='string' || note.length>1000) throw Error('线下反馈备注过长。');
        if(command==='transfer_offline' && !canTransferOffline(stage))throw Error('当前案件不能转线下；已提交案件请先核实平台处理结果。');
        if(command!=='transfer_offline' && !offlineStates.includes(stage))throw Error('只有线下案件可以执行此操作。');
        const jobs=this.listAutomaticSubmissions().filter(job=>job.caseId===caseId);
        if(jobs.some(job=>['preparing','uploading','submitting','syncing','uncertain'].includes(job.state)))throw Error('该案件存在进行中或结果未明确的提交任务，请先处理任务后再转线下。');
        const now=new Date().toISOString();
        if(command==='transfer_offline') {
          this.database.prepare(`INSERT INTO case_offline_referrals VALUES(?,1,?,?,NULL,?)
            ON CONFLICT(case_id) DO UPDATE SET active=1,note=excluded.note,transferred_at=excluded.transferred_at,reported_at=NULL,updated_at=excluded.updated_at`).run(caseId,note.trim()||'车牌不清晰，需线下向交警反馈',now,now);
          for(const job of jobs) if(['queued','auth_required','failed'].includes(job.state)) this.saveAutomaticSubmission({...job,state:'cancelled',updatedAt:now,message:'案件已转线下反馈，已停止线上提交任务。'});
        } else if(command==='offline_online') {
          this.database.prepare('UPDATE case_offline_referrals SET active=0,updated_at=? WHERE case_id=?').run(now,caseId);
        } else {
          this.database.prepare('UPDATE case_offline_referrals SET note=?,reported_at=?,updated_at=? WHERE case_id=?').run(note.trim(),command==='offline_reported' ? row.offlineReferral?.reportedAt??now : row.offlineReferral?.reportedAt??null,now,caseId);
        }
      } else
      if (command === 'ignore') {
        if (!['unreviewed','awaiting_export','awaiting_submission','ignored'].includes(stage)) throw Error('已提交案件请保留审核历史。');
        this.setEventIgnored(caseId,true);
      } else if (command === 'restore') {
        if(stage !== 'ignored') throw Error('只有已忽略案件可以恢复。');
        this.setEventIgnored(caseId,false);
      }
      else if (command === 'reselect_evidence') {
        this.assertReselectionAllowed(caseId, expectedRevision);
        if (!row.review) throw Error('案件复核记录不存在。');
        const selectedDraft = sourceDraft ?? row.review.draft;
        const video = this.getMediaById(selectedDraft.videoId);
        const photo = this.getReviewPhoto(caseId, selectedDraft.videoId);
        if (!video || !existsSync(video.path) || !photo || !existsSync(photo.path))
          throw Error('本地没有可用的视频素材，请连接原素材后再重新选材。');
        if (selectedDraft.sourceKey !== this.reviewSourceKey(caseId, video.id, selectedDraft.timeOffsetSeconds))
          throw Error('源素材已变化，请重新扫描并复核。');
        const jobs = this.listAutomaticSubmissions().filter(job => job.caseId === caseId);
        const now = new Date().toISOString();
        const exports = row.review.exports.map(item => item.contentFingerprint ? item : {
          ...item, contentFingerprint: contentFingerprint(row.review!.draft),
        });
        const rejectedExport = activeExport(row.review.draft, exports)!;
        // Older manual submissions only have a case-level receipt. Freeze it
        // before a later submission replaces that projection.
        if (row.submission.status === 'submitted' && !this.listSubmissionRecords(caseId, rejectedExport.caseId).length)
          this.database.prepare(`INSERT INTO submission_records(submission_id,case_id,export_id,platform,submitted_at,recorded_at,note) VALUES(?,?,?,?,?,?,?)`)
            .run(randomUUID(), caseId, rejectedExport.caseId, '在线平台', row.submission.submittedAt, now,
              [row.submission.receipt, row.submission.note].filter(Boolean).join('；') || null);
        const draft: ReviewDraft = {
          ...selectedDraft,
          status: 'unreviewed',
          evidence: [],
          evidenceOrigin: 'manual',
          exportRange: undefined,
        };
        this.database.prepare(`UPDATE event_reviews SET revision=revision+1,updated_at=?,draft_json=?,status='unreviewed',exports_json=? WHERE event_id=?`)
          .run(now, JSON.stringify(draft), JSON.stringify(exports), row.eventId);
        for (const job of jobs) {
          const cancel = ['queued','auth_required','failed'].includes(job.state);
          const keep = job.archive && ['awaiting_confirmation','queued'].includes(job.archive.state);
          if (cancel || keep) this.saveAutomaticSubmission({
            ...job, updatedAt: now,
            ...(cancel ? { state: 'cancelled', message: '案件已重新选材，旧版本任务已停止。' } : {}),
            ...(keep ? { archive: { ...job.archive!, state: 'skipped', message: '案件已重新选材，保留上一轮材料。' } } : {}),
          });
        }
        this.syncCaseHistory(row.eventId, false);
      } else if (command === 'submit') {
        if (stage !== 'awaiting_submission' && stage !== 'awaiting_review') throw Error('请先导出当前版本。');
        this.setCaseSubmission(caseId,{submitted:true,note});
      } else if (command === 'approved' || command === 'rejected') {
        if (!['awaiting_review','approved','rejected'].includes(stage)) throw Error('请先登记提交。');
        const exported = activeExport(row.review?.draft ?? null,row.exports);
        this.database.prepare('INSERT INTO platform_result_history VALUES(?,?,?,?,?,?)').run(requestId,caseId,exported?.caseId??null,command,note,new Date().toISOString());
        this.database.prepare(`INSERT INTO case_platform VALUES(?,?,?,?,?) ON CONFLICT(case_id) DO UPDATE SET export_id=excluded.export_id,result=excluded.result,note=excluded.note,updated_at=excluded.updated_at`).run(caseId,exported?.caseId ?? null,command,note,new Date().toISOString());
      } else throw Error('不支持的案件操作。');
      this.database.prepare('INSERT INTO case_commands VALUES(?,?,?,?)').run(requestId,caseId,command,new Date().toISOString());
      this.database.exec('COMMIT'); return this.getHistoryCase(caseId);
    } catch(error) { this.database.exec('ROLLBACK'); throw error; }
  }

  setCaseSubmission(caseId: string, input: {
    submitted: boolean;
    submittedAt?: string | null;
    receipt?: string | null;
    note?: string | null;
  }): CaseSubmission {
    const current = this.getHistoryCase(caseId);
    if (!current) throw new Error('案件历史记录不存在。');
    if(current.offlineReferral && input.submitted)throw new Error('线下反馈案件不能登记为线上已提交。');
    const submittedAt = input.submitted
      ? (input.submittedAt ?? current.submission.submittedAt ?? new Date().toISOString())
      : null;
    if (submittedAt !== null && (!Number.isFinite(Date.parse(submittedAt)) || submittedAt.length > 100)) throw new Error('提交时间无效。');
    const receipt = input.receipt === undefined ? current.submission.receipt : input.receipt;
    const note = input.note === undefined ? current.submission.note : input.note;
    if (receipt !== null && (typeof receipt !== 'string' || receipt.length > 300)) throw new Error('提交回执过长。');
    if (note !== null && (typeof note !== 'string' || note.length > 1000)) throw new Error('提交备注过长。');
    const exported = current.review ? activeExport(current.review.draft, current.exports) : undefined;
    const updatedAt = new Date().toISOString();
    this.database.prepare(`INSERT INTO case_platform(case_id,export_id,result,note,updated_at) VALUES(?,?,NULL,NULL,?)
      ON CONFLICT(case_id) DO UPDATE SET export_id=excluded.export_id,result=CASE WHEN case_platform.export_id=excluded.export_id THEN case_platform.result ELSE NULL END,updated_at=excluded.updated_at`).run(caseId,exported?.caseId ?? null,updatedAt);
    this.database.prepare(`INSERT INTO case_submissions(case_id,submission_status,submitted_at,receipt,note,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(case_id) DO UPDATE SET submission_status=excluded.submission_status,
      submitted_at=excluded.submitted_at,receipt=excluded.receipt,note=excluded.note,updated_at=excluded.updated_at`)
      .run(caseId, input.submitted ? 'submitted' : 'not_submitted', submittedAt, receipt, note, updatedAt);
    return {status:input.submitted?'submitted':'not_submitted',submittedAt,receipt,note,updatedAt};
  }

  /**
   * Add a durable submission attempt. Unlike the legacy case_submissions
   * projection, each record keeps its own export version and attachments.
   */
  createSubmissionRecord(
    caseId: string,
    input: SubmissionRecordInput = {},
    options: { markSubmitted?: boolean } = {},
  ): SubmissionRecord {
    const current = this.getHistoryCase(caseId);
    if (!current) throw new Error('案件历史记录不存在。');
    if(current.offlineReferral && options.markSubmitted !== false) throw new Error('线下反馈案件请单独记录反馈进度，不能标记线上已提交。');

    const exportId = input.exportId === undefined ? null : input.exportId;
    if (exportId !== null && (
      typeof exportId !== 'string' ||
      exportId.length === 0 ||
      exportId.length > 256 ||
      !current.exports.some(item => item.caseId === exportId)
    )) {
      throw new Error('关联导出版本不存在。');
    }
    const platform = input.platform === undefined ? '在线平台' : input.platform.trim();
    if (!platform || platform.length > 100) throw new Error('提交平台无效。');
    const submittedAt = input.submittedAt === undefined ? null : input.submittedAt;
    if (submittedAt !== null && (
      typeof submittedAt !== 'string' ||
      submittedAt.length > 100 ||
      !Number.isFinite(Date.parse(submittedAt))
    )) {
      throw new Error('提交时间无效。');
    }
    const note = input.note === undefined ? null : input.note;
    if (note !== null && (typeof note !== 'string' || note.length > 1000)) {
      throw new Error('提交备注过长。');
    }
    const submissionId = randomUUID().replaceAll('-', '');
    const recordedAt = new Date().toISOString();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.database.prepare(`INSERT INTO submission_records(
          submission_id,case_id,export_id,platform,submitted_at,recorded_at,note)
        VALUES(?,?,?,?,?,?,?)`).run(
        submissionId,
        caseId,
        exportId,
        platform,
        submittedAt,
        recordedAt,
        note,
      );
      if (options.markSubmitted !== false) {
        // Keep old list/filter clients in sync. The projection still
        // represents the case's current submitted marker; it is not copied to
        // every export.
        this.database.prepare(`INSERT INTO case_submissions(
            case_id,submission_status,submitted_at,receipt,note,updated_at)
          VALUES(?,?,?,?,?,?)
          ON CONFLICT(case_id) DO UPDATE SET
            submission_status='submitted',
            submitted_at=excluded.submitted_at,
            note=excluded.note,
            updated_at=excluded.updated_at`).run(
          caseId,
          'submitted',
          submittedAt,
          current.submission.receipt,
          note,
          recordedAt,
        );
      }
      this.database.exec('COMMIT');
    } catch (error) {
      try { this.database.exec('ROLLBACK'); } catch { /* Preserve original error. */ }
      throw error;
    }
    return this.getSubmissionRecord(caseId, submissionId)!;
  }

  /** Commit the case-level submitted projection after attachments are durable. */
  markSubmissionRecordSubmitted(caseId: string, submissionId: string): CaseSubmission {
    const record = this.getSubmissionRecord(caseId, submissionId);
    if (!record) throw new Error('提交记录不存在。');
    return this.setCaseSubmission(caseId, {
      submitted: true,
      submittedAt: record.submittedAt,
      note: record.note,
    });
  }

  listSubmissionRecords(caseId: string, exportId?: string | null): SubmissionRecord[] {
    if (!this.getHistoryCase(caseId)) throw new Error('案件历史记录不存在。');
    const rows = exportId === undefined
      ? this.database.prepare(`SELECT * FROM submission_records
          WHERE case_id=? ORDER BY recorded_at DESC, submission_id DESC`).all(caseId) as MediaRow[]
      : exportId === null
        ? this.database.prepare(`SELECT * FROM submission_records
            WHERE case_id=? AND export_id IS NULL
            ORDER BY recorded_at DESC, submission_id DESC`).all(caseId) as MediaRow[]
        : this.database.prepare(`SELECT * FROM submission_records
            WHERE case_id=? AND export_id=?
            ORDER BY recorded_at DESC, submission_id DESC`).all(caseId, exportId) as MediaRow[];
    return rows.map(row => {
      const submissionId = stringFromSql(row.submission_id);
      return submissionRecordFromRow(row, this.listSubmissionAttachments(submissionId));
    });
  }

  getSubmissionRecord(caseId: string, submissionId: string): SubmissionRecord | null {
    if (typeof caseId !== 'string' || typeof submissionId !== 'string' ||
        !caseId || !submissionId || submissionId.length > 128) return null;
    const row = this.database.prepare(
      'SELECT * FROM submission_records WHERE case_id=? AND submission_id=?',
    ).get(caseId, submissionId) as MediaRow | undefined;
    if (!row) return null;
    return submissionRecordFromRow(row, this.listSubmissionAttachments(submissionId));
  }

  private listSubmissionAttachments(submissionId: string): SubmissionAttachmentStorage[] {
    const rows = this.database.prepare(`SELECT * FROM submission_attachments
      WHERE submission_id=? ORDER BY created_at ASC, attachment_id ASC`).all(submissionId) as MediaRow[];
    return rows.map(submissionAttachmentFromRow);
  }

  getSubmissionAttachment(
    caseId: string,
    submissionId: string,
    attachmentId: string,
  ): SubmissionAttachmentStorage | null {
    const row = this.database.prepare(`SELECT a.* FROM submission_attachments a
      INNER JOIN submission_records s ON s.submission_id=a.submission_id
      WHERE s.case_id=? AND s.submission_id=? AND a.attachment_id=?`).get(
      caseId,
      submissionId,
      attachmentId,
    ) as MediaRow | undefined;
    return row ? submissionAttachmentFromRow(row) : null;
  }

  findSubmissionAttachmentByHash(
    submissionId: string,
    contentHash: string,
  ): SubmissionAttachmentStorage | null {
    const row = this.database.prepare(`SELECT * FROM submission_attachments
      WHERE submission_id=? AND content_hash=? LIMIT 1`).get(
      submissionId,
      contentHash,
    ) as MediaRow | undefined;
    return row ? submissionAttachmentFromRow(row) : null;
  }

  insertSubmissionAttachment(value: {
    attachmentId: string;
    submissionId: string;
    kind: SubmissionAttachmentKind;
    localPath: string;
    mimeType: SubmissionAttachment['mimeType'];
    byteSize: number;
    contentHash: string;
    createdAt?: string;
  }): { attachment: SubmissionAttachmentStorage; deduplicated: boolean } {
    if (!this.database.prepare('SELECT 1 FROM submission_records WHERE submission_id=?').get(value.submissionId)) {
      throw new Error('提交记录不存在。');
    }
    if (!submissionAttachmentKinds.includes(value.kind) ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(value.mimeType) ||
        !Number.isSafeInteger(value.byteSize) || value.byteSize <= 0 ||
        !/^[a-f0-9]{64}$/u.test(value.contentHash) ||
        !value.localPath || value.localPath.length > 4096) {
      throw new Error('提交凭证附件无效。');
    }
    const existing = this.findSubmissionAttachmentByHash(value.submissionId, value.contentHash);
    if (existing) return { attachment: existing, deduplicated: true };
    const createdAt = value.createdAt ?? new Date().toISOString();
    try {
      this.database.prepare(`INSERT INTO submission_attachments(
          attachment_id,submission_id,kind,local_path,mime_type,byte_size,content_hash,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(
        value.attachmentId,
        value.submissionId,
        value.kind,
        value.localPath,
        value.mimeType,
        value.byteSize,
        value.contentHash,
        createdAt,
      );
    } catch (error) {
      // Another request may have won the hash race. Return its durable row and
      // let the caller discard its temporary file.
      const raced = this.findSubmissionAttachmentByHash(value.submissionId, value.contentHash);
      if (raced) return { attachment: raced, deduplicated: true };
      throw error;
    }
    const inserted = this.getSubmissionAttachmentById(value.submissionId, value.attachmentId);
    if (!inserted) throw new Error('提交凭证附件保存失败。');
    return { attachment: inserted, deduplicated: false };
  }

  private getSubmissionAttachmentById(
    submissionId: string,
    attachmentId: string,
  ): SubmissionAttachmentStorage | null {
    const row = this.database.prepare(`SELECT * FROM submission_attachments
      WHERE submission_id=? AND attachment_id=?`).get(submissionId, attachmentId) as MediaRow | undefined;
    return row ? submissionAttachmentFromRow(row) : null;
  }

  setHistoryPreview(caseId: string, value: {
    previewKey: string;
    previewKind: HistoryStoragePreview['previewKind'];
    path: string;
    sourceFingerprint?: string | null;
    mimeType: string;
    sizeBytes?: number | null;
    mtimeMs?: number | null;
  }): void {
    if (!this.getHistoryCase(caseId)) throw new Error('案件历史记录不存在。');
    if (!value.previewKey || value.previewKey.length > 64 || !value.path || value.path.length > 4096) throw new Error('预览记录无效。');
    this.database.prepare(`INSERT INTO case_history_previews(case_id,preview_key,preview_kind,path,source_fingerprint,mime_type,size_bytes,mtime_ms,created_at_ms)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(case_id,preview_key) DO UPDATE SET preview_kind=excluded.preview_kind,
      path=excluded.path,source_fingerprint=excluded.source_fingerprint,mime_type=excluded.mime_type,
      size_bytes=excluded.size_bytes,mtime_ms=excluded.mtime_ms,created_at_ms=excluded.created_at_ms`)
      .run(caseId,value.previewKey,value.previewKind,value.path,value.sourceFingerprint??null,value.mimeType,value.sizeBytes??null,value.mtimeMs??null,Date.now());
  }

  getReview(eventId: string): ReviewRecord | null {
    const row = this.database.prepare('SELECT * FROM event_reviews WHERE event_id = ?').get(eventId);
    if (!row) return null;
    return { eventId, revision: Number(row.revision), updatedAt: String(row.updated_at),
      draft: JSON.parse(String(row.draft_json)), status: String(row.status) as ReviewRecord['status'],
      exports: JSON.parse(String(row.exports_json)) };
  }

  evidenceTimingForDraft(draft: Pick<ReviewDraft, 'evidence' | 'videoId'>) {
    const main = this.getMediaById(draft.videoId);
    const videos = (draft.evidence ?? []).flatMap(frame => {
      const file = this.getMediaById(frame.videoId);
      const metadata = file?.metadata as {capturedAt?:string;durationMs?:number;clockSegments?:unknown} | null;
      if (!file || file.kind !== 'video' || file.rootPath !== main?.rootPath || !metadata?.capturedAt || !metadata.durationMs) return [];
      return [{id:file.id,fingerprint:this.fingerprint(file),startTime:metadata.capturedAt,durationSeconds:metadata.durationMs/1000,
        clockSegments:parseVideoClockSegments(metadata.clockSegments,metadata.durationMs/1000)}];
    });
    return evidenceTiming(draft.evidence ?? [], videos);
  }

  /** Fingerprint the actual indexed files and match calibration, never client paths. */
  reviewSourceKey(photoId: string, videoId: string, timeOffsetSeconds: number): string {
    const photo = this.getReviewPhoto(photoId, videoId);
    const video = this.getMediaById(videoId);
    if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video') || !video || video.kind !== 'video' || photo.rootPath !== video.rootPath) throw new Error('复核素材不在同一扫描目录。');
    const clocks=this.listMediaByRoot(video.rootPath).filter(file=>file.kind==='video').map(file=>{
      const metadata=file.metadata as {capturedAt?:string;manualClock?:{revision?:string}}|null;
      return [file.id,metadata?.capturedAt??null,metadata?.manualClock?.revision??null];
    }).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    return createHash('sha256').update(`${this.fingerprint(photo)}:${this.fingerprint(video)}:${timeOffsetSeconds}:${JSON.stringify(clocks)}`).digest('hex');
  }

  isEventIgnored(eventId: string): boolean {
    const media = this.getMediaById(eventId);
    if (!media) return false;
    const row=this.database.prepare('SELECT fingerprint,ignored FROM event_dispositions WHERE event_id=?').get(eventId) as {fingerprint:string;ignored:number}|undefined;
    return row?.ignored === 1 && row.fingerprint === this.fingerprint(media);
  }

  setEventIgnored(eventId: string, ignored: boolean): void {
    const media = this.getMediaById(eventId);
    if (!media) throw new Error('事件素材不存在。');
    // A matched clip is only an event once it has its own case.
    if (media.kind === 'video' && !this.database.prepare('SELECT 1 FROM case_history WHERE case_id=?').get(eventId))
      throw new Error('该视频尚未建案。');
    this.database.prepare(`INSERT INTO event_dispositions(event_id,fingerprint,ignored) VALUES(?,?,?)
      ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,ignored=excluded.ignored`)
      .run(eventId, this.fingerprint(media), ignored ? 1 : 0);
    this.syncCaseHistory(eventId);
  }
  getPreference(key:string):string|null {
    return (this.database.prepare('SELECT value FROM local_preferences WHERE key=?').get(key) as {value:string}|undefined)?.value??null;
  }
  setPreference(key:string,value:string):void {
    this.database.prepare('INSERT INTO local_preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
  }

  relocateExportPaths(paths: Map<string, string>, outputDirectory: string): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const row of this.database.prepare('SELECT event_id,exports_json FROM event_reviews').all() as MediaRow[]) {
        const exports = JSON.parse(String(row.exports_json)) as ReviewExport[];
        let changed = false;
        for (const item of exports) {
          const replacement = paths.get(item.casePath);
          if (replacement) { item.casePath = replacement; changed = true; }
        }
        if (changed) this.database.prepare('UPDATE event_reviews SET exports_json=? WHERE event_id=?').run(JSON.stringify(exports), row.event_id);
      }
      for (const row of this.database.prepare('SELECT case_id,payload FROM export_jobs').all() as MediaRow[]) {
        const payload = JSON.parse(String(row.payload)) as {result?: {casePath?: string}};
        const replacement = payload.result?.casePath && paths.get(payload.result.casePath);
        if (replacement && payload.result) {
          payload.result.casePath = replacement;
          this.database.prepare('UPDATE export_jobs SET payload=? WHERE case_id=?').run(JSON.stringify(payload), row.case_id);
        }
      }
      this.setPreference('outputDirectory', outputDirectory);
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  expiredExportPaths(cutoff: number): {path: string; exportId: string}[] {
    const rows = this.database.prepare('SELECT exports_json FROM event_reviews').all() as MediaRow[];
    return rows.flatMap(row => (JSON.parse(String(row.exports_json)) as ReviewExport[])
      .filter(item => typeof item.casePath === 'string' && typeof item.caseId === 'string' &&
        Number.isFinite(Date.parse(item.exportedAt)) && Date.parse(item.exportedAt) <= cutoff)
      .map(item => ({path:item.casePath, exportId:item.caseId})));
  }

  archiveExportIds(): {caseId:string; exportId:string}[] {
    return (this.database.prepare('SELECT event_id,exports_json FROM event_reviews').all() as MediaRow[])
      .flatMap(row => (JSON.parse(String(row.exports_json)) as ReviewExport[])
        .filter(item => typeof item.caseId === 'string')
        .map(item => ({caseId:String(row.event_id),exportId:item.caseId})));
  }

  saveArchiveStorageSettings(directory: string, locations: Record<string,string>, retentionDays?: number | null): void {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      this.setPreference('archiveDirectory', directory);
      this.setPreference('archiveLocations', JSON.stringify(locations));
      if (retentionDays !== undefined) this.setPreference('archiveRetentionDays', retentionDays === null ? '0' : String(retentionDays));
      this.database.exec('COMMIT');
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  /**
   * Export folders are opened by the desktop shell only when they were
   * recorded by a completed export in this index.  Keeping this check here
   * avoids treating an arbitrary renderer-supplied filesystem path as trusted.
   */
  hasKnownExportPath(path: string): boolean { return this.knownExportAtPath(path)!==null; }

  knownExportAtPath(path:string):{eventId:string;exportId:string}|null {
    const normalized = normalizeAbsolutePath(path);
    const rows = this.database
      .prepare('SELECT event_id,exports_json FROM event_reviews')
      .all() as MediaRow[];
    for (const row of rows) {
      if (typeof row.exports_json !== 'string') continue;
      let exports: unknown;
      try {
        exports = JSON.parse(row.exports_json);
      } catch {
        continue;
      }
      if (!Array.isArray(exports)) continue;
      const match = exports.find((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        const casePath = (item as Partial<ReviewExport>).casePath;
        try {
          return typeof casePath === 'string' && normalizeAbsolutePath(casePath) === normalized;
        } catch {
          return false;
        }
      }) as Partial<ReviewExport>|undefined;
      if(match?.caseId && typeof row.event_id==='string')return {eventId:row.event_id,exportId:match.caseId};
    }
    return null;
  }

  saveReview(eventId: string, expectedRevision: number, value: unknown, usage?: UsageIdentity): ReviewRecord {
    const offline=Boolean(this.getOfflineReferral(eventId));
    const targetPlatformId = value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { targetPlatformId?: unknown }).targetPlatformId
      : undefined;
    const allowMissingGps = offline || targetPlatformId === 'local-only';
    const draft = parseReviewDraft(value,{allowUnidentifiedPlate:offline, allowMissingGps});
    if (this.isEventIgnored(eventId)) throw new Error('案件已忽略，请恢复后再修改。');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('复核版本无效。');
    if (draft.sourceKey !== this.reviewSourceKey(eventId, draft.videoId, draft.timeOffsetSeconds)) throw new Error('素材或时间校准已经变化，请重新扫描并复核。');
    const mainVideo = this.getMediaById(draft.videoId)!;
    const timing = mainVideo.metadata as { capturedAt?: string; durationMs?: number } | null;
    if (timing?.capturedAt && (Date.parse(timing.capturedAt) !== Date.parse(draft.videoStartTime) || timing.durationMs !== draft.videoDurationSeconds * 1000)) throw new Error('视频时间信息不一致，请重新扫描。');
    if (draft.status === 'confirmed') {
      const videos = (draft.evidence ?? []).map(frame => {
        const file = this.getMediaById(frame.videoId);
        const metadata = file?.metadata as { capturedAt?: string; durationMs?: number } | null;
        if (!file || file.kind !== 'video' || file.rootPath !== mainVideo.rootPath || !metadata?.capturedAt || !metadata.durationMs) throw new Error('证据图素材缺失，请重新扫描。');
        return {id:file.id,fingerprint:this.fingerprint(file),startTime:metadata.capturedAt,durationSeconds:metadata.durationMs / 1000};
      });
      const problem = validateEvidence(draft.evidence ?? [], videos,true,!offline);
      if (problem) throw new Error(problem);
    }
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const current = this.getReview(eventId);
      if ((current?.revision ?? 0) !== expectedRevision) throw new Error('复核版本冲突，请重新扫描加载最新记录，避免覆盖另一处修改。');
      const frozenExports = (current?.exports ?? []).map(item => item.contentFingerprint ? item : { ...item, contentFingerprint: contentFingerprint(current!.draft) });
      if (current && contentFingerprint(current.draft) !== contentFingerprint(draft) && draft.status !== 'confirmed') draft.status = 'unreviewed';
      const now = new Date().toISOString();
      this.database.prepare(`INSERT INTO event_reviews (event_id,revision,updated_at,draft_json,status,exports_json)
        VALUES (?,?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET revision=excluded.revision,
        updated_at=excluded.updated_at,draft_json=excluded.draft_json,status=excluded.status,exports_json=excluded.exports_json`)
        .run(eventId, expectedRevision + 1, now, JSON.stringify(draft), draft.status, JSON.stringify(frozenExports));
      const saved = this.getReview(eventId)!;
      // Autosave must never touch removable media while holding a write transaction.
      this.syncCaseHistory(eventId, false);
      try {
        if (saved.draft.status === 'confirmed') this.recordMeasurement(confirmedMeasurement(saved, usage));
      } catch { /* Preserve the review if measurement projection fails. */ }
      this.database.exec('COMMIT');
      return saved;
    } catch (error) { this.database.exec('ROLLBACK'); throw error; }
  }

  private recordMeasurement(measurement:ReviewMeasurement){
    try{this.database.prepare('INSERT OR IGNORE INTO review_measurements(id,event_id,kind,recorded_at,revision,payload_json) VALUES(?,?,?,?,?,?)')
      .run(measurement.id,measurement.eventId,measurement.kind,measurement.recordedAt,measurement.revision,JSON.stringify(measurement.payload));return true;}
    catch{return false; /* Measurement must never prevent a valid review or analysis. */}
  }
  recordAnalysisMeasurement(eventId:string,analysis:unknown,operation:OperationKind,revision:number|null=null){
    try{return this.recordMeasurement({...analysisMeasurement(eventId,analysis,operation),revision});}catch{return false;}
  }
  getReviewMeasurements(eventId:string):ReviewMeasurement[]{
    return this.database.prepare('SELECT * FROM review_measurements WHERE event_id=? ORDER BY recorded_at,id').all(eventId).map(row=>({
      id:String(row.id),eventId:String(row.event_id),kind:row.kind as ReviewMeasurement['kind'],recordedAt:String(row.recorded_at),revision:row.revision===null?null:Number(row.revision),payload:JSON.parse(String(row.payload_json)) as Record<string,unknown>,
    }));
  }

  /** Keep export history even if a newer edit arrived during video encoding. */
  recordReviewExport(eventId: string, revision: number, exported: Omit<ReviewExport, 'revision' | 'exportedAt'>): void {
    const current = this.getReview(eventId);
    if (!current) return;
    const history = [...current.exports, { ...exported, contentFingerprint: exported.contentFingerprint ?? (current.revision === revision ? contentFingerprint(current.draft) : undefined), revision, exportedAt: new Date().toISOString() }];
    const status = current.revision === revision ? 'exported' : current.status;
    this.database.prepare('UPDATE event_reviews SET exports_json=?, status=? WHERE event_id=?')
      .run(JSON.stringify(history), status, eventId);
    this.syncCaseHistory(eventId);
  }

  confirmExportQuality(eventId:string,caseId:string,sha256:string) {
    const current=this.getReview(eventId);
    const exported=current?.exports.find(item=>item.caseId===caseId);
    if(!current||!exported)throw new Error('导出记录不存在。');
    const confirmation={sha256,confirmedAt:new Date().toISOString(),plateReadable:true as const,processComplete:true as const};
    exported.qualityReview=confirmation;
    this.database.prepare('UPDATE event_reviews SET exports_json=? WHERE event_id=?').run(JSON.stringify(current.exports),eventId);
    this.syncCaseHistory(eventId);
    return confirmation;
  }

  beginScan(rootPath: string, scanId: string = randomUUID()): string {
    const normalizedRoot = normalizeAbsolutePath(rootPath);
    const nowMs = Date.now();
    this.database
      .prepare(`
        INSERT INTO scan_roots (
          root_path,
          last_scan_id,
          status,
          scan_started_at_ms,
          scan_completed_at_ms,
          discovered_count,
          inserted_count,
          updated_count,
          unchanged_count,
          removed_count,
          error_message
        ) VALUES (?, ?, 'scanning', ?, NULL, 0, 0, 0, 0, 0, NULL)
        ON CONFLICT (root_path) DO UPDATE SET
          last_scan_id = excluded.last_scan_id,
          status = 'scanning',
          scan_started_at_ms = excluded.scan_started_at_ms,
          scan_completed_at_ms = NULL,
          discovered_count = 0,
          inserted_count = 0,
          updated_count = 0,
          unchanged_count = 0,
          removed_count = 0,
          error_message = NULL
      `)
      .run(normalizedRoot, scanId, nowMs);
    return scanId;
  }

  upsertMediaFile(
    input: MediaFileUpsertInput,
    options: { history?: boolean; cachePhoto?: boolean } = {},
  ): MediaFileUpsertResult {
    const absolutePath = normalizeAbsolutePath(input.path);
    const rootPath = normalizeAbsolutePath(input.rootPath);
    if (!isPathInside(rootPath, absolutePath)) {
      throw new RangeError('Indexed media path must be inside its scan root.');
    }

    const size = integer(input.size, 'size');
    const mtimeMs = integer(input.mtimeMs, 'mtimeMs');
    const existing = this.findByPathStatement.get(absolutePath) as
      | MediaRow
      | undefined;
    const change: MediaChange = existing
      ? numberFromSql(existing.size_bytes) === size &&
        numberFromSql(existing.mtime_ms) === mtimeMs
        ? 'unchanged'
        : 'updated'
      : 'inserted';
    const nowMs = Date.now();

    this.upsertFileStatement.run({
      opaqueId: existing ? stringFromSql(existing.opaque_id) : randomUUID(),
      absolutePath,
      rootPath,
      relativePath: input.relativePath.normalize('NFC'),
      fileName: input.name.normalize('NFC'),
      extension: input.extension.toLowerCase(),
      mediaKind: input.kind,
      mimeType: input.mimeType,
      sizeBytes: size,
      mtimeMs,
      scanGeneration: input.scanId,
      nowMs,
    });

    const row = this.findByPathStatement.get(absolutePath) as
      | MediaRow
      | undefined;
    if (!row) throw new Error('Media index failed to return an upserted row.');
    const file = mediaFromRow(row);
    if (file.kind === 'photo' && options.history !== false) {
      this.syncCaseHistory(file.id, options.cachePhoto !== false);
    }
    return { change, file };
  }

  finishScan(completion: ScanCompletion): number {
    const rootPath = normalizeAbsolutePath(completion.rootPath);
    const errorMessage = completion.warnings?.length
      ? completion.warnings.join('\n').slice(0, 16_000)
      : null;
    let removed = 0;

    this.database.exec('BEGIN IMMEDIATE');
    try {
      if (completion.pruneMissing) {
        // Keep a durable offline row before pruning source media from the
        // current index. This makes history survive removed/moved card files.
        this.database.prepare(`UPDATE case_history SET source_available=0,last_seen_at_ms=?,updated_at_ms=?
          WHERE root_path=? AND source_available=1 AND source_path IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM media_files m WHERE m.absolute_path=case_history.source_path
              AND m.root_path=? AND m.scan_generation=? AND m.media_kind IN ('photo','video'))`)
          .run(Date.now(), Date.now(), rootPath, rootPath, completion.scanId);
        const result = this.database
          .prepare(
            'DELETE FROM media_files WHERE root_path = ? AND scan_generation <> ?',
          )
          .run(rootPath, completion.scanId);
        removed = Number(result.changes);
      }

      this.database
        .prepare(`
          UPDATE scan_roots SET
            status = ?,
            scan_completed_at_ms = ?,
            discovered_count = ?,
            inserted_count = ?,
            updated_count = ?,
            unchanged_count = ?,
            removed_count = ?,
            error_message = ?
          WHERE root_path = ? AND last_scan_id = ?
        `)
        .run(
          completion.status,
          Date.now(),
          integer(completion.discovered, 'discovered'),
          integer(completion.inserted, 'inserted'),
          integer(completion.updated, 'updated'),
          integer(completion.unchanged, 'unchanged'),
          removed,
          errorMessage,
          rootPath,
          completion.scanId,
        );
      this.database.exec('COMMIT');
      return removed;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  failScan(rootPath: string, scanId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.database
      .prepare(`
        UPDATE scan_roots SET
          status = 'failed',
          scan_completed_at_ms = ?,
          error_message = ?
        WHERE root_path = ? AND last_scan_id = ?
      `)
      .run(
        Date.now(),
        message.slice(0, 16_000),
        normalizeAbsolutePath(rootPath),
        scanId,
      );
  }

  getMediaById(id: string): IndexedMediaFile | null {
    const row = this.findByIdStatement.get(id) as MediaRow | undefined;
    const file = row ? mediaFromRow(row) : null;
    if (file?.kind === 'video') return file;
    const review = this.getReview(id);
    return review ? this.getReviewPhoto(id, review.draft.videoId) ?? file : file;
  }

  /** Keep the case identity while using a case-bound local reference image. */
  getReviewPhoto(caseId: string, videoId: string): IndexedMediaFile | null {
    const link = this.database.prepare('SELECT source_photo_id FROM case_source_links WHERE case_id=?')
      .get(caseId) as MediaRow | undefined;
    const videoRow = this.findByIdStatement.get(videoId) as MediaRow | undefined;
    const video = videoRow ? mediaFromRow(videoRow) : null;
    const source = retainedReviewSource(video?.metadata);
    if (video && source && (source.caseId === caseId || link?.source_photo_id === source.referencePhotoId)) {
      const photoRow = this.findByIdStatement.get(source.referencePhotoId) as MediaRow | undefined;
      const photo = photoRow ? mediaFromRow(photoRow) : null;
      const root = retainedReviewRoot(this.databasePath, source.caseId, source.generation);
      if (photo?.kind === 'photo' && photo.rootPath === root && video.rootPath === root &&
          isPathInside(root, photo.path) && isPathInside(root, video.path))
        return { ...photo, id: caseId };
    }
    const row = this.findByIdStatement.get(link ? stringFromSql(link.source_photo_id) : caseId) as MediaRow | undefined;
    const photo = row ? mediaFromRow(row) : null;
    return photo && (photo.kind === 'photo' || photo.kind === 'video') ? { ...photo, id: caseId } : null;
  }

  getMediaByPath(filePath: string): IndexedMediaFile | null {
    const row = this.findByPathStatement.get(
      normalizeAbsolutePath(filePath),
    ) as MediaRow | undefined;
    return row ? mediaFromRow(row) : null;
  }

  listMediaByRoot(rootPath: string): IndexedMediaFile[] {
    return (
      this.listByRootStatement.all(
        normalizeAbsolutePath(rootPath),
      ) as MediaRow[]
    ).map(mediaFromRow);
  }

  getScanRoot(rootPath: string): ScanRootRecord | null {
    const row = this.database
      .prepare('SELECT * FROM scan_roots WHERE root_path = ?')
      .get(normalizeAbsolutePath(rootPath)) as MediaRow | undefined;
    return row ? rootFromRow(row) : null;
  }

  setMediaMetadata(
    id: string,
    metadata: unknown,
    options: { history?: boolean; cachePhoto?: boolean } = {},
  ): boolean {
    const metadataJson = JSON.stringify(metadata);
    if (metadataJson === undefined) {
      throw new TypeError('Media metadata must be JSON serializable.');
    }
    const result = this.database
      .prepare('UPDATE media_files SET metadata_json = ? WHERE opaque_id = ?')
      .run(metadataJson, id);
    if (Number(result.changes) > 0 && options.history !== false) {
      this.syncCaseHistory(id, options.cachePhoto !== false);
    }
    return Number(result.changes) > 0;
  }

  clearMediaMetadata(id: string): boolean {
    const result = this.database
      .prepare(
        'UPDATE media_files SET metadata_json = NULL WHERE opaque_id = ?',
      )
      .run(id);
    return Number(result.changes) > 0;
  }

  /** A non-secret fingerprint useful for ETag generation without exposing paths. */
  fingerprint(file: Pick<IndexedMediaFile, 'id' | 'size' | 'mtimeMs'>): string {
    return createHash('sha256')
      .update(`${file.id}:${file.size}:${file.mtimeMs}`)
      .digest('base64url');
  }
}
