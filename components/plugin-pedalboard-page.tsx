'use client';

import * as React from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BrainCircuit,
  Camera,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  Crosshair,
  Globe,
  GripVertical,
  HardDrive,
  KeyRound,
  Lock,
  MapPin,
  PackageCheck,
  Plus,
  Power,
  ScanText,
  Send,
  Settings2,
  Store,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { formatVideoLimitMb } from '@/lib/export/upload-budget';
import type { DesktopExtensionPoint, PluginListItem } from '@/lib/plugins/contracts';
import {
  resolveSignalChain,
  summarizeSignalChain,
  type SignalChainLed,
  type SignalChainNodeState,
} from '@/lib/plugins/signal-chain';
import type { PluginMarketState } from './plugin-market';
import { PluginSettingsForm, requestPluginApi } from './plugin-settings-form';

const NODE_ICONS: Record<DesktopExtensionPoint, React.ComponentType<{ className?: string }>> = {
  'source.device@1': Camera,
  'event.anchor@1': Crosshair,
  'plate.recognizer@1': ScanText,
  'geo.provider@1': MapPin,
  'analysis.judgment@1': BrainCircuit,
  'platform.material@1': Send,
  'platform.transport@1': Send,
};

const LED_LABELS: Record<SignalChainLed, string> = {
  active: '运行中',
  pending: '待填 Key',
  bypass: '已直通',
  error: '需处理',
};

const MODE_LABELS: Record<SignalChainNodeState['mode'], string> = {
  multi: '可同时开启多个',
  single: '单选当前生效',
  priority: '拖拽或上下键调整顺序，按序回退',
};

const SOURCE_KIND_LABELS: Record<PluginListItem['sourceKind'], string> = {
  builtin: '随应用内置',
  registry: '在线已验签',
  local: '本地沙箱包',
};

function hasEditableConfig(entry: PluginListItem): boolean {
  return (
    entry.permissions.secretSlots.length > 0 ||
    Object.keys(entry.manifest.configSchema.properties).length > 0
  );
}

function needsNetwork(entry: PluginListItem): boolean {
  return entry.permissions.allowedOrigins.length > 0 || Boolean(entry.manifest.needsNetwork);
}

function formatPluginNetworkScope(entry: PluginListItem): string {
  if (entry.permissions.allowedOrigins.length > 0) {
    return `联网白名单 ${entry.permissions.allowedOrigins.length} 域`;
  }
  if (entry.manifest.needsNetwork) {
    return 'baseUrl' in entry.manifest.configSchema.properties
      ? '按需联网（自定义网关）'
      : '按需联网';
  }
  return '纯本地零联网';
}

function isEntryUnavailable(entry: PluginListItem): boolean {
  return entry.status === 'unsupported_os' || Boolean(entry.revoked);
}

function isEntryError(entry: PluginListItem): boolean {
  return Boolean(entry.revoked) || entry.status === 'error' || entry.status === 'unsupported_os';
}

function buildNodeTooltipOrder(node: SignalChainNodeState): string | null {
  const active = node.candidates.filter(
    (item) => item.enabled && item.status !== 'disabled' && !isEntryUnavailable(item),
  );
  if (active.length <= 1) return null;
  if (node.mode === 'priority') {
    const nums = ['①', '②', '③', '④', '⑤'];
    return active
      .slice(0, 4)
      .map((item, idx) => `${nums[idx] ?? `${idx + 1}.`} ${item.name}`)
      .join(' → ');
  }
  return active
    .slice(0, 4)
    .map((item) => item.name)
    .join(' · ');
}

function SignalConnector({
  active,
  attention,
}: {
  active: boolean;
  attention: boolean;
}) {
  const tone = attention ? 'attention' : active ? 'active' : 'idle';
  return (
    <li className="chain-connector" data-tone={tone} aria-hidden="true">
      <svg viewBox="0 0 36 24" className="chain-connector-svg" fill="none">
        <circle cx="3.5" cy="12" r="2.75" className="chain-port-dot" />
        <line x1="6.5" y1="12" x2="27.5" y2="12" className="chain-wire-track" />
        <line
          x1="6.5"
          y1="12"
          x2="27.5"
          y2="12"
          className="chain-wire-signal"
          data-animated={active ? 'true' : undefined}
        />
        <path d="M 24.5 8.5 L 29 12 L 24.5 15.5" className="chain-wire-arrow" />
        <circle cx="32.5" cy="12" r="2.75" className="chain-port-dot" />
      </svg>
    </li>
  );
}

