'use client';

import * as React from 'react';
import {
  ArrowLeftRight,
  BrainCircuit,
  Camera,
  Check,
  Crosshair,
  MapPin,
  Maximize2,
  ScanText,
  Send,
  Settings2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusIndicator } from '@/components/ui/status-indicator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  resolveSignalChain,
  type SignalChainLed,
  type SignalChainNodeState,
} from '@/lib/plugins/signal-chain';
import type { DesktopExtensionPoint, PluginListItem } from '@/lib/plugins/contracts';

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

export interface PluginSignalChainProps {
  plugins: readonly PluginListItem[];
  defaults?: Partial<Record<DesktopExtensionPoint, string>>;
  selectedCategory: string;
  busy: boolean;
  onSelectCategory: (category: string) => void;
  onConfigurePlugin: (plugin: PluginListItem, category: string) => void;
  onBrowseCatalog: (category: string) => void;
  onReplaceNode: (node: SignalChainNodeState, targetPluginId: string | null) => void;
  onOpenPedalboard?: () => void;
}

export function PluginSignalChain({
  plugins,
  defaults,
  selectedCategory,
  busy,
  onSelectCategory,
  onConfigurePlugin,
  onBrowseCatalog,
  onReplaceNode,
  onOpenPedalboard,
}: PluginSignalChainProps) {
  const nodes = React.useMemo(
    () => resolveSignalChain(plugins, defaults),
    [plugins, defaults],
  );

  return (
    <section className="mygo-signal-chain" aria-label="处理链路">
      <div className="mygo-signal-rack">
        <span className="mygo-signal-terminal" aria-hidden="true">IN</span>
        <ol className="mygo-signal-nodes">
          {nodes.map((node, index) => {
            const Icon = NODE_ICONS[node.point];
            const isSelected = selectedCategory === node.category;
            const nextNode = nodes[index + 1];
            const linkActive =
              node.led !== 'bypass' &&
              nextNode &&
              nextNode.led !== 'bypass';
            const primaryName = node.primary
              ? node.primary.name
              : node.optional
                ? '已直通'
                : '未配置';
            const configTarget = node.configurableTarget;
            const statusText = node.primaryNeedsAttention && node.primary?.status === 'pending'
              ? '待配置 Key'
              : LED_LABELS[node.led];

            return (
              <React.Fragment key={node.point}>
                <li
                  className="mygo-pedal"
                  data-selected={isSelected ? 'true' : undefined}
                  data-led={node.led}
                  data-node-point={node.point}
                >
                  <div className="mygo-pedal-top">
                    <button
                      type="button"
                      className="mygo-pedal-select"
                      aria-pressed={isSelected}
                      onClick={() => onSelectCategory(isSelected ? '全部' : node.category)}
                    >
                      <span className="mygo-pedal-index">{node.index}</span>
                      <Icon className="size-3.5 shrink-0" />
                      <span className="truncate font-medium">{node.title}</span>
                    </button>
                    <StatusIndicator
                      className="mygo-pedal-led"
                      data-led={node.led}
                      title={statusText}
                      label={`${node.title}：${statusText}`}
                    />
                  </div>

                  <button
                    type="button"
                    className="mygo-pedal-body"
                    onClick={() => {
                      if (configTarget && node.led === 'pending') {
                        onConfigurePlugin(configTarget, node.category);
                      } else {
                        onSelectCategory(isSelected ? '全部' : node.category);
                      }
                    }}
                  >
                    <span className="mygo-pedal-plugin" title={primaryName}>
                      {primaryName}
                    </span>
                    <span className="mygo-pedal-meta">
                      <span className="mygo-pedal-badge" data-led={node.led}>
                        {statusText}
                      </span>
                      {node.backupCount > 0 ? (
                        <span className="mygo-pedal-backup" title={`另有 ${node.backupCount} 个可用备选`}>
                          +{node.backupCount}
                        </span>
                      ) : null}
                      {node.point === 'platform.material@1' && node.transportSummary?.installed ? (
                        <span className="mygo-pedal-backup">
                          {node.transportSummary.enabled ? '自动提交' : '提交已停'}
                        </span>
                      ) : null}
                    </span>
                  </button>

                  <div className="mygo-pedal-actions">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            className="h-6 flex-1 justify-between px-2 text-[11.5px]"
                            disabled={busy}
                          >
                            <span className="truncate">替换</span>
                            <ArrowLeftRight className="size-3 shrink-0 opacity-70" />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="start" className="min-w-[200px]">
                        {node.candidates.map((candidate) => {
                          const isCurrent = node.primary?.id === candidate.id;
                          const unavailable =
                            candidate.status === 'unsupported_os' || Boolean(candidate.revoked);
                          return (
                            <DropdownMenuItem
                              key={candidate.id}
                              disabled={busy || unavailable}
                              onClick={() => onReplaceNode(node, candidate.id)}
                            >
                              <Check className={`size-3.5 ${isCurrent ? 'opacity-100' : 'opacity-0'}`} />
                              <span className="flex-1 truncate">{candidate.name}</span>
                              {candidate.status === 'pending' ? (
                                <span className="text-[11px] text-amber-600">待配 Key</span>
                              ) : !candidate.enabled ? (
                                <span className="text-[11px] text-muted-foreground">未启用</span>
                              ) : null}
                            </DropdownMenuItem>
                          );
                        })}
                        {node.optional ? (
                          <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              disabled={busy || node.led === 'bypass'}
                              onClick={() => onReplaceNode(node, null)}
                            >
                              <Check className={`size-3.5 ${node.led === 'bypass' ? 'opacity-100' : 'opacity-0'}`} />
                              <span>直通（停用此节点）</span>
                            </DropdownMenuItem>
                          </>
                        ) : null}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => onBrowseCatalog(node.category)}>
                          浏览在线目录…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>

                    {configTarget ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant={node.led === 'pending' ? 'default' : 'ghost'}
                        className="h-6 w-6 shrink-0"
                        title={`配置 ${configTarget.name}`}
                        aria-label={`配置 ${configTarget.name}`}
                        onClick={() => onConfigurePlugin(configTarget, node.category)}
                      >
                        <Settings2 className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                </li>
                {index < nodes.length - 1 ? (
                  <li className="mygo-signal-cable" data-active={linkActive ? 'true' : undefined} aria-hidden="true">
                    <svg viewBox="0 0 24 16" className="h-4 w-5 shrink-0">
                      <line
                        x1="0"
                        y1="8"
                        x2="19"
                        y2="8"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeDasharray={linkActive ? undefined : '3 2.5'}
                      />
                      <polyline
                        points="15,4 20,8 15,12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </li>
                ) : null}
              </React.Fragment>
            );
          })}
        </ol>
        <span className="mygo-signal-terminal" aria-hidden="true">OUT</span>
        {onOpenPedalboard ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-7 shrink-0 gap-1 px-2 text-xs"
            title="打开全屏吉他效果器链路工作台"
            onClick={onOpenPedalboard}
          >
            <Maximize2 className="size-3" aria-hidden="true" />
            <span>全屏链路</span>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
