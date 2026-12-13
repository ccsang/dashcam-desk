import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { PluginRef, SourceDevice } from './contracts.ts';
import type { PluginSnapshot } from './reconciler.ts';
import { assertDesktopTestPath } from '../runtime/desktop-test.ts';

export const GENERIC_SOURCE_ID = 'builtin.source.generic';
const QUICKJS_PROBE_TIMEOUT_MS = 1500;

export function indexedMediaEntries(
  files: readonly { name: string; relativePath: string }[],
  limit = 128,
): string[] {
  const dirs = new Set<string>();
  const items = new Set<string>();
  for (const file of files) {
    const normalized = file.relativePath.replaceAll('\\', '/').replace(/^(?:\.\/|\/)+/u, '');
    if (!normalized) continue;
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length > 1) dirs.add(`${parts[0]}/`);
    if (items.size < limit) items.add(normalized);
    if (items.size < limit && file.name) items.add(file.name);
  }
  return [...dirs, ...items];
}

export async function resolveSourceForCase(
  snapshot: PluginSnapshot | undefined,
  ref: PluginRef | undefined,
  getIndexedFiles: () => readonly { name: string; relativePath: string }[],
  cache?: WeakMap<PluginSnapshot, Map<string, SourceDevice | undefined>>,
  cacheKey?: string,
): Promise<SourceDevice | undefined> {
  const sources = snapshot?.providers('source.device@1') ?? [];
  const generic = sources.find(plugin => plugin.ref.id === GENERIC_SOURCE_ID)?.capability;
  if (ref) {
    return (
      sources.find(plugin => plugin.ref.contentHash === ref.contentHash)?.capability ??
      sources.find(plugin => plugin.ref.id === ref.id)?.capability ??
      generic
    );
  }
  if (snapshot && cache && cacheKey) {
    const bucket = cache.get(snapshot);
    if (bucket?.has(cacheKey)) return bucket.get(cacheKey);
  }
  const entries = indexedMediaEntries(getIndexedFiles());
  let detected: SourceDevice | undefined;
  if (entries.length > 0) {
    const probeDeadline = AbortSignal.timeout(QUICKJS_PROBE_TIMEOUT_MS);
    for (const provider of sources) {
      if (provider.ref.id === GENERIC_SOURCE_ID) continue;
      try {
        if (provider.manifest.runtime === 'quickjs-wasm' && probeDeadline.aborted) continue;
        if (await provider.capability.detect({entries}, provider.manifest.runtime === 'quickjs-wasm' ? probeDeadline : undefined)) {
          detected = provider.capability;
          break;
        }
      } catch { /* Fallback to the next active source device plugin. */ }
    }
  }
  const resolved = detected ?? generic;
  if (snapshot && cache && cacheKey) {
    let bucket = cache.get(snapshot);
    if (!bucket) {
      bucket = new Map();
      cache.set(snapshot, bucket);
    }
    bucket.set(cacheKey, resolved);
  }
  return resolved;
}

export async function sourceCandidates(snapshot: PluginSnapshot, rootPath: string, selected?: string) {
  await assertDesktopTestPath(rootPath);
  if (!(await lstat(rootPath)).isDirectory()) throw new Error('请选择实际素材目录。');
  const root = await realpath(resolve(rootPath));
  const providers = snapshot.providers('source.device@1');
  const chosen = selected && providers.find(plugin => plugin.ref.id === selected);
  if (chosen) return {source: chosen, choices: providers.map(plugin => plugin.ref)};
  const entries: string[] = [];
  const sample = async (directory: string, prefix: string, limit: number) => {
    let remaining = limit;
    for await (const entry of await opendir(directory, {bufferSize: 16})) {
      if (entry.isDirectory() || entry.isFile()) entries.push(`${prefix}${entry.name}${entry.isDirectory() ? '/' : ''}`);
      if (--remaining === 0) break;
    }
  };
  await sample(root, '', 64);
  for (const name of entries.filter(entry => entry.endsWith('/')).slice(0, 6)) {
    const path = join(root, name);
    if ((await lstat(path).catch(() => null))?.isDirectory() && await realpath(path).catch(() => '') === path)
      await sample(path, name, 12).catch(() => {});
  }
  const probeDeadline = AbortSignal.timeout(QUICKJS_PROBE_TIMEOUT_MS);
  for (const provider of providers) {
    try {
      if (provider.manifest.runtime === 'quickjs-wasm' && probeDeadline.aborted) continue;
      if (await provider.capability.detect({entries}, provider.manifest.runtime === 'quickjs-wasm' ? probeDeadline : undefined)) return {source: provider, choices: providers.map(plugin => plugin.ref)};
    } catch { /* The next device can still import this directory. */ }
  }
  throw new Error('素材来源不可用。');
}
