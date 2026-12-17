'use client';

import * as React from 'react';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BrainCircuit,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  MapPin,
  Power,
  ScanText,
  Send,
  ShieldCheck,
  Store,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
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
  pending: '待配置',
  bypass: '已直通',
  error: '需处理',
};

const MODE_LABELS: Record<SignalChainNodeState['mode'], string> = {
  multi: '多源并行',
  single: '单选默认',
  priority: '级联回退',
};

function formatCascadeRank(idx: number): string {
  if (idx === 0) return '1st 主力';
  if (idx === 1) return '2nd 备选';
  if (idx === 2) return '3rd 兜底';
  return `${idx + 1}th 备选`;
}

function hasEditableConfig(entry: PluginListItem): boolean {
  return (
    entry.permissions.secretSlots.length > 0 ||
    Object.keys(entry.manifest.configSchema.properties).length > 0
  );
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

function formatPluginStatus(entry: PluginListItem): { label: string; tone: SignalChainLed } {
  if (entry.revoked || entry.status === 'error' || entry.status === 'unsupported_os') {
    return { label: entry.status === 'unsupported_os' ? '当前系统不可用' : '异常', tone: 'error' };
  }
  if (!entry.enabled || entry.status === 'disabled') {
    return { label: '已停用', tone: 'bypass' };
  }
  if (entry.status === 'pending') {
    return { label: '待配 Key', tone: 'pending' };
  }
  return { label: '运行中', tone: 'active' };
}

function SignalConnector({
  active,
  attention,
  animated,
}: {
  active: boolean;
  attention: boolean;
  animated: boolean;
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
          data-animated={animated && active ? 'true' : undefined}
        />
        <path d="M 24.5 8.5 L 29 12 L 24.5 15.5" className="chain-wire-arrow" />
        <circle cx="32.5" cy="12" r="2.75" className="chain-port-dot" />
      </svg>
    </li>
  );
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
  const [animateFlow, setAnimateFlow] = React.useState(true);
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

  function isCardExpanded(entry: PluginListItem, isPrimary: boolean, totalCount: number): boolean {
    if (entry.id in expandedOverrides) {
      return expandedOverrides[entry.id];
    }
    if (totalCount === 1) return true;
    if (entry.status === 'pending') return true;
    return isPrimary;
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
      setNotice(`${node.title}已切换为直通跳过`);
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
    setNotice(`已将 ${node.title} 主用模块设为 ${target.name}`);
  }

  async function toggleNodeBypass(node: SignalChainNodeState) {
    setSelectedPoint(node.point);
    if (!node.optional) return;
    if (node.led === 'bypass') {
      const target =
        node.candidates.find((c) => c.status !== 'unsupported_os' && !c.revoked) ?? null;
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
    await mutate('/order', 'PUT', { point, ids }, '已更新级联执行顺序');
  }

  const healthLabel =
    summary.health === 'error'
      ? `${summary.errorCount} 处异常需处理`
      : summary.health === 'attention'
        ? `${summary.pendingCount} 项待配置 Key`
        : '全链路已就绪';

  const standaloneTransportPlugins = React.useMemo(
    () =>
      allPlugins.filter(
        (entry) =>
          entry.manifest.provides.includes('platform.transport@1') &&
          !entry.manifest.provides.includes('platform.material@1'),
      ),
    [allPlugins],
  );

  return (
    <section className="chain-page" aria-label="插件效果器链路">
      {/* Native-styled Workspace Header */}
      <header className="chain-page-header">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="chain-page-title">插件处理链路</h1>
            <span className="chain-health-badge" data-health={summary.health}>
              <i className="chain-health-dot" aria-hidden="true" />
              {healthLabel}
            </span>
          </div>
          <p className="chain-page-subtitle">
            行车记录仪原片以只读方式接入，按 6 个效果模块顺序串联处理；点击任意节点即可分别配置该环节下的全部插件。
          </p>
        </div>

        <div className="chain-header-actions">
          <div className="chain-stat-strip" aria-label="链路概览">
            <span>
              <strong>
                {summary.activeCount}/{summary.total}
              </strong>{' '}
              运行中
            </span>
            <span className="chain-stat-sep" aria-hidden="true" />
            <span>
              <strong>+{summary.totalBackups}</strong> 级联备选
            </span>
            <span className="chain-stat-sep" aria-hidden="true" />
            <span>
              <strong>{allPlugins.length}</strong> 已装插件
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenMarket({ source: 'all', category: '全部' })}
          >
            <Store className="size-3.5" aria-hidden="true" />
            <span>插件市场</span>
            <ArrowRight className="size-3.5 opacity-65" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Light Precision Signal Chain Canvas */}
      <div className="chain-canvas">
        <div className="chain-canvas-bar">
          <div className="chain-canvas-legend">
            <span className="chain-canvas-caption">信号流向：原片输入 → 证据输出</span>
            <span className="chain-legend-item">
              <i className="chain-dot" data-led="active" />
              运行中
            </span>
            <span className="chain-legend-item">
              <i className="chain-dot" data-led="pending" />
              待配 Key
            </span>
            <span className="chain-legend-item">
              <i className="chain-dot" data-led="bypass" />
              已直通
            </span>
            <span className="chain-legend-item">
              <i className="chain-dot" data-led="error" />
              需处理
            </span>
          </div>
          <button
            type="button"
            className="chain-flow-toggle"
            aria-pressed={animateFlow}
            onClick={() => setAnimateFlow((v) => !v)}
          >
            <Activity className="size-3.5" aria-hidden="true" />
            <span>{animateFlow ? '流向动画：开' : '流向动画：关'}</span>
          </button>
        </div>

        <div className="chain-rail-stage">
          <div className="chain-endpoint" data-side="in" aria-hidden="true">
            <span className="chain-endpoint-badge">IN</span>
            <span className="chain-endpoint-label">原片只读</span>
          </div>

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
                  ? '已直通跳过'
                  : '未配置模块';
              const statusText =
                node.primaryNeedsAttention && node.primary?.status === 'pending'
                  ? '待配 Key'
                  : LED_LABELS[node.led];

              const stackPreview =
                node.mode === 'priority'
                  ? node.candidates.slice(0, 3)
                  : node.mode === 'multi'
                    ? node.candidates.filter((c) => c.enabled).slice(0, 3)
                    : [];

              const platformPolicy =
                node.point === 'platform.material@1'
                  ? (node.primary?.platformPolicy ?? node.primary?.manifest.materialSpec)
                  : undefined;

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
                      <div className="chain-bypass-bridge" aria-hidden="true">
                        <span>直通跳过</span>
                      </div>
                    ) : null}

                    {/* Module Header */}
                    <div className="chain-module-head">
                      <button
                        type="button"
                        className="chain-module-head-btn"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedPoint(node.point)}
                      >
                        <span className="chain-module-index">{node.index}</span>
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="chain-module-title">{node.title}</span>
                      </button>

                      {node.optional ? (
                        <button
                          type="button"
                          className="chain-power-btn"
                          data-on={node.led !== 'bypass' ? 'true' : 'false'}
                          disabled={busy}
                          title={node.led === 'bypass' ? '点击开启此环节' : '点击直通跳过此环节'}
                          aria-label={
                            node.led === 'bypass' ? `开启 ${node.title}` : `直通跳过 ${node.title}`
                          }
                          onClick={() => void toggleNodeBypass(node)}
                        >
                          <Power className="size-3" aria-hidden="true" />
                        </button>
                      ) : (
                        <span
                          className="chain-dot"
                          data-led={node.led}
                          title={statusText}
                          aria-label={`${node.title}：${statusText}`}
                        />
                      )}
                    </div>

                    {/* Clickable Module Body */}
                    <button
                      type="button"
                      className="chain-module-body"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedPoint(node.point)}
                    >
                      <div className="chain-module-readout">
                        <div className="chain-readout-name" title={primaryName}>
                          {primaryName}
                        </div>
                        {node.led !== 'active' ? (
                          <div>
                            <span className="chain-status-pill" data-led={node.led}>
                              {statusText}
                            </span>
                          </div>
                        ) : null}

                        {stackPreview.length > 1 ? (
                          <div className="chain-mini-stack">
                            {stackPreview.map((item, idx) => (
                              <span
                                key={item.id}
                                className="chain-mini-chip"
                                data-active={item.enabled && item.status !== 'disabled' ? 'true' : 'false'}
                                title={item.name}
                              >
                                {node.mode === 'priority' ? `${idx + 1}. ` : ''}
                                {item.name}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="chain-readout-meta">
                            {node.point === 'platform.material@1' ? (
                              <span>
                                {platformPolicy?.maxBytes
                                  ? `上限 ${formatVideoLimitMb(platformPolicy.maxBytes)}`
                                  : '本地导出 · 无体积上限'}
                                {node.transportSummary?.installed
                                  ? node.transportSummary.enabled
                                    ? ' · 自动提交已开'
                                    : ' · 仅导出'
                                  : ''}
                              </span>
                            ) : node.candidates.length > 1 ? (
                              <span>共 {node.candidates.length} 个可选模块</span>
                            ) : node.primary ? (
                              <span>
                                v{node.primary.version} · {formatPluginNetworkScope(node.primary)}
                              </span>
                            ) : (
                              <span>点击配置模块</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="chain-module-foot">
                        <span className="chain-mode-tag">{MODE_LABELS[node.mode]}</span>
                        <span className="chain-select-cue">
                          {isSelected ? '正在配置' : `${node.candidates.length} 个插件`}
                        </span>
                      </div>
                    </button>

                    {isSelected ? (
                      <span className="chain-selected-caret" aria-hidden="true" />
                    ) : null}
                  </li>

                  {index < nodes.length - 1 ? (
                    <SignalConnector
                      active={Boolean(linkActive)}
                      attention={Boolean(linkAttention)}
                      animated={animateFlow}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </ol>

          <div className="chain-endpoint" data-side="out" aria-hidden="true">
            <span className="chain-endpoint-badge">OUT</span>
            <span className="chain-endpoint-label">证据成品</span>
          </div>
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
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="chain-stage-badge" data-tone={selectedNode.pedalTone}>
                {selectedNode.index}
              </span>
              <h2 className="text-[14px] font-semibold text-foreground">
                {selectedNode.title}
              </h2>
              <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                {MODE_LABELS[selectedNode.mode]}
              </span>
              <span className="text-xs text-muted-foreground">{selectedNode.description}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedNode.optional ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || selectedNode.led === 'bypass'}
                  onClick={() => void selectNodePlugin(selectedNode, null)}
                >
                  {selectedNode.led === 'bypass' ? '当前已直通' : '直通跳过此环节'}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  onOpenMarket({ source: 'catalog', category: selectedNode.category })
                }
              >
                去市场安装更多{selectedNode.category}插件
              </Button>
            </div>
          </div>

          {selectedNode.candidates.length === 0 ? (
            <div className="chain-empty-state">
              <p className="text-sm text-muted-foreground">
                当前环节尚未安装可用插件，可前往插件市场浏览并安装。
              </p>
            </div>
          ) : (
            <div
              className="chain-plugin-grid"
              data-count={selectedNode.candidates.length === 1 ? 'single' : 'multi'}
            >
              {selectedNode.candidates.map((candidate, idx) => {
                const isPrimary = selectedNode.primary?.id === candidate.id;
                const unavailable =
                  candidate.status === 'unsupported_os' || Boolean(candidate.revoked);
                const statusInfo = formatPluginStatus(candidate);
                const policy = candidate.platformPolicy ?? candidate.manifest.materialSpec;
                const editable = hasEditableConfig(candidate);
                const expanded = isCardExpanded(
                  candidate,
                  isPrimary,
                  selectedNode.candidates.length,
                );
                const rankLabel =
                  selectedNode.mode === 'priority'
                    ? formatCascadeRank(idx)
                    : isPrimary
                      ? '当前默认'
                      : candidate.enabled
                        ? '并行启用'
                        : '未启用';

                return (
                  <article
                    key={candidate.id}
                    className="chain-plugin-card"
                    data-primary={isPrimary ? 'true' : undefined}
                    data-disabled={!candidate.enabled ? 'true' : undefined}
                  >
                    <div className="chain-plugin-card-head">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="chain-rank-pill"
                            data-primary={isPrimary ? 'true' : undefined}
                          >
                            {rankLabel}
                          </span>
                          <h3 className="text-[13.5px] font-semibold text-foreground">
                            {candidate.name}
                          </h3>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            v{candidate.version}
                          </span>
                          <span className="chain-status-pill" data-led={statusInfo.tone}>
                            {statusInfo.label}
                          </span>
                        </div>

                        {candidate.reason || candidate.manifest.description ? (
                          <p className="text-xs text-muted-foreground">
                            {candidate.reason || candidate.manifest.description}
                          </p>
                        ) : null}

                        <div className="chain-plugin-meta">
                          <span className="inline-flex items-center gap-1">
                            <ShieldCheck className="size-3 text-emerald-600" aria-hidden="true" />
                            {candidate.sourceKind === 'builtin'
                              ? '随应用内置'
                              : candidate.sourceKind === 'registry'
                                ? '在线已验签'
                                : '本地沙箱包'}
                          </span>
                          <span>{formatPluginNetworkScope(candidate)}</span>
                          <span className="font-mono">{candidate.id}</span>
                          {policy ? (
                            <span>
                              {policy.maxBytes
                                ? `上传上限 ${formatVideoLimitMb(policy.maxBytes)}`
                                : '无上传体积上限'}
                            </span>
                          ) : null}
                          {candidate.manifest.provides.includes('platform.transport@1') ? (
                            <span>含自动提交通道</span>
                          ) : null}
                        </div>
                      </div>

                      <div className="chain-plugin-card-controls">
                        {selectedNode.mode === 'priority' && selectedNode.candidates.length > 1 ? (
                          <div className="flex items-center gap-0.5 rounded-md border border-border bg-background p-0.5">
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`上移 ${candidate.name}`}
                              disabled={busy || idx <= 0}
                              onClick={() => void movePriority(selectedNode.point, candidate.id, -1)}
                            >
                              <ArrowUp className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`下移 ${candidate.name}`}
                              disabled={busy || idx >= selectedNode.candidates.length - 1}
                              onClick={() => void movePriority(selectedNode.point, candidate.id, 1)}
                            >
                              <ArrowDown className="size-3.5" />
                            </Button>
                          </div>
                        ) : null}

                        {selectedNode.mode !== 'multi' ? (
                          isPrimary ? (
                            <span className="chain-active-chip">
                              <Check className="size-3" />
                              {selectedNode.mode === 'priority' ? '当前主力' : '当前默认'}
                            </span>
                          ) : (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy || unavailable}
                              onClick={() => void selectNodePlugin(selectedNode, candidate.id)}
                            >
                              {selectedNode.mode === 'priority' ? '设为主力' : '设为默认'}
                            </Button>
                          )
                        ) : null}

                        {candidate.fixed ? (
                          <span className="text-[11px] text-muted-foreground">核心常驻</span>
                        ) : (
                          <Switch
                            checked={candidate.enabled}
                            disabled={busy || unavailable}
                            aria-label={`启用 ${candidate.name}`}
                            onCheckedChange={(enabled) =>
                              void mutate(`/${candidate.id}/state`, 'PUT', { enabled })
                            }
                          />
                        )}

                        <Button
                          type="button"
                          size="xs"
                          variant={expanded ? 'ghost' : 'outline'}
                          className={expanded ? 'text-muted-foreground' : undefined}
                          aria-expanded={expanded}
                          onClick={() => toggleCardExpanded(candidate.id, expanded)}
                        >
                          <span>{editable ? (expanded ? '收起配置' : '配置参数') : expanded ? '收起详情' : '测试与详情'}</span>
                          {expanded ? (
                            <ChevronUp className="size-3.5" />
                          ) : (
                            <ChevronDown className="size-3.5" />
                          )}
                        </Button>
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
                              `已保存 ${candidate.name} 配置`,
                            );
                          }}
                        />
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}

          {/* Standalone Transport Plugins (not already listed as a combined material+transport plugin above) */}
          {selectedNode.point === 'platform.material@1' && standaloneTransportPlugins.length > 0 ? (
            <div className="space-y-2.5 pt-2">
              <div className="text-xs font-medium text-muted-foreground">
                独立自动提交通道（与导出规格配合使用，可独立开关与配置）
              </div>
              <div className="chain-plugin-grid" data-count="multi">
                {standaloneTransportPlugins.map((transport) => {
                  const statusInfo = formatPluginStatus(transport);
                  const expanded = isCardExpanded(
                    transport,
                    transport.enabled,
                    standaloneTransportPlugins.length,
                  );
                  return (
                    <article key={transport.id} className="chain-plugin-card">
                      <div className="chain-plugin-card-head">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="chain-rank-pill">提交通道</span>
                            <h3 className="text-[13.5px] font-semibold text-foreground">
                              {transport.name}
                            </h3>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              v{transport.version}
                            </span>
                            <span className="chain-status-pill" data-led={statusInfo.tone}>
                              {statusInfo.label}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {transport.manifest.description || transport.id}
                          </p>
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
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-muted-foreground"
                            aria-expanded={expanded}
                            onClick={() => toggleCardExpanded(transport.id, expanded)}
                          >
                            <span>{expanded ? '收起配置' : '配置参数'}</span>
                            {expanded ? (
                              <ChevronUp className="size-3.5" />
                            ) : (
                              <ChevronDown className="size-3.5" />
                            )}
                          </Button>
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
                                `已保存 ${transport.name} 配置`,
                              );
                            }}
                          />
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
  );
}
