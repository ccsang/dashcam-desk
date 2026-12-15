import { emptyConfig, type EventAnchorDetector, type PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { defaultVideoAnchorOffset } from '../anchor-locked-video/index.ts';

export const allVideosAnchorId = 'builtin.anchor.all-videos';

export const allVideosAnchorDetector: EventAnchorDetector = {
  detectAnchors({ files, selectedIds }) {
    const selected = selectedIds ? new Set(selectedIds) : null;
    return files
      .filter(file => file.kind === 'video' && (!selected || selected.has(file.id)))
      .map(file => ({
        kind: 'video' as const,
        mediaId: file.id,
        eventOffsetSeconds: defaultVideoAnchorOffset(file.durationSeconds),
        reason: selected ? 'manual-files' : 'all-videos',
        label: selected ? '已选视频片段' : '视频片段',
      }));
  },
};

export const allVideosAnchorPlugin: PluginDefinition = {
  manifest: {
    id: allVideosAnchorId,
    name: '全部视频（兜底）',
    version: '1.0.0',
    description: '兜底直接按勾选或全部行车视频逐段建案，无需抓拍照片或锁定标记',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['event.anchor@1'],
    defaultPriority: 10_000,
    configSchema: emptyConfig,
  },
  fixed: true,
  apply: () => ({ extensions: { 'event.anchor@1': allVideosAnchorDetector } }),
};
