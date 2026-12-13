import { randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export const RECOVERY_SCHEMA_VERSION = 1;
export const RECOVERY_DIRECTORY_NAME = 'recovery-drafts';
export const MAX_RECOVERY_DRAFT_BYTES = 2 * 1024 * 1024;
const RECOVERY_ID_PATTERN = /^[a-f0-9-]{36}$/u;
const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret|credential|cookie|private[_-]?key)/iu;

function requireUserDataPath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    !isAbsolute(value) ||
    value.includes('\0')
  ) {
    throw new TypeError('Electron 用户数据目录无效。');
  }
  return resolve(value);
}

function requireRecoveryId(value) {
  if (typeof value !== 'string' || !RECOVERY_ID_PATTERN.test(value))
    throw new TypeError('恢复草稿标识无效。');
  return value;
}

function recoveryDirectory(userDataPath) {
  return join(requireUserDataPath(userDataPath), RECOVERY_DIRECTORY_NAME);
}

function recoveryPath(userDataPath, id) {
  const directory = recoveryDirectory(userDataPath);
  const safeId = requireRecoveryId(id);
  const path = resolve(directory, `${safeId}.json`);
  if (dirname(path) !== directory || basename(path) !== `${safeId}.json`)
    throw new TypeError('恢复草稿路径无效。');
  return path;
}

/**
 * Copy only JSON data and reject sensitive-looking property names.  Recovery
 * drafts originate in the renderer, so this boundary must not blindly trust
 * arbitrary values even though the sender itself is authenticated.
 */
function copySafeJson(value, depth = 0) {
  if (depth > 10) throw new TypeError('恢复草稿层级过深。');
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('恢复草稿包含无效数字。');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 10_000) throw new TypeError('恢复草稿数组过大。');
    return value.map((item) => copySafeJson(item, depth + 1));
  }
  if (!value || typeof value !== 'object')
    throw new TypeError('恢复草稿只能包含 JSON 数据。');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError('恢复草稿只能包含 JSON 数据。');
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      key.length > 200 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      SENSITIVE_KEY_PATTERN.test(key)
    ) {
      throw new TypeError('恢复草稿包含不允许保存的敏感字段。');
    }
    output[key] = copySafeJson(item, depth + 1);
  }
  return output;
}

/**
 * Validate a renderer-owned snapshot before it is retained by the main
 * process.  Close requests can time out while the renderer is unresponsive,
 * so the main process keeps the most recent validated snapshot in memory and
 * uses it as the fallback payload for the native recovery choice.
 *
 * @param {{ eventId?: unknown; draft?: unknown }} value
 * @returns {{ eventId: string; draft: Record<string, unknown> }}
 */
export function normalizeRecoverySnapshot(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.eventId !== 'string' ||
    value.eventId.length === 0 ||
    value.eventId.length > 128 ||
    value.eventId.includes('\0') ||
    !value.draft ||
    typeof value.draft !== 'object' ||
    Array.isArray(value.draft)
  ) {
    throw new TypeError('恢复草稿快照格式无效。');
  }
  const draft = copySafeJson(value.draft);
  const encoded = JSON.stringify({ eventId: value.eventId, draft });
  if (Buffer.byteLength(encoded, 'utf8') > MAX_RECOVERY_DRAFT_BYTES)
    throw new TypeError('恢复草稿过大，未保留快照。');
  return { eventId: value.eventId, draft };
}

function parseEnvelope(raw, expectedId = null) {
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.schemaVersion !== RECOVERY_SCHEMA_VERSION ||
    typeof value.id !== 'string' ||
    !RECOVERY_ID_PATTERN.test(value.id) ||
    (expectedId && value.id !== expectedId) ||
    typeof value.eventId !== 'string' ||
    value.eventId.length === 0 ||
    value.eventId.length > 128 ||
    typeof value.savedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.savedAt)) ||
    !value.draft ||
    typeof value.draft !== 'object' ||
    Array.isArray(value.draft)
  ) {
    throw new Error('恢复草稿格式无效。');
  }
  const draft = copySafeJson(value.draft);
  return {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    id: value.id,
    eventId: value.eventId,
    savedAt: value.savedAt,
    reason:
      typeof value.reason === 'string' && value.reason.length <= 80
        ? value.reason
        : 'close-save-failed',
    draft,
  };
}

/**
 * Persist a renderer draft outside the SQLite database.  The temporary file
 * is mode 0600 and renamed only after an fsync, so an interrupted shutdown
 * cannot leave a half-written recovery file.
 */
export async function persistRecoveryDraft({
  userDataPath,
  eventId,
  draft,
  reason = 'close-save-failed',
}) {
  if (
    typeof eventId !== 'string' ||
    eventId.length === 0 ||
    eventId.length > 128 ||
    eventId.includes('\0')
  ) {
    throw new TypeError('恢复草稿事件标识无效。');
  }
  if (typeof reason !== 'string' || reason.length > 80 || reason.includes('\0'))
    throw new TypeError('恢复草稿原因无效。');
  const safeDraft = normalizeRecoverySnapshot({ eventId, draft }).draft;
  const id = randomUUID();
  const envelope = {
    schemaVersion: RECOVERY_SCHEMA_VERSION,
    id,
    eventId,
    savedAt: new Date().toISOString(),
    reason,
    draft: safeDraft,
  };
  const encoded = `${JSON.stringify(envelope)}\n`;
  if (Buffer.byteLength(encoded, 'utf8') > MAX_RECOVERY_DRAFT_BYTES)
    throw new TypeError('恢复草稿过大，未写入磁盘。');

  const directory = recoveryDirectory(userDataPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // `mode` is ignored when the directory already exists; repair permissions
  // before writing so old installs cannot expose draft contents to other users.
  await chmod(directory, 0o700);
  const path = recoveryPath(userDataPath, id);
  const temporaryPath = join(directory, `.${id}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporaryPath, 'wx', 0o600);
    await handle.writeFile(encoded, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, path);
    await chmod(path, 0o600);
    return { id, eventId, savedAt: envelope.savedAt, reason, draft: safeDraft };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function listRecoveryDrafts(userDataPath) {
  const directory = recoveryDirectory(userDataPath);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const drafts = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -'.json'.length);
    if (!RECOVERY_ID_PATTERN.test(id)) continue;
    try {
      const info = await lstat(join(directory, entry.name));
      if (!info.isFile() || info.size > MAX_RECOVERY_DRAFT_BYTES) continue;
      drafts.push(
        parseEnvelope(await readFile(join(directory, entry.name), 'utf8'), id),
      );
    } catch {
      // A truncated or manually edited file is ignored and never exposed to
      // the renderer as if it were a valid recovery draft.
    }
  }
  drafts.sort(
    (left, right) => Date.parse(right.savedAt) - Date.parse(left.savedAt),
  );
  return drafts;
}

export async function readRecoveryDraft(userDataPath, id) {
  const path = recoveryPath(userDataPath, id);
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_RECOVERY_DRAFT_BYTES)
      throw new Error('恢复草稿格式无效。');
    return parseEnvelope(await readFile(path, 'utf8'), id);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('找不到恢复草稿。');
    throw error;
  }
}

export async function removeRecoveryDraft(userDataPath, id) {
  try {
    await rm(recoveryPath(userDataPath, id), { force: false });
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}