function PluginDetails({ entry }: { entry: PluginListItem }) {
  return (
    <details className="chain-plugin-details">
      <summary>插件信息</summary>
      <div className="chain-plugin-details-body">
        {entry.manifest.description ? (
          <p className="chain-plugin-details-desc">{entry.manifest.description}</p>
        ) : null}
        <dl className="chain-plugin-details-grid">
          <div>
            <dt>版本</dt>
            <dd className="font-mono">v{entry.version}</dd>
          </div>
          <div>
            <dt>来源</dt>
            <dd>{SOURCE_KIND_LABELS[entry.sourceKind]}</dd>
          </div>
          <div>
            <dt>联网</dt>
            <dd>{formatPluginNetworkScope(entry)}</dd>
          </div>
          <div>
            <dt>标识</dt>
            <dd className="font-mono break-all">{entry.id}</dd>
          </div>
        </dl>
      </div>
    </details>
  );
}

function PluginMetaIcons({
  entry,
  includeTransport = true,
}: {
  entry: PluginListItem;
  includeTransport?: boolean;
}) {
  const policy = entry.platformPolicy ?? entry.manifest.materialSpec;
  const showNetwork = needsNetwork(entry);
  const showLimit = Boolean(policy?.maxBytes);
  const showTransport =
    includeTransport && entry.manifest.provides.includes('platform.transport@1');

  if (!showNetwork && !showLimit && !showTransport) return null;

  return (
    <span className="chain-meta-icons">
      {showLimit && policy?.maxBytes ? (
        <span className="chain-limit-pill">≤{formatVideoLimitMb(policy.maxBytes)}</span>
      ) : null}
      {showNetwork ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className="chain-meta-icon"
                aria-label={formatPluginNetworkScope(entry)}
              />
            }
          >
            <Globe className="size-3.5" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{formatPluginNetworkScope(entry)}</TooltipContent>
        </Tooltip>
      ) : null}
      {showTransport ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className="chain-meta-icon"
                data-tone="accent"
                aria-label="含自动提交通道"
              />
            }
          >
            <Send className="size-3" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>含自动提交通道</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  );
}

function PluginStatusCue({ entry }: { entry: PluginListItem }) {
  if (isEntryError(entry)) {
    return (
      <span className="chain-status-pill" data-led="error">
        <AlertCircle className="size-3" aria-hidden="true" />
        <span>{entry.status === 'unsupported_os' ? '不可用' : '异常'}</span>
      </span>
    );
  }
  if (entry.status === 'pending') {
    return (
      <span className="chain-status-pill" data-led="pending">
        <KeyRound className="size-3" aria-hidden="true" />
        <span>待填 Key</span>
      </span>
    );
  }
  return null;
}

export interface PluginPedalboardPageProps {
  initialState?: PluginMarketState;
  onChange?: (state: PluginMarketState) => void;
  onOpenMarket: (options?: { category?: string; source?: 'all' | 'catalog' }) => void;
}

