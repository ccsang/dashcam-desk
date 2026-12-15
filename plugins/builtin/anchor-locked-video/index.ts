import { emptyConfig, type EventAnchorDetector, type PluginDefinition } from '../../../lib/plugins/contracts.ts';

export const lockedVideoAnchorId = 'builtin.anchor.locked-video';

const LOCKED_DIRECTORY_RE = /(?:^|\/)(?:event|ro|locked|lock|emr|sos|emergency|parking|sentryclips|g-?sensor|protected)(?:\/|$)/iu;
const LOCKED_NAME_RE = /(?:_e(?:_[a-z])?\.|_sos|_emr|_lock|_ro_|^ev\d{6,}|event_\d+|locked?_\d+)/iu;

export function defaultVideoAnchorOffset(durationSeconds?: number): number {
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 0;
  }
  return Math.min(15, Number((durationSeconds / 2).toFixed(2)));
}

export function isLockedVideoFile(relativePath: string, name: string): boolean {
  const normalized = relativePath.replace(/\\/gu, '/');
  return LOCKED_DIRECTORY_RE.test(normalized) || LOCKED_NAME_RE.test(name);
}

export const lockedVideoAnchorDetector: EventAnchorDetector = {
  detectAnchors({ files, selectedIds }) {
    const selected = selectedIds ? new Set(selectedIds) : null;
    return files
      .filter(file =>
        file.kind === 'video' &&
        (!selected || selected.has(file.id)) &&
        isLockedVideoFile(file.relativePath, file.name),
      )
      .map(file => ({
        kind: 'video' as const,
        mediaId: file.id,
        eventOffsetSeconds: defaultVideoAnchorOffset(file.durationSeconds),
        reason: 'locked-video',
        label: '锁定/紧急视频',
      }));
  },
};

export const lockedVideoAnchorPlugin: PluginDefinition = {
  manifest: {
    id: lockedVideoAnchorId,
    name: '锁定视频锚点',
    version: '1.0.0',
    description: '识别 Event / RO / Locked / EMR / SOS / SentryClips 等碰撞或手动加锁视频作为事件锚点',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['event.anchor@1'],
    defaultPriority: 20,
    configSchema: emptyConfig,
  },
  apply: () => ({ extensions: { 'event.anchor@1': lockedVideoAnchorDetector } }),
};
