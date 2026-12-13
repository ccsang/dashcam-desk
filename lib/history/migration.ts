import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** Schema version containing durable local case history and submissions. */
export const HISTORY_SCHEMA_VERSION = 7 as const;

export interface HistoryMigrationResult {
  migrated: boolean;
  fromVersion: number;
  toVersion: number;
  backupPath: string | null;
}

type SqlValue = string | number | bigint | Uint8Array | null;
type SqlRow = Record<string, SqlValue>;

const HISTORY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS export_jobs (
    case_id TEXT PRIMARY KEY, payload TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS platform_result_history (
    id TEXT PRIMARY KEY,case_id TEXT NOT NULL, export_id TEXT, result TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS case_platform (
    case_id TEXT PRIMARY KEY, export_id TEXT, result TEXT CHECK(result IN ('approved','rejected')), note TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS case_commands (
    request_id TEXT PRIMARY KEY, case_id TEXT NOT NULL, command TEXT NOT NULL, created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS import_batch_items (
    batch_id TEXT NOT NULL, case_id TEXT NOT NULL, is_new INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(batch_id,case_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS case_history (
    case_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    source_path TEXT,
    source_fingerprint TEXT,
    root_path TEXT,
    relative_path TEXT,
    file_name TEXT,
    event_time TEXT,
    original_photo_time TEXT,
    latest_review_revision INTEGER NOT NULL DEFAULT 0,
    latest_review_status TEXT NOT NULL DEFAULT 'unreviewed'
      CHECK (latest_review_status IN ('unreviewed', 'confirmed', 'skipped', 'exported')),
    ignored INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0, 1)),
    source_available INTEGER NOT NULL DEFAULT 0 CHECK (source_available IN (0, 1)),
    first_seen_at_ms INTEGER NOT NULL,
    last_seen_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL,
    summary_json TEXT NOT NULL DEFAULT '{}'
  ) STRICT;

  CREATE UNIQUE INDEX IF NOT EXISTS case_history_event_idx
    ON case_history (event_id);
  CREATE INDEX IF NOT EXISTS case_history_time_idx
    ON case_history (event_time DESC, case_id);
  CREATE INDEX IF NOT EXISTS case_history_status_idx
    ON case_history (latest_review_status, ignored);
  CREATE INDEX IF NOT EXISTS case_history_source_idx
    ON case_history (source_path, source_fingerprint);

  CREATE TABLE IF NOT EXISTS case_source_links (
    case_id TEXT PRIMARY KEY REFERENCES case_history(case_id) ON DELETE CASCADE,
    source_case_id TEXT NOT NULL REFERENCES case_history(case_id),
    source_photo_id TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE
  ) STRICT;

  CREATE INDEX IF NOT EXISTS case_source_links_source_idx
    ON case_source_links (source_photo_id);

  CREATE TABLE IF NOT EXISTS case_submissions (
    case_id TEXT PRIMARY KEY,
    submission_status TEXT NOT NULL DEFAULT 'not_submitted'
      CHECK (submission_status IN ('not_submitted', 'submitted')),
    submitted_at TEXT,
    receipt TEXT,
    note TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (case_id) REFERENCES case_history(case_id) ON DELETE CASCADE
  ) STRICT;

  /*
   * A case can have several real-world submission attempts. Keep those facts
   * separately from case_submissions, the old one-row status projection kept
   * for existing clients and filters.
   */
  CREATE TABLE IF NOT EXISTS submission_records (
    submission_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    export_id TEXT,
    platform TEXT NOT NULL,
    submitted_at TEXT,
    recorded_at TEXT NOT NULL,
    note TEXT,
    FOREIGN KEY (case_id) REFERENCES case_history(case_id) ON DELETE CASCADE
  ) STRICT;

  CREATE INDEX IF NOT EXISTS submission_records_case_idx
    ON submission_records (case_id, recorded_at DESC, submission_id);
  CREATE INDEX IF NOT EXISTS submission_records_export_idx
    ON submission_records (case_id, export_id, recorded_at DESC);

  CREATE TABLE IF NOT EXISTS submission_attachments (
    attachment_id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('submission_screenshot', 'platform_receipt', 'processing_result', 'other')),
    local_path TEXT NOT NULL,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (submission_id) REFERENCES submission_records(submission_id) ON DELETE CASCADE,
    UNIQUE (submission_id, content_hash)
  ) STRICT;

  CREATE INDEX IF NOT EXISTS submission_attachments_submission_idx
    ON submission_attachments (submission_id, created_at ASC, attachment_id ASC);

  CREATE TABLE IF NOT EXISTS case_history_previews (
    case_id TEXT NOT NULL,
    preview_key TEXT NOT NULL,
    preview_kind TEXT NOT NULL CHECK (preview_kind IN ('thumbnail', 'before', 'during', 'after')),
    path TEXT NOT NULL,
    source_fingerprint TEXT,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER,
    mtime_ms INTEGER,
    created_at_ms INTEGER NOT NULL,
    PRIMARY KEY (case_id, preview_key),
    FOREIGN KEY (case_id) REFERENCES case_history(case_id) ON DELETE CASCADE
  ) STRICT;
`;

function sqlString(value: SqlValue): string | null {
  return typeof value === 'string' ? value : null;
}

function sqlNumber(value: SqlValue): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  return null;
}

function quoteSqlPath(path: string): string {
  return `'${path.replaceAll("'", "''")}'`;
}

function tableExists(database: DatabaseSync, name: string): boolean {
  const row = database
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?")
    .get(name) as SqlRow | undefined;
  return row !== undefined;
}

function currentUserVersion(database: DatabaseSync): number {
  const row = database.prepare('PRAGMA user_version').get() as SqlRow;
  const value = sqlNumber(row.user_version);
  return value === null || !Number.isSafeInteger(value) || value < 0 ? 0 : value;
}

function fingerprint(id: string, size: number, mtimeMs: number): string {
  return createHash('sha256')
    .update(`${id}:${size}:${mtimeMs}`)
    .digest('base64url');
}

function jsonRecord(value: SqlValue): Record<string, unknown> | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringProperty(record: Record<string, unknown> | null, key: string): string | null {
  return typeof record?.[key] === 'string' ? String(record[key]) : null;
}

function reviewFor(database: DatabaseSync, eventId: string): {
  revision: number;
  updatedAt: string | null;
  status: string;
  draft: Record<string, unknown> | null;
} | null {
  if (!tableExists(database, 'event_reviews')) return null;
  const row = database
    .prepare('SELECT revision, updated_at, draft_json, status FROM event_reviews WHERE event_id=?')
    .get(eventId) as SqlRow | undefined;
  if (!row) return null;
  const revision = sqlNumber(row.revision) ?? 0;
  const status = sqlString(row.status);
  return {
    revision,
    updatedAt: sqlString(row.updated_at),
    status: status && ['unreviewed', 'confirmed', 'skipped', 'exported'].includes(status)
      ? status
      : 'unreviewed',
    draft: jsonRecord(row.draft_json),
  };
}

function ignoredFor(database: DatabaseSync, eventId: string): boolean {
  if (!tableExists(database, 'event_dispositions')) return false;
  const row = database
    .prepare('SELECT ignored FROM event_dispositions WHERE event_id=?')
    .get(eventId) as SqlRow | undefined;
  return sqlNumber(row?.ignored ?? null) === 1;
}

function ensureSubmission(database: DatabaseSync, caseId: string): void {
  database
    .prepare(`INSERT INTO case_submissions(case_id,submission_status,submitted_at,receipt,note,updated_at)
      VALUES(?, 'not_submitted', NULL, NULL, NULL, ?)
      ON CONFLICT(case_id) DO NOTHING`)
    .run(caseId, new Date().toISOString());
}

/**
 * Preserve existing submitted flags as records with no guessed export version.
 * The old table remains authoritative for old list clients; this backfill only
 * adds a lossless history row for the new attachment API.
 */
function backfillSubmissionRecords(database: DatabaseSync): void {
  if (!tableExists(database, 'case_submissions') || !tableExists(database, 'submission_records')) return;
  const rows = database
    .prepare(`SELECT case_id, submitted_at, note, updated_at
      FROM case_submissions WHERE submission_status='submitted'`)
    .all() as SqlRow[];
  const findExisting = database.prepare(
    `SELECT 1 FROM submission_records
      WHERE case_id=? AND export_id IS NULL AND platform='unknown' LIMIT 1`,
  );
  const insert = database.prepare(`INSERT INTO submission_records(
      submission_id,case_id,export_id,platform,submitted_at,recorded_at,note)
    VALUES(?,?,?,?,?,?,?)`);
  for (const row of rows) {
    const caseId = sqlString(row.case_id);
    if (!caseId || findExisting.get(caseId)) continue;
    const recordedAt = sqlString(row.updated_at) ?? new Date().toISOString();
    const submittedAt = sqlString(row.submitted_at);
    insert.run(
      randomUUID().replaceAll('-', ''),
      caseId,
      null,
      'unknown',
      submittedAt,
      recordedAt,
      sqlString(row.note),
    );
  }
}

function insertHistoryRow(
  database: DatabaseSync,
  value: {
    eventId: string;
    sourcePath: string | null;
    sourceFingerprint: string | null;
    rootPath: string | null;
    relativePath: string | null;
    fileName: string | null;
    eventTime: string | null;
    originalPhotoTime: string | null;
    sourceAvailable: boolean;
    size?: number;
    mtimeMs?: number;
  },
): void {
  const review = reviewFor(database, value.eventId);
  const ignored = ignoredFor(database, value.eventId);
  // A saved manual event time is authoritative during migration. Otherwise an
  // old photo scan would make the list timestamp disagree with the review and
  // with the exported case summary until the next autosave.
  const eventTime = stringProperty(review?.draft ?? null, 'eventTime') ?? value.eventTime;
  const originalPhotoTime = stringProperty(review?.draft ?? null, 'originalPhotoTime') ?? value.originalPhotoTime;
  const existing = database
    .prepare('SELECT summary_json FROM case_history WHERE case_id=?')
    .get(value.eventId) as SqlRow | undefined;
  const existingSummary = jsonRecord(existing?.summary_json ?? null) ?? {};
  const now = Date.now();
  const summary = JSON.stringify({
    ...existingSummary,
    ...(value.size !== undefined ? { size: value.size } : {}),
    ...(value.mtimeMs !== undefined ? { mtimeMs: value.mtimeMs } : {}),
    ...(review?.draft?.fields && typeof review.draft.fields === 'object' && !Array.isArray(review.draft.fields)
      ? { fields: review.draft.fields }
      : {}),
  });
  database
    .prepare(`INSERT INTO case_history(
        case_id,event_id,source_path,source_fingerprint,root_path,relative_path,file_name,
        event_time,original_photo_time,latest_review_revision,latest_review_status,ignored,
        source_available,first_seen_at_ms,last_seen_at_ms,updated_at_ms,summary_json
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(case_id) DO UPDATE SET
        event_id=excluded.event_id,
        source_path=COALESCE(excluded.source_path,case_history.source_path),
        source_fingerprint=COALESCE(excluded.source_fingerprint,case_history.source_fingerprint),
        root_path=COALESCE(excluded.root_path,case_history.root_path),
        relative_path=COALESCE(excluded.relative_path,case_history.relative_path),
        file_name=COALESCE(excluded.file_name,case_history.file_name),
        event_time=COALESCE(excluded.event_time,case_history.event_time),
        original_photo_time=COALESCE(excluded.original_photo_time,case_history.original_photo_time),
        latest_review_revision=excluded.latest_review_revision,
        latest_review_status=excluded.latest_review_status,
        ignored=excluded.ignored,
        source_available=excluded.source_available,
        last_seen_at_ms=excluded.last_seen_at_ms,
        updated_at_ms=excluded.updated_at_ms,
        summary_json=CASE WHEN excluded.summary_json='{}' THEN case_history.summary_json ELSE excluded.summary_json END`)
    .run(
      value.eventId,
      value.eventId,
      value.sourcePath,
      value.sourceFingerprint,
      value.rootPath,
      value.relativePath,
      value.fileName,
      eventTime,
      originalPhotoTime,
      review?.revision ?? 0,
      review?.status ?? 'unreviewed',
      ignored ? 1 : 0,
      value.sourceAvailable ? 1 : 0,
      now,
      now,
      now,
      summary,
    );
  ensureSubmission(database, value.eventId);
}

/** Repair v4 databases whose backfill replaced searchable review fields. */
function repairHistorySummaries(database: DatabaseSync): void {
  if (!tableExists(database, 'case_history') || !tableExists(database, 'event_reviews')) return;
  const rows = database.prepare(`SELECT h.case_id,h.summary_json,r.draft_json
    FROM case_history h INNER JOIN event_reviews r ON r.event_id=h.event_id`).all() as SqlRow[];
  const update = database.prepare('UPDATE case_history SET summary_json=?, updated_at_ms=? WHERE case_id=?');
  for (const row of rows) {
    const caseId = sqlString(row.case_id);
    const summary = jsonRecord(row.summary_json) ?? {};
    const draft = jsonRecord(row.draft_json);
    const fields = draft?.fields;
    if (!caseId || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const next = JSON.stringify({ ...summary, fields });
    if (next === row.summary_json) continue;
    update.run(next, Date.now(), caseId);
  }
}

function backfillHistory(database: DatabaseSync): void {
  if (tableExists(database, 'media_files')) {
    const photos = database
      .prepare(`SELECT opaque_id,absolute_path,root_path,relative_path,file_name,size_bytes,mtime_ms,metadata_json
        FROM media_files WHERE media_kind='photo'`)
      .all() as SqlRow[];
    for (const photo of photos) {
      const id = sqlString(photo.opaque_id);
      if (!id) continue;
      const metadata = jsonRecord(photo.metadata_json);
      const eventTime = stringProperty(metadata, 'capturedAt');
      insertHistoryRow(database, {
        eventId: id,
        sourcePath: sqlString(photo.absolute_path),
        sourceFingerprint: id && sqlNumber(photo.size_bytes) !== null && sqlNumber(photo.mtime_ms) !== null
          ? fingerprint(id, sqlNumber(photo.size_bytes)!, sqlNumber(photo.mtime_ms)!)
          : null,
        rootPath: sqlString(photo.root_path),
        relativePath: sqlString(photo.relative_path),
        fileName: sqlString(photo.file_name),
        eventTime,
        originalPhotoTime: eventTime,
        sourceAvailable: true,
        size: sqlNumber(photo.size_bytes) ?? undefined,
        mtimeMs: sqlNumber(photo.mtime_ms) ?? undefined,
      });
    }
  }

  // Reviews/dispositions can outlive a pruned media row. Preserve those cases
  // as offline summaries instead of dropping their history during migration.
  if (tableExists(database, 'event_reviews')) {
    const reviews = database
      .prepare('SELECT event_id FROM event_reviews')
      .all() as SqlRow[];
    for (const row of reviews) {
      const eventId = sqlString(row.event_id);
      if (!eventId) continue;
      const exists = database
        .prepare('SELECT 1 FROM case_history WHERE case_id=?')
        .get(eventId);
      if (!exists) {
        const review = reviewFor(database, eventId);
        insertHistoryRow(database, {
          eventId,
          sourcePath: null,
          sourceFingerprint: null,
          rootPath: null,
          relativePath: null,
          fileName: null,
          eventTime: stringProperty(review?.draft ?? null, 'eventTime'),
          originalPhotoTime: stringProperty(review?.draft ?? null, 'originalPhotoTime'),
          sourceAvailable: false,
        });
      }
    }
  }
  if (tableExists(database, 'event_dispositions')) {
    const dispositions = database
      .prepare('SELECT event_id FROM event_dispositions')
      .all() as SqlRow[];
    for (const row of dispositions) {
      const eventId = sqlString(row.event_id);
      if (!eventId) continue;
      const exists = database
        .prepare('SELECT 1 FROM case_history WHERE case_id=?')
        .get(eventId);
      if (!exists) {
        insertHistoryRow(database, {
          eventId,
          sourcePath: null,
          sourceFingerprint: null,
          rootPath: null,
          relativePath: null,
          fileName: null,
          eventTime: null,
          originalPhotoTime: null,
          sourceAvailable: false,
        });
      }
    }
  }
}

/** Return a consistent SQLite backup path before schema changes are attempted. */
export function backupDatabaseBeforeMigration(
  database: DatabaseSync,
  databasePath: string,
): string {
  const normalized = resolve(databasePath);
  const backupPath = `${normalized}.before-history-${Date.now()}-${randomUUID().slice(0, 8)}.sqlite`;
  mkdirSync(dirname(backupPath), { recursive: true });
  try {
    // VACUUM INTO includes committed WAL content and does not modify the source.
    database.exec(`VACUUM INTO ${quoteSqlPath(backupPath)}`);
  } catch {
    // A legacy database may be opened read-only or use a SQLite build without
    // VACUUM INTO. Preserve the main database and its WAL/SHM companions as a
    // recoverable set rather than proceeding unbacked. The sidecar names match
    // the returned backup path so SQLite can reopen the snapshot if needed.
    copyFileSync(normalized, backupPath);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${normalized}${suffix}`;
      if (existsSync(sidecar)) copyFileSync(sidecar, `${backupPath}${suffix}`);
    }
  }
  return backupPath;
}

export function historySchemaPresent(database: DatabaseSync): boolean {
  return tableExists(database, 'case_history') &&
    tableExists(database, 'case_source_links') &&
    tableExists(database, 'case_submissions') &&
    tableExists(database, 'case_history_previews') &&
    tableExists(database, 'submission_records') &&
    tableExists(database, 'submission_attachments');
}

/**
 * Idempotently creates history tables and imports all existing event state.
 * Callers must run this before preparing statements that reference history.
 */
export function migrateHistorySchema(
  database: DatabaseSync,
  databasePath: string,
  options: { backup?: boolean; fileExisted?: boolean } = {},
): HistoryMigrationResult {
  const fromVersion = currentUserVersion(database);
  const needsMigration = fromVersion < HISTORY_SCHEMA_VERSION || !historySchemaPresent(database);
  if (!needsMigration) {
    return { migrated: false, fromVersion, toVersion: fromVersion, backupPath: null };
  }

  let backupPath: string | null = null;
  if (options.backup !== false && options.fileExisted !== false && existsSync(resolve(databasePath))) {
    backupPath = backupDatabaseBeforeMigration(database, databasePath);
  }

  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(HISTORY_SCHEMA);
    backfillHistory(database);
    backfillSubmissionRecords(database);
    repairHistorySummaries(database);
    database.exec(`PRAGMA user_version = ${HISTORY_SCHEMA_VERSION}`);
    database.exec('COMMIT');
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* Preserve the original migration error. */ }
    throw error;
  }
  return {
    migrated: true,
    fromVersion,
    toVersion: HISTORY_SCHEMA_VERSION,
    backupPath,
  };
}
