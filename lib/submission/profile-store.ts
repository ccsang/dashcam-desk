import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseSubmissionSession } from './session.ts';
import type { SubmissionSession } from './types.ts';

export type SubmissionProfile = Omit<SubmissionSession, 'token' | 'queryToken'>;

export function submissionProfile(session: SubmissionSession): SubmissionProfile {
  const { name, mobile, id_card, wechat_unionid, wechat_openid, wechat_mini_openid, is_real_name } = session;
  return { name, mobile, id_card, wechat_unionid, wechat_openid, wechat_mini_openid, is_real_name };
}

export interface SubmissionProfileStore {
  load(): SubmissionProfile | null;
  save(profile: SubmissionProfile): void;
  clear(): void;
}

export function profilePathForPlugin(basePath: string, pluginId?: string): string {
  if (!pluginId) return basePath;
  const safe = pluginId.replace(/[^a-zA-Z0-9._-]/gu, '_');
  const directory = dirname(basePath);
  return resolve(directory, `submission-profile.${safe}.json`);
}

/** Identity only, in the user's private Application Support folder; no token is serialized. */
export class LocalSubmissionProfileStore implements SubmissionProfileStore {
  private path: string;
  constructor(path = resolve(homedir(), 'Library/Application Support/证据台/private/submission-profile.json')) {
    this.path = path;
  }
  load(): SubmissionProfile | null {
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 16_384) return null;
      const record = JSON.parse(readFileSync(this.path, 'utf8')) as { version?: unknown; profile?: unknown };
      if (record.version !== 1) return null;
      return submissionProfile(parseSubmissionSession({ ...(record.profile as object), token: '0'.repeat(32) }));
    } catch {
      return null;
    }
  }
  save(profile: SubmissionProfile): void {
    const directory = dirname(this.path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, profile }), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.path);
      chmodSync(this.path, 0o600);
    } finally {
      if (existsSync(temporary)) rmSync(temporary, { force: true });
    }
  }
  clear(): void {
    rmSync(this.path, { force: true });
  }
}
