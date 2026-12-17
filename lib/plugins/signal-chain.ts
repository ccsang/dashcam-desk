import type {
  DesktopExtensionPoint,
  PluginListItem,
  PluginStatus,
} from './contracts.ts';

export type SignalChainSelectionMode = 'multi' | 'single' | 'priority';
export type SignalChainLed = 'active' | 'pending' | 'bypass' | 'error';
export type PedalTone = 'titanium' | 'amber' | 'emerald' | 'cobalt' | 'violet' | 'crimson';

export interface SignalChainSlotSpec {
  index: string;
  point: DesktopExtensionPoint;
  category: string;
  title: string;
  mode: SignalChainSelectionMode;
  optional: boolean;
  pedalModel: string;
  signalRole: string;
  pedalTone: PedalTone;
  description: string;
}

export interface SignalChainSummary {
  total: number;
  activeCount: number;
  pendingCount: number;
  bypassCount: number;
  errorCount: number;
  totalBackups: number;
  health: 'healthy' | 'attention' | 'error';
}

export interface SignalChainNodeState extends SignalChainSlotSpec {
  candidates: PluginListItem[];
  primary: PluginListItem | null;
  backups: PluginListItem[];
  backupCount: number;
  led: SignalChainLed;
  primaryNeedsAttention: boolean;
  configurableTarget: PluginListItem | null;
  transportSummary?: {
    installed: boolean;
    enabled: boolean;
    plugin: PluginListItem | null;
  };
}

export const SIGNAL_CHAIN_SLOTS: readonly SignalChainSlotSpec[] = [
  {
    index: '01',
    point: 'source.device@1',
    category: '设备',
    title: '素材设备',
    mode: 'multi',
    optional: false,
    pedalModel: '01',
    signalRole: 'SOURCE',
    pedalTone: 'titanium',
    description: '只读解析记录仪目录结构、文件名时间戳与每日 GPS 轨迹',
  },
  {
    index: '02',
    point: 'event.anchor@1',
    category: '锚点',
    title: '事件锚点',
    mode: 'single',
    optional: false,
    pedalModel: '02',
    signalRole: 'ANCHOR',
    pedalTone: 'amber',
    description: '决定由抓拍照片、加锁紧急视频还是全部视频切出待研判案件',
  },
  {
    index: '03',
    point: 'plate.recognizer@1',
    category: '车牌',
    title: '车牌识别',
    mode: 'priority',
    optional: true,
    pedalModel: '03',
    signalRole: 'PLATE OCR',
    pedalTone: 'emerald',
    description: '按优先级级联执行多引擎车牌识别，可随时直通跳过改为纯手动',
  },
  {
    index: '04',
    point: 'geo.provider@1',
    category: '地理',
    title: '地点解析',
    mode: 'priority',
    optional: true,
    pedalModel: '04',
    signalRole: 'GEOCODE',
    pedalTone: 'cobalt',
    description: '基于 GPS 轨迹逆地理编码并检索周边道路与交叉路口名称',
  },
  {
    index: '05',
    point: 'analysis.judgment@1',
    category: '研判',
    title: 'AI 研判',
    mode: 'single',
    optional: true,
    pedalModel: '05',
    signalRole: 'AI ASSIST',
    pedalTone: 'violet',
    description: '按需点击触发的视觉违法行为辅助分析，支持 Gemini 与 OpenAI 兼容网关',
  },
  {
    index: '06',
    point: 'platform.material@1',
    category: '平台',
    title: '导出提交',
    mode: 'single',
    optional: false,
    pedalModel: '06',
    signalRole: 'EXPORT',
    pedalTone: 'crimson',
    description: '控制导出视频体积/帧率/坐标系规格，并联动已激活的自动提交渠道',
  },
] as const;

export function summarizeSignalChain(nodes: readonly SignalChainNodeState[]): SignalChainSummary {
  let activeCount = 0;
  let pendingCount = 0;
  let bypassCount = 0;
  let errorCount = 0;
  let totalBackups = 0;
  for (const node of nodes) {
    if (node.led === 'active') activeCount++;
    else if (node.led === 'pending') pendingCount++;
    else if (node.led === 'bypass') bypassCount++;
    else if (node.led === 'error') errorCount++;
    totalBackups += node.backupCount;
  }
  const health = errorCount > 0 ? 'error' : pendingCount > 0 ? 'attention' : 'healthy';
  return {
    total: nodes.length,
    activeCount,
    pendingCount,
    bypassCount,
    errorCount,
    totalBackups,
    health,
  };
}

