import { emptyConfig, type PlatformMaterial, type PlatformMaterialSpec, type PluginDefinition } from '../../../lib/plugins/contracts.ts';
import { renderCaseSummary } from '../../../lib/export/case-summary.ts';

export const offlineMaterialId = 'builtin.platform.offline';
export const offlineMaterialSpec: PlatformMaterialSpec = {
  channel: 'offline',
  requireReadablePlate: false,
  requireGps: false,
  maxBytes: null,
  maxFps: 30,
  codecs: ['h264', 'hevc'],
  coordinates: 'WGS-84',
};
export const offlineMaterial: PlatformMaterial = {
  ...offlineMaterialSpec,
  evidenceRoles: ['before', 'during', 'after'],
  renderReport: (summary, note) => renderCaseSummary(summary) + `\n反馈渠道：线下向交警反馈\n车牌情况：${summary.plate || '未能辨认，请结合原始画面核查'}\n线下备注：${note ?? ''}\n`,
};
export const offlineMaterialPlugin: PluginDefinition = {
  manifest: {
    id: offlineMaterialId,
    name: '线下交警反馈',
    version: '1.0.0',
    description: '线下向交警提交证据材料 · 无平台视频大小限制 · WGS-84 原生坐标',
    hostApi: '^1.0',
    runtime: 'builtin',
    provides: ['platform.material@1'],
    defaultPriority: 9_000,
    configSchema: emptyConfig,
    materialSpec: offlineMaterialSpec,
  },
  fixed: true,
  apply: () => ({extensions: {'platform.material@1': offlineMaterial}}),
};
