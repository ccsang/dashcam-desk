import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseSubmissionSession } from './session.ts';
import type { SubmissionSession } from './types.ts';

export type SubmissionProfile = Omit<SubmissionSession, 'token' | 'queryToken'>;

export function submissionProfile(session: SubmissionSession): SubmissionProfile {
  const {
    name,
    mobile,
    id_card,
    wechat_unionid,
    wechat_openid,
    wechat_mini_openid,
    is_real_name,
  } = session;
  return {
    name,
    mobile,
    id_card,
    wechat_unionid,
    wechat_openid,
    wechat_mini_openid,
    is_real_name,
  };
}

export interface SubmissionProfileStore {
  load(): SubmissionProfile | null;
  save(profile: SubmissionProfile): void;
  clear(): void;
  loadSession?(): SubmissionSession | null;
  loadSessionProvider?(): string | null;
  saveSession?(session: SubmissionSession, provider?: string): void;
  clearSession?(): void;
}

export function profilePathForPlugin(basePath: string, pluginId?: string): string {
  if (!pluginId) return basePath;
  const safe = pluginId.replace(/[^a-zA-Z0-9._-]/gu, '_');
  const directory = dirname(basePath);
  return resolve(directory, `submission-profile.${safe}.json`);
}

function sessionPathFromProfilePath(profilePath: string): string {
  const directory = dirname(profilePath);
  const name = basename(profilePath);
  if (name.startsWith('submission-profile')) {
    return join(directory, name.replace(/^submission-profile/u, 'submission-session'));
  }
  return join(directory, name.replace(/\.json$/iu, '.session.json'));
}

function readPrivateRecord(path: string, maxBytes: number): unknown | null {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writePrivateRecord(path: string, payload: unknown): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(directory, 0o700);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
    if (process.platform !== 'win32') chmodSync(path, 0o600);
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

/** Private identity + persisted active session storage in the user's Application Support folder. */
export class LocalSubmissionProfileStore implements SubmissionProfileStore {
  private path: string;
  private sessionPath: string;
  constructor(
    path = resolve(
      homedir(),
      'Library/Application Support/证据台/private/submission-profile.json',
    ),
  ) {
    this.path = path;
    this.sessionPath = sessionPathFromProfilePath(path);
  }
  load(): SubmissionProfile | null {
    try {
      const record = readPrivateRecord(this.path, 16_384) as {
        version?: unknown;
        profile?: unknown;
      } | null;
      if (!record || record.version !== 1) return null;
      return submissionProfile(
        parseSubmissionSession({ ...(record.profile as object), token: '0'.repeat(32) }),
      );
    } catch {
      return null;
    }
  }
  save(profile: SubmissionProfile): void {
    writePrivateRecord(this.path, { version: 1, profile });
  }
  loadSession(): SubmissionSession | null {
    try {
      const record = readPrivateRecord(this.sessionPath, 32_768) as {
        version?: unknown;
        session?: unknown;
      } | null;
      if (!record || record.version !== 1 || !record.session) return null;
      return parseSubmissionSession(record.session);
    } catch {
      return null;
    }
  }
  loadSessionProvider(): string | null {
    try {
      const record = readPrivateRecord(this.sessionPath, 32_768) as {
        version?: unknown;
        provider?: unknown;
      } | null;
      if (!record || record.version !== 1) return null;
      return typeof record.provider === 'string' &&
        record.provider.length <= 100 &&
        /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u.test(record.provider)
        ? record.provider
        : null;
    } catch {
      return null;
    }
  }
  saveSession(session: SubmissionSession, provider?: string): void {
    const parsed = parseSubmissionSession(session);
    writePrivateRecord(this.sessionPath, {
      version: 1,
      session: parsed,
      ...(provider ? { provider } : {}),
    });
  }
  clearSession(): void {
    rmSync(this.sessionPath, { force: true });
  }
  clear(): void {
    rmSync(this.path, { force: true });
    rmSync(this.sessionPath, { force: true });
  }
}
