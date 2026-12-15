import { emptyConfig, type EventAnchorDetector, type PluginDefinition } from '../../../lib/plugins/contracts.ts';

export const photoAnchorId = 'builtin.anchor.photo';

export const photoAnchorDetector: EventAnchorDetector = {
  detectAnchors({ files, selectedIds }) {
    const selected = selectedIds ? new Set(selectedIds) : null;
    return files
      .filter(file => file.kind === 'photo' && (!selected || selected.has(file.id)))
      .map(file => ({
        kind: 'photo' as const,
        mediaId: file.id,
        reason: 'photo-trigger',
        label: '语音/手动拍照',
      }));
  },
};

export const photoAnchorPlugin: PluginDefinition = {
  manifest: {
    id: photoAnchorId,
    name: '拍照锚点',
    version: '1.0.0',
    description: '以行车记录仪语音拍照或抓拍照片作为违章事件锚点（适合万趣等带抓拍功能的设备）',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['event.anchor@1'],
    defaultPriority: 10,
    configSchema: emptyConfig,
  },
  apply: () => ({ extensions: { 'event.anchor@1': photoAnchorDetector } }),
};