function isRunnableStatus(status: PluginStatus): boolean {
  return status === 'active' || status === 'draining';
}

function isUsableEntry(entry: PluginListItem): boolean {
  return (
    entry.enabled &&
    !entry.revoked &&
    entry.status !== 'unsupported_os' &&
    entry.status !== 'disabled'
  );
}

function resolveConfigurableTarget(
  primary: PluginListItem | null,
  candidates: readonly PluginListItem[],
): PluginListItem | null {
  const hasConfig = (entry: PluginListItem) =>
    entry.permissions.secretSlots.length > 0 ||
    Object.keys(entry.manifest.configSchema.properties).length > 0;
  if (primary && hasConfig(primary)) return primary;
  return candidates.find((entry) => entry.enabled && hasConfig(entry)) ?? candidates.find(hasConfig) ?? null;
}

export function resolveSignalChain(
  plugins: readonly PluginListItem[],
  defaults: Partial<Record<DesktopExtensionPoint, string>> = {},
): SignalChainNodeState[] {
  const transportPlugins = plugins.filter((entry) =>
    entry.manifest.provides.includes('platform.transport@1'),
  );

  return SIGNAL_CHAIN_SLOTS.map((slot) => {
    const candidates = plugins
      .filter((entry) => entry.manifest.provides.includes(slot.point))
      .sort((a, b) => a.priority - b.priority);

    let primary: PluginListItem | null = null;
    let backups: PluginListItem[] = [];

    if (slot.mode === 'single') {
      const explicitDefaultId =
        defaults[slot.point] ??
        candidates.find((entry) => entry.isDefault)?.id;
      const defaultEntry = explicitDefaultId
        ? candidates.find((entry) => entry.id === explicitDefaultId)
        : undefined;

      if (defaultEntry && isUsableEntry(defaultEntry)) {
        primary = defaultEntry;
      } else if (slot.point === 'platform.material@1') {
        const enabledNonOffline = candidates.find(
          (entry) =>
            isUsableEntry(entry) &&
            (entry.platformPolicy?.channel ?? entry.manifest.materialSpec?.channel) !== 'offline',
        );
        primary = enabledNonOffline ?? candidates.find(isUsableEntry) ?? null;
      } else {
        primary = candidates.find(isUsableEntry) ?? null;
      }

      backups = candidates.filter(
        (entry) => entry.id !== primary?.id && entry.enabled && isRunnableStatus(entry.status),
      );
    } else {
      const usable = candidates.filter(isUsableEntry);
      primary = usable[0] ?? null;
      backups = usable.filter(
        (entry) => entry.id !== primary?.id && isRunnableStatus(entry.status),
      );
    }

    let led: SignalChainLed = 'bypass';
    if (!primary) {
      led = slot.optional ? 'bypass' : 'error';
    } else if (primary.status === 'error' || primary.status === 'unsupported_os' || primary.revoked) {
      led = 'error';
    } else if (primary.status === 'pending') {
      led = 'pending';
    } else if (isRunnableStatus(primary.status)) {
      led = 'active';
    } else {
      led = slot.optional ? 'bypass' : 'pending';
    }

    let transportSummary: SignalChainNodeState['transportSummary'];
    if (slot.point === 'platform.material@1') {
      const primaryChannel =
        primary?.platformPolicy?.channel ?? primary?.manifest.materialSpec?.channel;
      const matchedTransport =
        transportPlugins.find((t) => t.enabled && (t.manifest.materialSpec?.channel === primaryChannel || t.id.startsWith(primary?.id.replace('.material', '') ?? '__none__'))) ??
        transportPlugins.find((t) => t.enabled) ??
        transportPlugins[0] ??
        null;
      transportSummary = {
        installed: transportPlugins.length > 0,
        enabled: transportPlugins.some((t) => t.enabled && t.status !== 'disabled'),
        plugin: matchedTransport,
      };
    }

    return {
      ...slot,
      candidates,
      primary,
      backups,
      backupCount: backups.length,
      led,
      primaryNeedsAttention: led === 'pending' || led === 'error',
      configurableTarget: resolveConfigurableTarget(primary, candidates),
      ...(transportSummary ? { transportSummary } : {}),
    };
  });
}
