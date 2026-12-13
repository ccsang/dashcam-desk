import { rmSync } from 'node:fs';
import { readPrivateJson, writePrivateJson } from '../storage/secure-file.ts';
import type { DesktopPluginManifest } from './contracts.ts';

const MAX_BYTES = 128 * 1024;
type Secrets = Record<string, Record<string, string>>;
export function validateSecrets(manifest: DesktopPluginManifest, input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('插件密钥格式无效。');
  const values = Object.entries(input);
  if (values.some(([key, value]) => !manifest.secretSlots?.some(slot => slot.key === key) ||
    typeof value !== 'string' || value.length > 512 || Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)))
    throw new Error('插件密钥格式无效。');
  return Object.fromEntries(values);
}

export class PluginSecretStore {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
    rmSync(`${path}.tmp`, {force: true});
  }
  private read(): Secrets {
    try {
      const value = readPrivateJson(this.path, MAX_BYTES) ?? {};
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value as Secrets;
    } catch {throw new Error('插件密钥文件无效。');}
  }
  get(id: string, key: string) {
    const value = this.read();
    const slots = Object.hasOwn(value, id) ? value[id] : undefined;
    return slots && Object.hasOwn(slots, key) && typeof slots[key] === 'string' ? slots[key] : undefined;
  }
  save(id: string, update: Record<string, string>) {
    const secrets = this.read();
    const slots = {...secrets[id], ...update};
    for (const key of Object.keys(slots)) if (!slots[key]) delete slots[key];
    if (Object.keys(slots).length) secrets[id] = slots;
    else delete secrets[id];
    const json = JSON.stringify(secrets);
    if (Buffer.byteLength(json) > MAX_BYTES) throw new Error('插件密钥存储超限。');
    writePrivateJson(this.path, `${this.path}.tmp`, secrets);
  }
}
