import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { defaultOfflineReporterSettings } from '../export/case-summary.ts';
import type { PluginRegistry } from '../plugins/registry.ts';
import type { PluginSnapshot } from '../plugins/reconciler.ts';
import { amapPluginId } from '../../plugins/builtin/geo-amap/index.ts';
import { photoAnchorId } from '../../plugins/builtin/anchor-photo/index.ts';
import { isLockedVideoFile } from '../../plugins/builtin/anchor-locked-video/index.ts';
import { allVideosAnchorId } from '../../plugins/builtin/anchor-all-videos/index.ts';
import { normalizeAbsolutePath, type MediaIndex } from '../storage/media-index.ts';
import {
  ONBOARDING_PREFERENCE_KEY,
  parseOnboardingSettings,
  readOnboardingSettings,
  type OnboardingSettings,
} from './settings.ts';

const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'avi', 'ts', 'mts', 'm4v']);
const PHOTO_EXTS = new Set(['jpg', 'jpeg', 'png']);

export interface ProbeVideoSummary {
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  locked: boolean;
}

export async function quickProbeMediaStats(
  root: string,
  explicitFiles?: readonly string[],
): Promise<{
  stats: { photos: number; lockedVideos: number; totalVideos: number };
  videos: ProbeVideoSummary[];
}> {
  let photos = 0;
  let lockedVideos = 0;
  let totalVideos = 0;
  const videos: ProbeVideoSummary[] = [];

  if (explicitFiles && explicitFiles.length > 0) {
    for (const rawPath of explicitFiles) {
      try {
        const info = await lstat(rawPath);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        const name = basename(rawPath);
        if (name.startsWith('._')) continue;
        const ext = extname(name).slice(1).toLowerCase();
        if (PHOTO_EXTS.has(ext)) {
          photos += 1;
        } else if (VIDEO_EXTS.has(ext)) {
          const rel = relative(root, rawPath).split(sep).join('/') || name;
          const locked = isLockedVideoFile(rel, name);
          totalVideos += 1;
          if (locked) lockedVideos += 1;
          videos.push({ path: rawPath, relativePath: rel, name, size: info.size, mtimeMs: info.mtimeMs, locked });
        }
      } catch { /* skip unreadable entry */ }
    }
    videos.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { stats: { photos, lockedVideos, totalVideos }, videos: videos.slice(0, 500) };
  }

  const realRoot = normalizeAbsolutePath(await realpath(root));
  const pending = [realRoot];
  const excluded = new Set(['output', 'cases']);
  let inspected = 0;
  while (pending.length > 0 && inspected < 15_000) {
    const current = pending.pop()!;
    let dir;
    try { dir = await opendir(current); } catch { continue; }
    try {
      for await (const entry of dir) {
        if (inspected >= 15_000) break;
        const entryPath = join(current, entry.name);
        let info;
        try { info = await lstat(entryPath); } catch { continue; }
        if (info.isSymbolicLink()) continue;
        if (info.isDirectory()) {
          if (!entry.name.startsWith('.') && !excluded.has(entry.name.toLowerCase())) pending.push(entryPath);
          continue;
        }
        if (!info.isFile() || entry.name.startsWith('._')) continue;
        inspected += 1;
        const ext = extname(entry.name).slice(1).toLowerCase();
        if (PHOTO_EXTS.has(ext)) {
          photos += 1;
        } else if (VIDEO_EXTS.has(ext)) {
          const rel = relative(realRoot, entryPath).split(sep).join('/');
          const locked = isLockedVideoFile(rel, entry.name);
          totalVideos += 1;
          if (locked) lockedVideos += 1;
          videos.push({ path: entryPath, relativePath: rel, name: entry.name, size: info.size, mtimeMs: info.mtimeMs, locked });
        }
      }
    } finally {
      // iterator closes directory handle on completion
    }
  }
  videos.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { stats: { photos, lockedVideos, totalVideos }, videos: videos.slice(0, 500) };
}

export function selectAnchorProvider(
  snapshot: PluginSnapshot,
  preferredId: string | undefined,
  requestedId: string | undefined,
  explicitFilesOnly: boolean,
) {
  const providers = snapshot.providers('event.anchor@1');
  const choices = providers.map(item => item.ref);
  const chosenId = requestedId
    || (explicitFilesOnly ? allVideosAnchorId : undefined)
    || preferredId
    || photoAnchorId;
  const anchor = providers.find(item => item.ref.id === chosenId)
    ?? providers.find(item => item.ref.id === photoAnchorId)
    ?? providers[0];
  return { anchor, choices };
}

export function commonDirectoryForFiles(files: readonly string[]): string {
  const dirs = files.map(file => dirname(normalizeAbsolutePath(file)).split(sep));
  const first = dirs[0];
  let len = first.length;
  for (const parts of dirs.slice(1)) {
    let i = 0;
    while (i < len && i < parts.length && parts[i] === first[i]) i++;
    len = i;
  }
  return first.slice(0, len).join(sep) || sep;
}

export function readOnboardingState(index: MediaIndex, plugins?: PluginRegistry) {
  const settings = readOnboardingSettings(index.getPreference(ONBOARDING_PREFERENCE_KEY));
  const totalCases = index.listHistoryCases({ limit: 1 }).total;
  return {
    settings,
    shouldPrompt: !settings.completed && totalCases === 0,
    totalCases,
    defaults: plugins?.defaultBindings() ?? {},
  };
}

export async function saveOnboardingState(
  index: MediaIndex,
  rawBody: unknown,
  plugins?: PluginRegistry,
): Promise<{ settings: OnboardingSettings; shouldPrompt: boolean }> {
  const settings = parseOnboardingSettings(rawBody);
  index.setPreference(ONBOARDING_PREFERENCE_KEY, JSON.stringify(settings));
  if (plugins) {
    if (settings.anchorPluginId) {
      try { await plugins.selectDefault('event.anchor@1', settings.anchorPluginId); } catch { /* ignore */ }
    }
    const amapEntry = plugins.list().find(item => item.id === amapPluginId);
    if (amapEntry) {
      try {
        await plugins.update(amapPluginId, {
          config: {
            ...amapEntry.config,
            city: settings.cityCode,
            citylimit: Boolean(settings.cityCode),
          },
        });
      } catch { /* ignore */ }
    }
  }
  if (!index.getPreference('offlineReporterSettings')) {
    const syncedOffline = settings.region === 'shenzhen'
      ? { ...defaultOfflineReporterSettings, region: 'shenzhen' as const, channel: '三长信箱' }
      : { ...defaultOfflineReporterSettings, region: 'other' as const, channel: '12345 政务服务便民热线' };
    index.setPreference('offlineReporterSettings', JSON.stringify(syncedOffline));
  }
  return {
    settings,
    shouldPrompt: !settings.completed && index.listHistoryCases({ limit: 1 }).total === 0,
  };
}
