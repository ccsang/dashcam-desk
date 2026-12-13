import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { readPrivateJson, writePrivateJson } from '../storage/secure-file.ts';

export function normalizeAmapKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value.trim();
  return /^[\x21-\x7e]{1,256}$/u.test(key) ? key : undefined;
}

/** The private directory is provisioned by the production MyGo workspace. */
export class LocalAmapSettingsStore {
  private path: string;

  constructor(path: string) {
    this.path = path;
  }

  private checkDirectory() {
    const info = lstatSync(dirname(this.path));
    if (!info.isDirectory() || (info.mode & 0o022) !== 0) throw Error('Invalid private directory');
  }

  load(): string | undefined {
    try {
      this.checkDirectory();
      const record = readPrivateJson(this.path, 4096) as {version?: unknown; key?: unknown} | undefined;
      return record?.version === 1 ? normalizeAmapKey(record.key) : undefined;
    } catch {
      return undefined;
    }
  }

  save(value: string): void {
    const key = normalizeAmapKey(value);
    if (!key) throw Error('Invalid Amap key');
    this.checkDirectory();
    writePrivateJson(this.path, `${this.path}.${randomUUID()}.tmp`, {version: 1, key});
  }
}