export function PluginPedalboardPage({
  initialState,
  onChange,
  onOpenMarket,
}: PluginPedalboardPageProps) {
  const [data, setData] = React.useState<PluginMarketState | undefined>(initialState);
  const [selectedPoint, setSelectedPoint] = React.useState<DesktopExtensionPoint>('plate.recognizer@1');
  const [expandedOverrides, setExpandedOverrides] = React.useState<Record<string, boolean>>({});
  const [draggedId, setDraggedId] = React.useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const canMutate =
    typeof window !== 'undefined' && Boolean(window.evidenceDesktop?.pluginMarketRequest);

  React.useEffect(() => {
    let active = true;
    void requestPluginApi<PluginMarketState>('', 'GET')
      .then((next) => {
        if (!active) return;
        setError('');
        setData(next);
        onChange?.(next);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : '无法读取插件链路状态。');
      });
    return () => {
      active = false;
    };
  }, [onChange]);

  const allPlugins = React.useMemo(() => data?.plugins ?? [], [data]);
  const nodes = React.useMemo(
    () => resolveSignalChain(allPlugins, data?.defaults),
    [allPlugins, data?.defaults],
  );
  const summary = React.useMemo(() => summarizeSignalChain(nodes), [nodes]);
  const selectedNode = React.useMemo(
    () => nodes.find((n) => n.point === selectedPoint) ?? nodes[0],
    [nodes, selectedPoint],
  );

  const selectPoint = React.useCallback((point: DesktopExtensionPoint) => {
    setSelectedPoint(point);
    setDraggedId(null);
    setDropTargetId(null);
  }, []);

  function isCardExpanded(entry: PluginListItem, totalCount: number): boolean {
    if (entry.id in expandedOverrides) {
      return expandedOverrides[entry.id];
    }
    if (entry.status === 'pending') return true;
    return totalCount === 1 && hasEditableConfig(entry);
  }

  function toggleCardExpanded(pluginId: string, current: boolean) {
    setExpandedOverrides((prev) => ({ ...prev, [pluginId]: !current }));
  }

  async function mutate(
    path: string,
    method: string,
    body?: unknown,
    successText?: string,
  ): Promise<PluginMarketState | null> {
    if (!canMutate) {
      setError('当前为浏览器只读预览模式，修改插件配置或调整链路顺序请在 Dashcam Desk 桌面窗口中操作。');
      return null;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await requestPluginApi<PluginMarketState>(path, method, body);
      setData(next);
      onChange?.(next);
      if (successText) setNotice(successText);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : '插件链路更新失败。');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function selectNodePlugin(node: SignalChainNodeState, targetPluginId: string | null) {
    if (targetPluginId === null) {
      for (const candidate of node.candidates) {
        if (candidate.enabled && !candidate.fixed) {
          if (!(await mutate(`/${candidate.id}/state`, 'PUT', { enabled: false }))) return;
        }
      }
      setNotice(`${node.title}已直通`);
      return;
    }
    const target = allPlugins.find((entry) => entry.id === targetPluginId);
    if (!target) return;
    let latestState: PluginMarketState | null = null;
    if (!target.enabled) {
      latestState = await mutate(`/${targetPluginId}/state`, 'PUT', { enabled: true });
      if (!latestState) return;
    }
    if (node.mode === 'single') {
      latestState =
        (await mutate('/default', 'PUT', { point: node.point, pluginId: targetPluginId })) ??
        latestState;
    } else if (node.mode === 'priority') {
      const rest = allPlugins
        .filter((entry) => entry.manifest.provides.includes(node.point) && entry.id !== targetPluginId)
        .map((entry) => entry.id);
      latestState =
        (await mutate('/order', 'PUT', { point: node.point, ids: [targetPluginId, ...rest] })) ??
        latestState;
    }
    setNotice(`${node.title}已切换为 ${target.name}`);
  }

  async function toggleNodeBypass(node: SignalChainNodeState, enable?: boolean) {
    selectPoint(node.point);
    if (!node.optional) return;
    const shouldEnable = enable ?? node.led === 'bypass';
    if (shouldEnable) {
      const target =
        node.candidates.find((c) => !isEntryUnavailable(c)) ?? null;
      if (target) {
        await selectNodePlugin(node, target.id);
      }
    } else {
      await selectNodePlugin(node, null);
    }
  }

  async function movePriority(point: DesktopExtensionPoint, pluginId: string, offset: -1 | 1) {
    const ids = allPlugins
      .filter((entry) => entry.manifest.provides.includes(point))
      .sort((a, b) => a.priority - b.priority)
      .map((entry) => entry.id);
    const index = ids.indexOf(pluginId);
    if (index < 0 || index + offset < 0 || index + offset >= ids.length) return;
    [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
    await mutate('/order', 'PUT', { point, ids }, '已更新顺序');
  }

  async function reorderPriorityByDrop(
    point: DesktopExtensionPoint,
    sourceId: string,
    targetId: string,
  ) {
    if (sourceId === targetId) return;
    const ids = allPlugins
      .filter((entry) => entry.manifest.provides.includes(point))
      .sort((a, b) => a.priority - b.priority)
      .map((entry) => entry.id);
    const fromIndex = ids.indexOf(sourceId);
    const toIndex = ids.indexOf(targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, moved);
    await mutate('/order', 'PUT', { point, ids }, '已更新顺序');
  }

  function jumpToAttentionNode() {
    const target =
      nodes.find((n) => n.led === 'error') ?? nodes.find((n) => n.led === 'pending');
    if (target) selectPoint(target.point);
  }

  const healthLabel =
    summary.health === 'error'
      ? `${summary.errorCount} 处异常`
      : summary.health === 'attention'
        ? `${summary.pendingCount} 项待填 Key`
        : '已就绪';

  const standaloneTransportPlugins = React.useMemo(
    () =>
      allPlugins.filter(
        (entry) =>
          entry.manifest.provides.includes('platform.transport@1') &&
          !entry.manifest.provides.includes('platform.material@1'),
      ),
    [allPlugins],
  );

  // Compute display rank numbers only for active/enabled entries in priority mode.
  const enabledOrderById = React.useMemo(() => {
    const map = new Map<string, number>();
    if (!selectedNode || selectedNode.mode !== 'priority') return map;
    let rank = 1;
    for (const candidate of selectedNode.candidates) {
      if (candidate.enabled && candidate.status !== 'disabled' && !isEntryUnavailable(candidate)) {
        map.set(candidate.id, rank++);
      }
    }
    return map;
  }, [selectedNode]);

  return (
    <TooltipProvider delay={180} closeDelay={80}>
      <section className="chain-page" aria-label="插件处理链路">
        {/* Minimal Workspace Header */}
        <header className="chain-page-header">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="chain-page-title">插件处理链路</h1>
            {summary.health === 'healthy' ? (
              <span className="chain-health-badge" data-health="healthy">
                <i className="chain-health-dot" aria-hidden="true" />
                {healthLabel}
              </span>
            ) : (
              <button
                type="button"
                className="chain-health-badge"
                data-health={summary.health}
                onClick={jumpToAttentionNode}
              >
                <i className="chain-health-dot" aria-hidden="true" />
                {healthLabel}
              </button>
            )}
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenMarket({ source: 'all', category: '全部' })}
          >
            <Store className="size-3.5" aria-hidden="true" />
            <span>插件市场</span>
          </Button>
        </header>

        {/* Visual Signal Chain Canvas */}
        <div className="chain-canvas">
          <div className="chain-rail-stage">
            <Tooltip>
              <TooltipTrigger
                render={
                  <div className="chain-endpoint" data-side="in">
                    <HardDrive className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="chain-endpoint-label">原片</span>
                  </div>
                }
              />
              <TooltipContent side="bottom">行车记录仪原片只读接入</TooltipContent>
            </Tooltip>

            <ol className="chain-node-row">
              {nodes.map((node, index) => {
                const Icon = NODE_ICONS[node.point];
                const isSelected = selectedNode?.point === node.point;
                const nextNode = nodes[index + 1];
                const linkActive = node.led === 'active' && nextNode && nextNode.led === 'active';
                const linkAttention =
                  node.led === 'pending' ||
                  node.led === 'error' ||
                  nextNode?.led === 'pending' ||
                  nextNode?.led === 'error';
                const primaryName = node.primary
                  ? node.primary.name
                  : node.optional
                    ? '已直通'
                    : '未配置';
                const statusText = LED_LABELS[node.led];
                const orderSummary = buildNodeTooltipOrder(node);
                const visiblePips = node.candidates.slice(0, 5);
                const hasMorePips = node.candidates.length > 5;
                const isMultiActivePriority =
                  node.mode === 'priority' &&
                  node.candidates.filter(
                    (c) => c.enabled && c.status !== 'disabled' && !isEntryUnavailable(c),
                  ).length > 1;

                return (
                  <React.Fragment key={node.point}>
                    <li
                      className="chain-module"
                      data-tone={node.pedalTone}
                      data-led={node.led}
                      data-selected={isSelected ? 'true' : undefined}
                      data-node-point={node.point}
                    >
                      {node.led === 'bypass' ? (
                        <div className="chain-bypass-bridge" aria-hidden="true" />
                      ) : null}

                      {/* Module Header */}
                      <div className="chain-module-head">
                        <button
                          type="button"
                          className="chain-module-head-btn"
                          aria-pressed={isSelected}
                          onClick={() => selectPoint(node.point)}
                        >
                          <span className="chain-module-icon" aria-hidden="true">
                            <Icon className="size-3.5" />
                          </span>
                          <span className="chain-module-title">{node.title}</span>
                        </button>

                        {node.optional ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <button
                                  type="button"
                                  className="chain-power-btn"
                                  data-on={node.led !== 'bypass' ? 'true' : 'false'}
                                  disabled={busy}
                                  aria-label={
                                    node.led === 'bypass'
                                      ? `开启 ${node.title}`
                                      : `直通跳过 ${node.title}`
                                  }
                                  onClick={() => void toggleNodeBypass(node)}
                                />
                              }
                            >
                              <Power className="size-3" aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent side="top">
                              {node.led === 'bypass' ? '点击开启此环节' : '点击直通跳过'}
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span
                                  className="chain-dot"
                                  data-led={node.led}
                                  aria-label={`${node.title}：${statusText}`}
                                />
                              }
                            />
                            <TooltipContent side="top">{statusText}</TooltipContent>
                          </Tooltip>
                        )}
                      </div>

                      {/* Clickable Module Body with Tooltip */}
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              className="chain-module-body"
                              aria-label={`${node.title}：${primaryName}`}
                              aria-pressed={isSelected}
                              onClick={() => selectPoint(node.point)}
                            />
                          }
                        >
                          <div className="chain-module-readout">
                            <div className="chain-readout-name">{primaryName}</div>
                            {node.led === 'pending' ? (
                              <span className="chain-status-pill" data-led="pending">
                                <KeyRound className="size-2.5" aria-hidden="true" />
                                <span>填 Key</span>
                              </span>
                            ) : node.led === 'error' ? (
                              <span className="chain-status-pill" data-led="error">
                                <AlertCircle className="size-2.5" aria-hidden="true" />
                                <span>异常</span>
                              </span>
                            ) : null}
                          </div>

                          <div
                            className="chain-pip-bar"
                            data-cascade={isMultiActivePriority ? 'true' : undefined}
                            aria-hidden="true"
                          >
                            {visiblePips.map((item) => {
                              const isItemPrimary = node.primary?.id === item.id;
                              const isItemEnabled =
                                item.enabled &&
                                item.status !== 'disabled' &&
                                !isEntryUnavailable(item);
                              const pipState = isItemPrimary
                                ? 'primary'
                                : isItemEnabled
                                  ? 'enabled'
                                  : 'disabled';
                              return (
                                <span
                                  key={item.id}
                                  className="chain-pip"
                                  data-state={pipState}
                                />
                              );
                            })}
                            {hasMorePips ? <span className="chain-pip-more">+</span> : null}
                          </div>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" className="max-w-[260px] flex-col items-start gap-1">
                          <div className="font-medium">{node.title}</div>
                          <div className="opacity-85">{node.description}</div>
                          {orderSummary ? (
                            <div className="pt-0.5 text-[11px] opacity-75">{orderSummary}</div>
                          ) : null}
                        </TooltipContent>
                      </Tooltip>

                      {isSelected ? (
                        <span className="chain-selected-caret" aria-hidden="true" />
                      ) : null}
                    </li>

                    {index < nodes.length - 1 ? (
                      <SignalConnector
                        active={Boolean(linkActive)}
                        attention={Boolean(linkAttention)}
                      />
                    ) : null}
                  </React.Fragment>
                );
              })}
            </ol>

            <Tooltip>
              <TooltipTrigger
                render={
                  <div className="chain-endpoint" data-side="out">
                    <PackageCheck className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="chain-endpoint-label">成品</span>
                  </div>
                }
              />
              <TooltipContent side="bottom">输出完整证据包与提交材料</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Feedback Message */}
        {error ? (
          <p role="alert" className="chain-feedback" data-tone="error">
            {error}
          </p>
        ) : notice ? (
          <output aria-live="polite" className="chain-feedback" data-tone="ok">
            {notice}
          </output>
        ) : null}

        {/* Per-Plugin Independent Configuration Workspace */}
        {selectedNode ? (
          <section className="chain-config-deck" aria-label={`${selectedNode.title}插件配置`}>
            <div className="chain-config-head">
              <div className="flex items-center gap-2.5">
                <span className="chain-module-icon" data-tone={selectedNode.pedalTone} aria-hidden="true">
                  {(() => {
                    const SelectedIcon = NODE_ICONS[selectedNode.point];
                    return <SelectedIcon className="size-3.5" />;
                  })()}
                </span>
                <h2 className="text-[14px] font-semibold text-foreground">
                  {selectedNode.title}
                </h2>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        className="chain-config-help-btn"
                        aria-label={`${selectedNode.title}说明`}
                      />
                    }
                  >
                    <CircleHelp className="size-3.5" aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-[280px] flex-col items-start gap-1">
                    <div>{selectedNode.description}</div>
                    <div className="text-[11px] opacity-75">{MODE_LABELS[selectedNode.mode]}</div>
                  </TooltipContent>
                </Tooltip>
              </div>

              <div className="flex items-center gap-2.5">
                {selectedNode.optional ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="inline-flex items-center">
                          <Switch
                            checked={selectedNode.led !== 'bypass'}
                            disabled={busy}
                            aria-label={`开关 ${selectedNode.title}`}
                            onCheckedChange={(checked) =>
                              void toggleNodeBypass(selectedNode, checked)
                            }
                          />
                        </span>
                      }
                    />
                    <TooltipContent side="top">
                      {selectedNode.led === 'bypass' ? '开启此环节' : '关闭即直通跳过'}
                    </TooltipContent>
                  </Tooltip>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onOpenMarket({ source: 'catalog', category: selectedNode.category })
                  }
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>安装更多</span>
                </Button>
              </div>
            </div>

            {selectedNode.candidates.length === 0 ? (
              <div className="chain-empty-state">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onOpenMarket({ source: 'catalog', category: selectedNode.category })
                  }
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>前往市场安装</span>
                </Button>
              </div>
            ) : (
              <div className="chain-plugin-grid" data-mode={selectedNode.mode}>
                {selectedNode.candidates.map((candidate, idx) => {
                  const isPrimary = selectedNode.primary?.id === candidate.id;
                  const unavailable = isEntryUnavailable(candidate);
                  const hasError = isEntryError(candidate);
                  const editable = hasEditableConfig(candidate);
                  const expanded = isCardExpanded(candidate, selectedNode.candidates.length);
                  const isPriority = selectedNode.mode === 'priority';
                  const isSingle = selectedNode.mode === 'single';
                  const canReorder = isPriority && selectedNode.candidates.length > 1;
                  const orderRank = enabledOrderById.get(candidate.id);
                  const isDragging = draggedId === candidate.id;
                  const isDropTarget = dropTargetId === candidate.id && draggedId !== candidate.id;

                  return (
                    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard reordering is provided via the explicit up/down buttons. */
                    <article
                      key={candidate.id}
                      className="chain-plugin-card"
                      data-mode={selectedNode.mode}
                      data-primary={isPrimary ? 'true' : undefined}
                      data-disabled={!candidate.enabled ? 'true' : undefined}
                      data-dragging={isDragging ? 'true' : undefined}
                      data-drop-target={isDropTarget ? 'true' : undefined}
                      draggable={canReorder && !busy && canMutate}
                      onDragStart={(event) => {
                        if (!canReorder || busy || !canMutate) return;
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', candidate.id);
                        setDraggedId(candidate.id);
                      }}
                      onDragOver={(event) => {
                        if (!canReorder || !draggedId || draggedId === candidate.id) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDropTargetId(candidate.id);
                      }}
                      onDragLeave={() => {
                        if (dropTargetId === candidate.id) setDropTargetId(null);
                      }}
                      onDrop={(event) => {
                        if (!canReorder) return;
                        event.preventDefault();
                        const sourceId = draggedId ?? event.dataTransfer.getData('text/plain');
                        setDraggedId(null);
                        setDropTargetId(null);
                        if (sourceId && sourceId !== candidate.id) {
                          void reorderPriorityByDrop(selectedNode.point, sourceId, candidate.id);
                        }
                      }}
                      onDragEnd={() => {
                        setDraggedId(null);
                        setDropTargetId(null);
                      }}
                    >
                      <div className="chain-plugin-card-head">
                        {isSingle ? (
                          <button
                            type="button"
                            className="chain-plugin-row-trigger"
                            aria-pressed={isPrimary}
                            disabled={busy || unavailable}
                            onClick={() => {
                              if (!isPrimary) {
                                void selectNodePlugin(selectedNode, candidate.id);
                              }
                            }}
                          >
                            <span
                              className="chain-radio-ring"
                              data-checked={isPrimary ? 'true' : 'false'}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="chain-plugin-title-row">
                                <h3 className="chain-plugin-name">{candidate.name}</h3>
                                <PluginMetaIcons entry={candidate} />
                                <PluginStatusCue entry={candidate} />
                              </div>
                              {hasError && candidate.reason ? (
                                <p className="chain-plugin-error">{candidate.reason}</p>
                              ) : null}
                            </div>
                          </button>
                        ) : (
                          <div className="chain-plugin-row-static">
                            {isPriority ? (
                              <span className="chain-order-cluster">
                                {canReorder ? (
                                  <span
                                    className="chain-drag-handle"
                                    aria-hidden="true"
                                    title="拖拽排序"
                                  >
                                    <GripVertical className="size-3.5" />
                                  </span>
                                ) : null}
                                <span
                                  className="chain-order-badge"
                                  data-active={orderRank ? 'true' : 'false'}
                                  data-primary={orderRank === 1 ? 'true' : undefined}
                                >
                                  {orderRank ?? '–'}
                                </span>
                              </span>
                            ) : null}
                            <div className="min-w-0 flex-1">
                              <div className="chain-plugin-title-row">
                                <h3 className="chain-plugin-name">{candidate.name}</h3>
                                <PluginMetaIcons entry={candidate} />
                                <PluginStatusCue entry={candidate} />
                              </div>
                              {hasError && candidate.reason ? (
                                <p className="chain-plugin-error">{candidate.reason}</p>
                              ) : null}
                            </div>
                          </div>
                        )}

                        <div className="chain-plugin-card-controls">
                          {canReorder ? (
                            <div className="chain-order-arrows">
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      type="button"
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={`上移 ${candidate.name}`}
                                      disabled={busy || idx <= 0}
                                      onClick={() =>
                                        void movePriority(selectedNode.point, candidate.id, -1)
                                      }
                                    />
                                  }
                                >
                                  <ArrowUp className="size-3.5" />
                                </TooltipTrigger>
                                <TooltipContent>上移</TooltipContent>
                              </Tooltip>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      type="button"
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={`下移 ${candidate.name}`}
                                      disabled={busy || idx >= selectedNode.candidates.length - 1}
                                      onClick={() =>
                                        void movePriority(selectedNode.point, candidate.id, 1)
                                      }
                                    />
                                  }
                                >
                                  <ArrowDown className="size-3.5" />
                                </TooltipTrigger>
                                <TooltipContent>下移</TooltipContent>
                              </Tooltip>
                            </div>
                          ) : null}

                          {!isSingle ? (
                            candidate.fixed ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <span
                                      className="chain-lock-icon"
                                      aria-label="核心内置模块，保持常驻"
                                    />
                                  }
                                >
                                  <Lock className="size-3.5" aria-hidden="true" />
                                </TooltipTrigger>
                                <TooltipContent>核心内置模块，保持常驻</TooltipContent>
                              </Tooltip>
                            ) : (
                              <Switch
                                checked={candidate.enabled}
                                disabled={busy || unavailable}
                                aria-label={`启用 ${candidate.name}`}
                                onCheckedChange={(enabled) =>
                                  void mutate(`/${candidate.id}/state`, 'PUT', { enabled })
                                }
                              />
                            )
                          ) : null}

                          {candidate.status === 'pending' && !expanded ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                              aria-expanded={expanded}
                              onClick={() => toggleCardExpanded(candidate.id, expanded)}
                            >
                              <KeyRound className="size-3" aria-hidden="true" />
                              <span>填写 Key</span>
                            </Button>
                          ) : (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="icon-xs"
                                    variant={expanded ? 'secondary' : 'ghost'}
                                    aria-expanded={expanded}
                                    aria-label={
                                      expanded
                                        ? `收起 ${candidate.name}`
                                        : editable
                                          ? `配置 ${candidate.name}`
                                          : `测试与详情 ${candidate.name}`
                                    }
                                    onClick={() => toggleCardExpanded(candidate.id, expanded)}
                                  />
                                }
                              >
                                {expanded ? (
                                  <ChevronUp className="size-3.5" />
                                ) : editable ? (
                                  <Settings2 className="size-3.5" />
                                ) : (
                                  <ChevronDown className="size-3.5" />
                                )}
                              </TooltipTrigger>
                              <TooltipContent>
                                {expanded ? '收起' : editable ? '配置参数' : '测试与插件信息'}
                              </TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      {expanded ? (
                        <div className="chain-plugin-card-body">
                          <PluginSettingsForm
                            key={`${candidate.id}:${candidate.contentHash}:${candidate.configRevision}`}
                            entry={candidate}
                            disabled={busy || !canMutate}
                            save={async (change) => {
                              await mutate(
                                `/${candidate.id}/state`,
                                'PUT',
                                change,
                                `已保存 ${candidate.name}`,
                              );
                            }}
                          />
                          <PluginDetails entry={candidate} />
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}

            {/* Standalone Transport Plugins */}
            {selectedNode.point === 'platform.material@1' && standaloneTransportPlugins.length > 0 ? (
              <div className="space-y-2.5 pt-2">
                <h3 className="text-xs font-medium text-muted-foreground">自动提交通道</h3>
                <div className="chain-plugin-grid" data-mode="multi">
                  {standaloneTransportPlugins.map((transport) => {
                    const hasError = isEntryError(transport);
                    const editable = hasEditableConfig(transport);
                    const expanded = isCardExpanded(
                      transport,
                      standaloneTransportPlugins.length,
                    );
                    return (
                      <article
                        key={transport.id}
                        className="chain-plugin-card"
                        data-disabled={!transport.enabled ? 'true' : undefined}
                      >
                        <div className="chain-plugin-card-head">
                          <div className="chain-plugin-row-static">
                            <div className="min-w-0 flex-1">
                              <div className="chain-plugin-title-row">
                                <h3 className="chain-plugin-name">{transport.name}</h3>
                                <PluginMetaIcons entry={transport} includeTransport={false} />
                                <PluginStatusCue entry={transport} />
                              </div>
                              {hasError && transport.reason ? (
                                <p className="chain-plugin-error">{transport.reason}</p>
                              ) : null}
                            </div>
                          </div>
                          <div className="chain-plugin-card-controls">
                            <Switch
                              checked={transport.enabled}
                              disabled={busy}
                              aria-label={`启用 ${transport.name}`}
                              onCheckedChange={(enabled) =>
                                void mutate(`/${transport.id}/state`, 'PUT', { enabled })
                              }
                            />
                            {transport.status === 'pending' && !expanded ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                                aria-expanded={expanded}
                                onClick={() => toggleCardExpanded(transport.id, expanded)}
                              >
                                <KeyRound className="size-3" aria-hidden="true" />
                                <span>填写 Key</span>
                              </Button>
                            ) : (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      type="button"
                                      size="icon-xs"
                                      variant={expanded ? 'secondary' : 'ghost'}
                                      aria-expanded={expanded}
                                      aria-label={
                                        expanded
                                          ? `收起 ${transport.name}`
                                          : editable
                                            ? `配置 ${transport.name}`
                                            : `测试与详情 ${transport.name}`
                                      }
                                      onClick={() => toggleCardExpanded(transport.id, expanded)}
                                    />
                                  }
                                >
                                  {expanded ? (
                                    <ChevronUp className="size-3.5" />
                                  ) : editable ? (
                                    <Settings2 className="size-3.5" />
                                  ) : (
                                    <ChevronDown className="size-3.5" />
                                  )}
                                </TooltipTrigger>
                                <TooltipContent>
                                  {expanded ? '收起' : editable ? '配置参数' : '测试与插件信息'}
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        </div>
                        {expanded ? (
                          <div className="chain-plugin-card-body">
                            <PluginSettingsForm
                              key={`${transport.id}:${transport.contentHash}:${transport.configRevision}`}
                              entry={transport}
                              disabled={busy || !canMutate}
                              save={async (change) => {
                                await mutate(
                                  `/${transport.id}/state`,
                                  'PUT',
                                  change,
                                  `已保存 ${transport.name}`,
                                );
                              }}
                            />
                            <PluginDetails entry={transport} />
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}
      </section>
    </TooltipProvider>
  );
}
