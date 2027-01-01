import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  listRecoveryDrafts,
  persistRecoveryDraft,
  readRecoveryDraft,
  removeRecoveryDraft,
} from '../shared/recovery-draft.mjs';

const [, , profile, action] = process.argv;
const userDataPath = join(profile, 'user-data');
await mkdir(userDataPath, { recursive: true, mode: 0o700 });
if (await realpath(userDataPath) !== userDataPath) throw Error('用户资料目录无效。');
const recoveryDirectory = join(userDataPath, 'recovery-drafts');
await mkdir(recoveryDirectory, { mode: 0o700, recursive: true });
if (await realpath(recoveryDirectory) !== recoveryDirectory) throw Error('恢复资料目录无效。');

const chunks = [];
let length = 0;
for await (const chunk of process.stdin) {
  length += chunk.length;
  if (length > 2 * 1024 * 1024) throw Error('桌面操作请求过大。');
  chunks.push(chunk);
}
const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
const preferencesPath = join(userDataPath, 'mygo-preferences.json');

async function preferences() {
  try {
    if (!(await lstat(preferencesPath)).isFile()) throw Error('偏好文件无效。');
    return JSON.parse(await readFile(preferencesPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function savePreferences(update) {
  const current = await preferences();
  const temporary = join(userDataPath, `preferences-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify({ ...current, ...update })}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, preferencesPath);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

async function run() {
  switch (action) {
    case 'preferences-get':
      return (await preferences()).import ?? null;
    case 'preferences-set': {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
        typeof value.directory !== 'string' || value.directory.length > 4096 ||
        !Number.isFinite(value.timeOffsetSeconds)) throw Error('导入偏好无效。');
      const nextImport = {
        directory: value.directory,
        timeOffsetSeconds: value.timeOffsetSeconds,
      };
      if (value.shortcuts !== undefined) {
        if (!value.shortcuts || typeof value.shortcuts !== 'object' || Array.isArray(value.shortcuts)) {
          throw Error('快捷键偏好无效。');
        }
        const serialized = JSON.stringify(value.shortcuts);
        if (serialized.length > 8192) throw Error('快捷键偏好过大。');
        nextImport.shortcuts = value.shortcuts;
      }
      return savePreferences({ import: nextImport });
    }
    case 'library-get':
      return (await preferences()).query ?? null;
    case 'library-set':
      if (typeof value !== 'string' || value.length > 4096) throw Error('案件筛选无效。');
      return savePreferences({ query: value });
    case 'recovery-list':
      return listRecoveryDrafts(userDataPath);
    case 'recovery-read':
      return readRecoveryDraft(userDataPath, value);
    case 'recovery-persist':
      return persistRecoveryDraft({ userDataPath, eventId: value?.eventId, draft: value?.draft, reason: value?.reason });
    case 'recovery-delete':
      return removeRecoveryDraft(userDataPath, value);
    default:
      throw Error('不支持的桌面操作。');
  }
}

process.stdout.write(JSON.stringify(await run()));
