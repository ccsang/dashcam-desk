'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Copy, ExternalLink, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Switch } from './ui/switch';
import { PluginSignalChain } from './plugin-signal-chain';
import { AI_ENDPOINT_PRESETS, detectAiPreset, PluginKeyGuide } from './plugin-key-guide';
import { formatVideoLimitMb } from '@/lib/export/upload-budget';
import type { SignalChainNodeState } from '@/lib/plugins/signal-chain';
import type { DesktopExtensionPoint, PluginConfig, PluginHealth, PluginListItem, PluginPackagePreview } from '@/lib/plugins/contracts';
import type { CatalogPackageItem, CatalogQueryResult } from '@/lib/plugins/catalog';
import { resolveLicenseApplyUrl } from '@/lib/plugins/license-url';
import type { PluginSourceRecord } from '@/lib/plugins/store';

const categories = [
  ['设备', ['source.device@1']], ['锚点', ['event.anchor@1']], ['平台', ['platform.material@1', 'platform.transport@1']],
  ['地理', ['geo.provider@1']], ['车牌', ['plate.recognizer@1']], ['研判', ['analysis.judgment@1']],
] as const;
const statusLabels = {active: '已启用', disabled: '已停用', pending: '待配置', error: '错误', draining: '正在排空', unsupported_os: '系统不兼容'};
const statusColors = {active: 'bg-emerald-500', disabled: 'bg-muted-foreground/40', pending: 'bg-amber-500', error: 'bg-destructive', draining: 'bg-sky-500', unsupported_os: 'bg-muted-foreground/40'};
export interface PluginMarketState {
  plugins: PluginListItem[];
  remoteMarket: boolean;
  transportAvailable: boolean;
  defaults?: Partial<Record<DesktopExtensionPoint, string>>;
  catalogSummary?: CatalogQueryResult;
}

type PreviewConfirm =
  | { kind: 'local'; entry: PluginPackagePreview; path: string }
  | { kind: 'remote'; entry: PluginPackagePreview; sourceId: string; version: string };

type LicensePrompt = {
  pluginId: string;
  pluginName: string;
  sourceId: string;
  sourceName?: string;
  applyUrl?: string;
};

async function openExternalHttpsUrl(url: string): Promise<void> {
  if (window.evidenceDesktop?.openExternalUrl) {
    await window.evidenceDesktop.openExternalUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function externalHostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function pluginRequest<T>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const bridge = window.evidenceDesktop?.pluginMarketRequest;
  if (!bridge) throw new Error('插件市场需要证据台桌面窗口。');
  return await bridge(path, method, body) as T;
}

function Permissions({entry}: {entry: PluginPackagePreview}) {
  const {permissions, sourceKind, contentHash, manifest} = entry;
  const spec = manifest.materialSpec;
  const sourceLabel = sourceKind === 'builtin'
    ? '随应用发布'
    : sourceKind === 'registry'
      ? `在线目录 · 已验签（${manifest.publisher?.id ?? '未知发布者'}）`
      : '本地导入（未签名本地包）';
  return <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
    <dt>来源</dt><dd>{sourceLabel}</dd>
    <dt>SHA-256</dt><dd title={contentHash} className="font-mono">{contentHash.slice(0, 12)}</dd>
    {spec && <><dt>平台规则</dt><dd>{spec.maxBytes ? `视频上限 ${formatVideoLimitMb(spec.maxBytes)}` : '无视频体积限制'} · {spec.coordinates} · 最高 {spec.maxFps} fps</dd></>}
    {permissions.allowedOrigins.length > 0 && <><dt>联网</dt><dd className="break-all">{permissions.allowedOrigins.join('、')}</dd></>}
    {permissions.imageAccess && <><dt>图像</dt><dd>所选裁切图 · 上限 {Math.ceil(permissions.imageAccess.maxBytesPerFrame / 1024)} KB</dd></>}
    {permissions.secretSlots.length > 0 && <><dt>宿主管理的密钥</dt><dd>{permissions.secretSlots.map(slot => slot.label).join('、')}</dd></>}
    {permissions.secretBindings?.length ? <><dt>密钥绑定</dt><dd className="break-all">{permissions.secretBindings.map(b => `${b.slot} → ${b.origin} (${b.in}:${b.name})`).join('、')}</dd></> : null}
    {entry.manifest.requires && <><dt>依赖</dt><dd className="break-all">{Object.entries(entry.manifest.requires).map(([id, version]) => `${id} ${version}`).join('、')}</dd></>}
  </dl>;
}

function PluginSettings({entry, save, disabled}: {
  entry: PluginListItem; save: (change: unknown) => Promise<void>; disabled: boolean;
}) {
  const [config, setConfig] = React.useState<PluginConfig>(entry.config);
  const [secrets, setSecrets] = React.useState<Record<string, string>>({});
  const [health, setHealth] = React.useState<PluginHealth>();
  const [testing, setTesting] = React.useState(false);
  const fields = Object.entries(entry.manifest.configSchema.properties);
  const enteredSecrets = Object.fromEntries(Object.entries(secrets).filter(([, value]) => value.trim()));
  const hasConfig = fields.length > 0 || entry.permissions.secretSlots.length > 0;
  const isAiPlugin = entry.id === 'builtin.judgment.gemini';
  const isAmapPlugin = entry.id === 'builtin.geo.amap';
  const activeAiPreset = isAiPlugin ? detectAiPreset(config.protocol, config.baseUrl) : undefined;
  const update = (key: string, value: PluginConfig[string]) => setConfig(previous => ({...previous, [key]: value}));
  async function test() {
    setTesting(true);
    try {setHealth((await pluginRequest<{health: PluginHealth}>(`/${entry.id}/test`, 'POST', {config, secrets: enteredSecrets})).health);}
    catch (error) {setHealth({ok: false, message: error instanceof Error ? error.message : '可用性检查失败。'});}
    finally {setTesting(false);}
  }
  return <form className="space-y-3" onSubmit={event => {
    event.preventDefault();
    void save({config, secrets: enteredSecrets, configRevision: entry.configRevision});
  }}>
    {isAiPlugin && <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0">服务商预设</span>
        <Select
          value={activeAiPreset?.id ?? 'gemini'}
          items={AI_ENDPOINT_PRESETS.map(preset => ({value: preset.id, label: preset.label}))}
          onValueChange={presetId => {
            const picked = AI_ENDPOINT_PRESETS.find(item => item.id === presetId);
            if (!picked) return;
            setConfig(previous => ({
              ...previous,
              protocol: picked.protocol,
              baseUrl: picked.baseUrl,
              model: picked.defaultModel,
            }));
          }}
        >
          <SelectTrigger className="h-8 min-w-52" aria-label="AI 服务商预设"><SelectValue /></SelectTrigger>
          <SelectContent>
            {AI_ENDPOINT_PRESETS.map(preset => (
              <SelectItem key={preset.id} value={preset.id}>{preset.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
    </div>}
    {hasConfig && <div className="grid gap-3 sm:grid-cols-2">
      {entry.permissions.secretSlots.map(slot => <label key={slot.key} className="grid gap-1 text-sm">
        <span>{slot.label}</span>
        <Input type="password" autoComplete="new-password" value={secrets[slot.key] ?? ''} maxLength={512}
          placeholder={entry.configuredSecrets.includes(slot.key) ? '已配置' : (activeAiPreset?.id === 'ollama' ? '本地免 Key（可留空）' : '未配置')}
          onChange={event => setSecrets(previous => ({...previous, [slot.key]: event.target.value}))} />
      </label>)}
      {fields.map(([key, field]) => field.type === 'boolean' ? <label key={key} className="flex items-center gap-2 self-center text-sm">
        <input type="checkbox" checked={config[key] === true} onChange={event => update(key, event.target.checked)} />{field.title}
      </label> : <label key={key} className="grid gap-1 text-sm">
        <span>{field.title}</span>
        {field.enum ? <select className="h-8 rounded-md border bg-background px-2" value={String(config[key] ?? '')} onChange={event => {
            const next = field.enum!.find(value => String(value) === event.target.value);
            if (next !== undefined) update(key, next);
          }}><option value="" disabled>请选择</option>{field.enum.map(value => <option key={String(value)} value={String(value)}>{String(value)}</option>)}</select> :
          <Input type={field.type === 'string' ? 'text' : 'number'} value={String(config[key] ?? '')} min={field.minimum} max={field.maximum}
            step={field.type === 'integer' ? 1 : 'any'} maxLength={field.maxLength} pattern={field.pattern} minLength={field.minLength}
            placeholder={isAiPlugin && key === 'baseUrl' ? (config.protocol === 'openai-compatible' ? 'https://api.openai.com/v1' : '留空即默认 Google 官方接口') : undefined}
            onChange={event => update(key, field.type === 'string' ? event.target.value : event.target.value === '' ? '' : Number(event.target.value))} />}
      </label>)}
    </div>}
    {(isAmapPlugin || isAiPlugin) && (
      <PluginKeyGuide
        kind={isAmapPlugin ? 'amap' : 'ai'}
        preset={activeAiPreset}
        defaultOpen={entry.status === 'pending'}
      />
    )}
    <div className="flex flex-wrap items-center gap-2">
      {hasConfig && <Button size="sm" type="submit" disabled={disabled || testing}>保存</Button>}
      <Button size="sm" type="button" variant="outline" aria-disabled={disabled || testing}
        onMouseDown={event => event.preventDefault()} onClick={() => {if (!disabled && !testing) void test();}}>
        {testing ? '正在测试…' : '测试可用性'}
      </Button>
      {health && <output aria-live="polite" className={health.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>{health.message}</output>}
    </div>
  </form>;
}

export function PluginMarket({onChange}: {onChange?: (state: PluginMarketState) => void}) {
  const [data, setData] = React.useState<PluginMarketState>();
  const [category, setCategory] = React.useState('全部');
  const [source, setSource] = React.useState<'all' | 'builtin' | 'local' | 'catalog'>('all');
  const [query, setQuery] = React.useState('');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [closingId, setClosingId] = React.useState<string | null>(null);
  const closingTimerRef = React.useRef<number | null>(null);
  const [preview, setPreview] = React.useState<PreviewConfirm>();
  const [choosing, setChoosing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [updates, setUpdates] = React.useState('');
  const [catalog, setCatalog] = React.useState<CatalogQueryResult>();
  const [showSources, setShowSources] = React.useState(false);
  const [newSourceName, setNewSourceName] = React.useState('');
  const [newSourceUrl, setNewSourceUrl] = React.useState('');
  const [newSourceId, setNewSourceId] = React.useState('');
  const [licensePrompt, setLicensePrompt] = React.useState<LicensePrompt>();
  const [licenseCode, setLicenseCode] = React.useState('');
  const [licenseMessage, setLicenseMessage] = React.useState('');
  React.useEffect(() => {
    return () => {
      if (closingTimerRef.current !== null) {
        window.clearTimeout(closingTimerRef.current);
      }
    };
  }, []);
  function toggleExpanded(nextId: string | null) {
    if (closingTimerRef.current !== null) {
      window.clearTimeout(closingTimerRef.current);
      closingTimerRef.current = null;
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reducedMotion && expanded && expanded !== nextId) {
      const previous = expanded;
      setClosingId(previous);
      closingTimerRef.current = window.setTimeout(() => {
        closingTimerRef.current = null;
        setClosingId((current) => (current === previous ? null : current));
      }, 220);
    } else {
      setClosingId(null);
    }
    setExpanded(nextId);
  }
  const publish = React.useCallback((value: PluginMarketState) => {
    setData(value);
    if (value.catalogSummary) setCatalog(value.catalogSummary);
    onChange?.(value);
  }, [onChange]);
  React.useEffect(() => {void pluginRequest<PluginMarketState>().then(publish).catch(e => setError(e.message));}, [publish]);
  const draining = data?.plugins.some(plugin => plugin.status === 'draining');
  React.useEffect(() => {
    if (!draining) return;
    const timer = window.setInterval(() => void pluginRequest<PluginMarketState>().then(publish).catch(() => {}), 800);
    return () => window.clearInterval(timer);
  }, [draining, publish]);
  async function mutate(path: string, method: string, body: unknown): Promise<PluginMarketState | null> {
    setBusy(true);
    setError('');
    try {
      const next = await pluginRequest<PluginMarketState>(path, method, body);
      publish(next);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : '插件操作失败。');
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function choose(kind: 'zip' | 'directory') {
    setChoosing(false);
    setBusy(true);
    setError('');
    try {
      const path = await window.evidenceDesktop?.choosePluginPackage?.(kind);
      if (!path) return;
      const {preview: entry} = await pluginRequest<{preview: PluginPackagePreview}>('/install', 'POST', {path});
      setPreview({kind: 'local', entry, path});
    } catch (e) {setError(e instanceof Error ? e.message : '无法打开本地插件包。');}
    finally {setBusy(false);}
  }
  async function previewRemotePackage(item: CatalogPackageItem) {
    setBusy(true);
    setError('');
    try {
      const {preview: entry} = await pluginRequest<{preview: PluginPackagePreview}>('/catalog/preview', 'POST', {
        sourceId: item.sourceId,
        pluginId: item.id,
        version: item.latestVersion,
      });
      setPreview({kind: 'remote', entry, sourceId: item.sourceId, version: item.latestVersion});
    } catch (e) {setError(e instanceof Error ? e.message : '无法校验在线插件包。');}
    finally {setBusy(false);}
  }
  async function checkUpdates() {
    setBusy(true);
    setError('');
    try {
      const refreshed = await pluginRequest<CatalogQueryResult>('/catalog/refresh', 'POST', {});
      setCatalog(refreshed);
      const current = await pluginRequest<PluginMarketState>();
      publish(current);
      const remoteUpdates = refreshed.packages.filter(pkg => pkg.hasUpdate);
      const localCandidates = current.plugins.filter(plugin => plugin.versions[0]?.version !== plugin.version);
      if (refreshed.offline) {
        setUpdates(refreshed.cachedAt ? `离线 · 使用缓存目录（${remoteUpdates.length} 个可升级）` : '离线 · 无法连接目录源');
      } else if (remoteUpdates.length) {
        setUpdates(`在线目录发现 ${remoteUpdates.length} 个可升级：${remoteUpdates.map(pkg => pkg.name).join('、')}`);
      } else if (localCandidates.length) {
        setUpdates(`本地可切换新版 · ${localCandidates.map(plugin => plugin.name).join('、')}`);
      } else if (!refreshed.remoteReady) {
        setUpdates('未启用远程正式目录源');
      } else {
        setUpdates('已是最新');
      }
    } catch (err) {setError(err instanceof Error ? err.message : '无法检查更新。');}
    finally {setBusy(false);}
  }
  async function toggleCatalogSource(item: PluginSourceRecord, enabled: boolean) {
    setBusy(true);
    setError('');
    try {
      await pluginRequest(`/sources/${item.id}`, 'PUT', {enabled});
      const refreshed = await pluginRequest<CatalogQueryResult>('/catalog');
      setCatalog(refreshed);
    } catch (e) {setError(e instanceof Error ? e.message : '无法更新目录源。');}
    finally {setBusy(false);}
  }
  async function addCatalogSource(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await pluginRequest('/sources', 'POST', {
        id: newSourceId.trim(),
        name: newSourceName.trim(),
        url: newSourceUrl.trim(),
        enabled: true,
      });
      setNewSourceId('');
      setNewSourceName('');
      setNewSourceUrl('');
      setCatalog(await pluginRequest<CatalogQueryResult>('/catalog/refresh', 'POST', {}));
    } catch (e) {setError(e instanceof Error ? e.message : '无法添加目录源。');}
    finally {setBusy(false);}
  }

  const searchTokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const all = data?.plugins ?? [];
  const filterPoints = categories.find(([label]) => label === category)?.[1];
  const visible = source === 'catalog' ? [] : all.filter(entry => {
    if (source === 'builtin' && entry.sourceKind !== 'builtin') return false;
    if (source === 'local' && entry.sourceKind === 'builtin') return false;
    if (filterPoints && !entry.manifest.provides.some(point => (filterPoints as readonly string[]).includes(point))) return false;
    if (!searchTokens.length) return true;
    const typeLabel = categories.find(([, points]) => entry.manifest.provides.some(point => (points as readonly string[]).includes(point)))?.[0] ?? '';
    const policy = entry.platformPolicy ?? entry.manifest.materialSpec;
    const limitText = policy ? (policy.maxBytes ? formatVideoLimitMb(policy.maxBytes) : '无上限 无限制') : '';
    const haystack = [
      entry.name,
      entry.id,
      entry.version,
      entry.manifest.description ?? '',
      typeLabel,
      statusLabels[entry.status],
      entry.reason ?? '',
      entry.sourceKind === 'builtin' ? '内置 官方' : entry.sourceKind === 'registry' ? '在线 目录' : '本地 外部',
      ...entry.manifest.provides,
      ...(entry.manifest.stages ?? []),
      ...(entry.manifest.capabilities ?? []),
      entry.manifest.coordinateSystem ?? '',
      policy?.channel ?? '',
      policy?.coordinates ?? '',
      limitText,
      ...entry.permissions.allowedOrigins,
    ].join(' ').toLowerCase();
    return searchTokens.every(token => haystack.includes(token));
  });
  const catalogPackages = (catalog?.packages ?? []).filter(pkg => {
    if (source !== 'catalog' && !searchTokens.length) return false;
    if (source === 'builtin' || source === 'local') return false;
    const latest = pkg.versions[0];
    if (filterPoints && !latest?.provides.some(point => (filterPoints as readonly string[]).includes(point))) return false;
    if (!searchTokens.length) return true;
    const haystack = [pkg.name, pkg.id, pkg.description ?? '', pkg.latestVersion, pkg.sourceName, ...(latest?.provides ?? [])]
      .join(' ').toLowerCase();
    return searchTokens.every(token => haystack.includes(token));
  });

  const previous = preview && all.find(entry => entry.id === preview.entry.id);
  const oldLimit = previous?.permissions.imageAccess?.maxBytesPerFrame ?? 0;
  const newLimit = preview?.entry.permissions.imageAccess?.maxBytesPerFrame ?? 0;
  const addedOrigins = preview?.entry.permissions.allowedOrigins.filter(origin => !previous?.permissions.allowedOrigins.includes(origin)) ?? [];
  const addedSecrets = preview?.entry.permissions.secretSlots.filter(slot => !previous?.permissions.secretSlots.some(old => old.key === slot.key)) ?? [];
  const oldBindings = previous?.permissions.secretBindings ?? [];
  const addedBindings = preview?.entry.permissions.secretBindings?.filter(binding =>
    !oldBindings.some(old => old.slot === binding.slot && old.origin === binding.origin && old.in === binding.in && old.name === binding.name),
  ) ?? [];
  const choosingButton = React.useRef<HTMLButtonElement>(null);
  const cancelPermission = React.useRef<HTMLButtonElement>(null);
  function move(point: DesktopExtensionPoint, id: string, offset: number) {
    const ids = all.filter(entry => entry.manifest.provides.includes(point)).map(entry => entry.id);
    const index = ids.indexOf(id);
    [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]];
    void mutate('/order', 'PUT', {point, ids});
  }
  function focusPlugin(plugin: PluginListItem, pluginCategory: string) {
    setSource('all');
    setCategory(pluginCategory);
    setQuery('');
    toggleExpanded(plugin.id);
    window.requestAnimationFrame(() => {
      document.querySelector(`[data-plugin-id="${CSS.escape(plugin.id)}"]`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    });
  }
  async function replaceSignalNode(node: SignalChainNodeState, targetPluginId: string | null) {
    if (targetPluginId === null) {
      for (const candidate of node.candidates) {
        if (candidate.enabled && !candidate.fixed) {
          if (!(await mutate(`/${candidate.id}/state`, 'PUT', {enabled: false}))) return;
        }
      }
      return;
    }
    const target = all.find(entry => entry.id === targetPluginId);
    if (!target) return;
    let latestState: PluginMarketState | null = null;
    if (!target.enabled) {
      latestState = await mutate(`/${targetPluginId}/state`, 'PUT', {enabled: true});
      if (!latestState) return;
    }
    if (node.mode === 'single') {
      latestState = (await mutate('/default', 'PUT', {point: node.point, pluginId: targetPluginId})) ?? latestState;
    } else if (node.mode === 'priority') {
      const rest = all
        .filter(entry => entry.manifest.provides.includes(node.point) && entry.id !== targetPluginId)
        .map(entry => entry.id);
      latestState = (await mutate('/order', 'PUT', {point: node.point, ids: [targetPluginId, ...rest]})) ?? latestState;
    } else if (node.mode === 'multi') {
      let disabledAny = false;
      for (const candidate of node.candidates) {
        if (candidate.id !== targetPluginId && candidate.enabled && !candidate.fixed) {
          const next = await mutate(`/${candidate.id}/state`, 'PUT', {enabled: false});
          if (!next) return;
          latestState = next;
          disabledAny = true;
        }
      }
      if (!disabledAny && target.enabled) {
        focusPlugin(latestState?.plugins.find(entry => entry.id === targetPluginId) ?? target, node.category);
        return;
      }
    }
    const updatedTarget = latestState?.plugins.find(entry => entry.id === targetPluginId) ?? target;
    if (updatedTarget.status === 'pending') {
      focusPlugin(updatedTarget, node.category);
    }
  }
  const activeSources = catalog?.sources ?? [];
  return <section className="mygo-plugin-market" aria-label="插件与市场">
    {data && <PluginSignalChain
      plugins={all}
      defaults={data.defaults}
      selectedCategory={category}
      busy={busy}
      onSelectCategory={nextCategory => {
        if (source === 'catalog') setSource('all');
        setCategory(nextCategory);
      }}
      onConfigurePlugin={focusPlugin}
      onBrowseCatalog={nextCategory => {
        setSource('catalog');
        setCategory(nextCategory);
        setQuery('');
      }}
      onReplaceNode={(node, targetId) => void replaceSignalNode(node, targetId)}
    />}
    <div className="mygo-plugin-toolbar">
      <div className="mygo-filter-group" aria-label="插件来源">
        {([['all', '全部'], ['builtin', '内置'], ['local', '本地'], ['catalog', '在线目录']] as const).map(([key, label]) => (
          <Button key={key} size="sm" variant="ghost" aria-pressed={source === key} onClick={() => setSource(key)}>{label}</Button>
        ))}
      </div>
      <div className="mygo-plugin-actions">
        <Select value={category} items={['全部', ...categories.map(([label]) => label)].map(value => ({value, label: value === '全部' ? '全部类型' : value}))}
          onValueChange={value => { if (value) setCategory(value); }}>
          <SelectTrigger aria-label="插件类型"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="全部">全部类型</SelectItem>
            {categories.map(([label]) => <SelectItem key={label} value={label}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
          <Input className="w-56 pl-8 pr-7" aria-label="搜索插件" placeholder="搜索名称、平台、限额或能力…" value={query} onChange={event => setQuery(event.target.value)} />
          {query ? <button type="button" aria-label="清空插件搜索" className="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => setQuery('')}><X className="size-3.5" /></button> : null}
        </div>
        <Button ref={choosingButton} type="button" size="sm" disabled={busy} aria-expanded={choosing} onClick={() => setChoosing(value => !value)}>导入本地包</Button>
      </div>
    </div>
    {choosing && <div className="flex justify-end gap-2"><Button type="button" size="sm" variant="outline" onClick={() => void choose('zip')}>选择 ZIP</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => void choose('directory')}>选择目录</Button></div>}
    <Dialog open={Boolean(licensePrompt)} onOpenChange={open => { if (!open && !busy) { setLicensePrompt(undefined); setLicenseMessage(''); } }}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>激活受控插件</DialogTitle>
        {licensePrompt ? (
          <div className="space-y-3">
            <DialogDescription>
              {licensePrompt.pluginName}（{licensePrompt.pluginId}）
              {licensePrompt.sourceName ? ` · ${licensePrompt.sourceName}` : ''}
            </DialogDescription>
            <form className="space-y-3" onSubmit={async event => {
              event.preventDefault();
              setLicenseMessage('');
              const ok = await mutate('/catalog/license/activate', 'POST', {
                sourceId: licensePrompt.sourceId,
                pluginId: licensePrompt.pluginId,
                code: licenseCode.trim(),
              });
              if (ok) {
                setLicenseCode('');
                setLicensePrompt(undefined);
              }
            }}>
              <Input aria-label="激活码" placeholder="输入激活码（如 MYGO-XXXX-XXXX-XXXX）" value={licenseCode}
                onChange={e => setLicenseCode(e.target.value)} required />
              {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
              {licenseMessage ? <output className="block text-xs text-muted-foreground">{licenseMessage}</output> : null}
              <div className="rounded-md border bg-muted/20 p-3 space-y-2 text-xs">
                <div className="font-medium text-foreground">还没有激活码？</div>
                {licensePrompt.applyUrl ? <>
                  <p className="text-muted-foreground">
                    该插件的授权流程由发布者自行提供（目标站点：<span className="font-mono text-foreground">{externalHostLabel(licensePrompt.applyUrl)}</span>）。请在浏览器完成申请并拿到激活码后回到此处激活。
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      onClick={() => {
                        setError('');
                        void openExternalHttpsUrl(licensePrompt.applyUrl!).then(
                          () => setLicenseMessage(`已在系统浏览器打开 ${externalHostLabel(licensePrompt.applyUrl!)}`),
                          e => setError(e instanceof Error ? e.message : '无法打开外部授权申请页。'),
                        );
                      }}>
                      <ExternalLink className="size-3.5" />
                      打开授权申请页
                    </Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy}
                      onClick={() => {
                        setError('');
                        void navigator.clipboard?.writeText(licensePrompt.applyUrl!).then(
                          () => setLicenseMessage('已复制申请链接，可粘贴到浏览器或手机打开。'),
                          () => setError('复制链接失败，请手动打开。'),
                        );
                      }}>
                      <Copy className="size-3.5" />
                      复制链接
                    </Button>
                  </div>
                </> : (
                  <p className="text-muted-foreground">
                    该插件未声明在线授权申请页，请联系插件发布者获取激活码后再输入激活。
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setLicensePrompt(undefined); setLicenseMessage(''); }}>取消</Button>
                <Button type="submit" size="sm" disabled={busy || !licenseCode.trim()}>{busy ? '正在激活…' : '激活'}</Button>
              </div>
            </form>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
    <Dialog open={Boolean(preview)} onOpenChange={open => { if (!open && !busy) setPreview(undefined); }}>
      <DialogContent className="mygo-permission-dialog sm:max-w-lg" initialFocus={cancelPermission} finalFocus={() => choosingButton.current ?? false} showCloseButton={false}>
        <DialogTitle>{previous ? '确认权限变更' : '确认插件权限'}</DialogTitle>
        {preview ? <>
          <DialogDescription>
            {preview.entry.name} · {previous ? `${previous.version} → ` : ''}{preview.entry.version}
            {preview.kind === 'remote' ? ' · 在线目录已验签' : ' · 本地包'}
          </DialogDescription>
          {newLimit > oldLimit || addedOrigins.length || addedSecrets.length || addedBindings.length ? <dl className="mygo-permission-changes">
            {newLimit > oldLimit ? <div><dt>每帧图像额度</dt><dd>{oldLimit ? `${Math.ceil(oldLimit / 1024)} KB → ` : ''}<strong>{Math.ceil(newLimit / 1024)} KB</strong></dd></div> : null}
            {addedOrigins.length > 0 ? <div><dt>新增联网域名</dt><dd>{addedOrigins.join('、')}</dd></div> : null}
            {addedSecrets.length > 0 ? <div><dt>新增密钥</dt><dd>{addedSecrets.map(slot => slot.label).join('、')}</dd></div> : null}
            {addedBindings.length > 0 ? <div><dt>新增密钥注入绑定</dt><dd>{addedBindings.map(b => `${b.slot}→${b.origin}`).join('、')}</dd></div> : null}
          </dl> : <p className="text-sm text-muted-foreground">{previous ? '此版本无权限增加。' : '此插件无需联网、图像或密钥权限。'}</p>}
          <details className="text-xs text-muted-foreground"><summary>完整权限与包摘要</summary><div className="mt-2"><Permissions entry={preview.entry} /></div></details>
          {preview.entry.manifest.platforms && !preview.entry.manifest.platforms.includes(window.evidenceDesktop?.platform ?? 'darwin') ? (
            <p className="text-sm text-muted-foreground">此版本不支持当前系统。</p>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button ref={cancelPermission} size="sm" variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>取消</Button>
            <Button size="sm" disabled={busy} onClick={async () => {
              const ok = preview.kind === 'local'
                ? await mutate('/install', 'POST', {path: preview.path, contentHash: preview.entry.contentHash})
                : await mutate('/catalog/install', 'POST', {
                    sourceId: preview.sourceId,
                    pluginId: preview.entry.id,
                    version: preview.version,
                    expectedContentHash: preview.entry.contentHash,
                  });
              if (ok) {
                toggleExpanded(preview.entry.id); setCategory('全部'); setSource('all'); setQuery(''); setPreview(undefined);
              }
            }}>{busy ? '正在安装…' : '确认权限并安装'}</Button>
          </div>
        </> : null}
      </DialogContent>
    </Dialog>
    {error && !preview && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!data && !error && <p className="text-sm text-muted-foreground">正在读取插件…</p>}
    {visible.length ? <ul className="mygo-plugin-list">
        {visible.map(entry => {
          const open = expanded === entry.id;
          const visiblePanel = open || closingId === entry.id;
          const sortable = entry.manifest.provides.find(point => point === 'geo.provider@1' || point === 'plate.recognizer@1');
          const selectableDefault = entry.manifest.provides.find(point =>
            (point === 'platform.material@1' && (entry.platformPolicy?.channel ?? entry.manifest.materialSpec?.channel) !== 'offline') ||
            point === 'event.anchor@1' ||
            point === 'analysis.judgment@1',
          );
          const group = sortable ? all.filter(plugin => plugin.manifest.provides.includes(sortable)) : [];
          const position = group.findIndex(plugin => plugin.id === entry.id);
          const type = categories.find(([, points]) => entry.manifest.provides.some(point => (points as readonly string[]).includes(point)))?.[0];
          const policy = entry.platformPolicy ?? entry.manifest.materialSpec;
          const policyBadge = policy ? (policy.maxBytes ? `上限 ${formatVideoLimitMb(policy.maxBytes)}` : '无体积上限') : null;
          return <li key={entry.id} data-plugin-id={entry.id}>
            <div className="mygo-plugin-row">
              <button type="button" className="mygo-plugin-disclosure" aria-expanded={open} onClick={() => toggleExpanded(open ? null : entry.id)}>
                <span className="mygo-plugin-title">
                  <span className="truncate font-medium">{entry.name}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{entry.version}</span>
                  {type ? <span className="mygo-case-state">{type}</span> : null}
                  {policyBadge ? <span className="mygo-case-state">{policyBadge}</span> : null}
                  {entry.sourceKind === 'local' ? <span className="mygo-case-state">本地</span> : null}
                  {entry.sourceKind === 'registry' ? <span className="mygo-case-state">在线已验签</span> : null}
                  {entry.manifest.access === 'licensed' ? (
                    <span className="mygo-case-state">{entry.license?.activated ? '已授权' : '待激活'}</span>
                  ) : null}
                  {entry.isDefault ? <span className="mygo-case-state">当前默认</span> : null}
                  {entry.revoked ? <span className="mygo-case-state text-destructive">已撤销</span> : null}
                </span>
                <span className="mygo-plugin-status" title={entry.reason || entry.manifest.description}><i className={`size-1.5 shrink-0 rounded-full ${statusColors[entry.status]}`} aria-hidden="true" />
                  <span className="truncate">{entry.reason || (entry.manifest.description ? `${statusLabels[entry.status]} · ${entry.manifest.description}` : statusLabels[entry.status])}</span>
                </span>
                <ChevronRight className="plugin-disclosure-chevron size-3.5 shrink-0" data-open={open ? 'true' : undefined} />
              </button>
              {entry.fixed ? <span className="shrink-0 px-1 text-xs text-muted-foreground">默认</span> : <Switch
                checked={entry.enabled} disabled={busy || entry.status === 'unsupported_os' || Boolean(entry.revoked)} aria-label={`启用${entry.name}`}
                onCheckedChange={enabled => void mutate(`/${entry.id}/state`, 'PUT', {enabled})} />}
            </div>
            {visiblePanel && <div
              className="plugin-disclosure-panel"
              data-state={open ? 'open' : 'closed'}
              aria-hidden={!open || undefined}
              inert={!open}
              onTransitionEnd={(event) => {
                if (
                  event.target === event.currentTarget &&
                  event.propertyName === 'grid-template-rows' &&
                  !open
                ) {
                  if (closingTimerRef.current !== null) {
                    window.clearTimeout(closingTimerRef.current);
                    closingTimerRef.current = null;
                  }
                  setClosingId((current) => (current === entry.id ? null : current));
                }
              }}
            >
              <div className="plugin-disclosure-inner">
                <div className="space-y-3 border-t bg-muted/20 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {sortable && group.length > 1 ? <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      调整优先级
                      <Button size="icon-sm" variant="outline" aria-label={`上移 ${entry.name}`} disabled={busy || position <= 0} onClick={() => move(sortable, entry.id, -1)}><ArrowUp /></Button>
                      <Button size="icon-sm" variant="outline" aria-label={`下移 ${entry.name}`} disabled={busy || position >= group.length - 1} onClick={() => move(sortable, entry.id, 1)}><ArrowDown /></Button>
                    </div> : null}
                    {selectableDefault && !entry.isDefault ? <Button size="sm" variant="outline" disabled={busy || entry.status === 'error' || entry.status === 'unsupported_os' || Boolean(entry.revoked)}
                      onClick={() => void mutate('/default', 'PUT', {point: selectableDefault, pluginId: entry.id})}>设为默认</Button> : null}
                    {entry.previousHash ? <Button size="sm" variant="outline" disabled={busy}
                      onClick={() => void mutate(`/${entry.id}/rollback`, 'POST', {})}>回滚上一版</Button> : null}
                  </div>
                  {entry.versions.length > 1 && <label className="flex items-center gap-2 text-sm">使用版本
                    <select className="h-8 rounded-md border bg-background px-2" disabled={busy} value={entry.contentHash}
                      onChange={event => void mutate(`/${entry.id}/state`, 'PUT', {contentHash: event.target.value})}>
                      {entry.versions.map(version => <option key={version.contentHash} value={version.contentHash}>{version.version}</option>)}
                    </select></label>}
                  <PluginSettings key={`${entry.contentHash}:${entry.configRevision}`} entry={entry} disabled={busy}
                    save={async change => {await mutate(`/${entry.id}/state`, 'PUT', change);}} />
                  {entry.manifest.access === 'licensed' && <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{entry.license?.activated ? `授权码 ${entry.license.codePrefix ?? '已激活'}` : '未激活授权'}</span>
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      onClick={() => void mutate('/catalog/license/verify', 'POST', { pluginId: entry.id, ...(entry.license?.sourceId ? { sourceId: entry.license.sourceId } : {}) })}>
                      核验授权
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      onClick={() => {
                        const sourceId = entry.license?.sourceId ?? 'official';
                        const matchedPkg = catalog?.packages.find(p => p.id === entry.id && p.sourceId === sourceId)
                          ?? catalog?.packages.find(p => p.id === entry.id);
                        const matchedSource = catalog?.sources.find(s => s.id === (matchedPkg?.sourceId ?? sourceId));
                        const applyUrl = matchedPkg?.licenseApplyUrl
                          ?? resolveLicenseApplyUrl(entry.id, entry.manifest.licenseUrl, matchedSource?.url);
                        setError('');
                        setLicenseMessage('');
                        setLicensePrompt({
                          pluginId: entry.id,
                          pluginName: entry.name,
                          sourceId: matchedPkg?.sourceId ?? sourceId,
                          sourceName: matchedPkg?.sourceName ?? matchedSource?.name,
                          applyUrl,
                        });
                      }}>
                      输入激活码
                    </Button>
                    {entry.license?.activated ? <Button type="button" size="sm" variant="ghost" disabled={busy}
                      onClick={() => void mutate('/catalog/license/clear', 'POST', { pluginId: entry.id })}>清除授权</Button> : null}
                  </div>}
                  <details className="text-xs text-muted-foreground"><summary>权限与包摘要</summary><div className="mt-2"><Permissions entry={entry} /></div></details>
                  {(entry.sourceKind === 'local' || entry.sourceKind === 'registry') && <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" disabled={busy}
                      onClick={async () => {
                        if (entry.enabled) {
                          if (!(await mutate(`/${entry.id}/state`, 'PUT', {enabled: false}))) return;
                        }
                        await mutate(`/${entry.id}/state`, 'DELETE', {});
                      }}>{entry.enabled ? '停用并卸载' : '卸载'}</Button>
                  </div>}
                </div>
              </div>
            </div>}
          </li>;
        })}
    </ul> : source !== 'catalog' && data && !catalogPackages.length ? <p className="text-sm text-muted-foreground">没有匹配的插件</p> : null}
    {catalogPackages.length > 0 && <ul className="mygo-plugin-list mt-2" aria-label="在线目录插件">
      {catalogPackages.map(pkg => {
        const latest = pkg.versions[0];
        const type = categories.find(([, points]) => latest?.provides.some(point => (points as readonly string[]).includes(point)))?.[0];
        const licensed = pkg.access === 'licensed';
        const activated = pkg.licenseStatus?.activated === true;
        const needsLicense = licensed && !activated;
        const actionLabel = needsLicense ? '激活' : (pkg.installedVersion ? (pkg.hasUpdate ? `升级到 ${pkg.latestVersion}` : '已安装最新') : '安装');
        const blocked = !needsLicense && (!latest?.compatible || Boolean(pkg.revoked) || (Boolean(pkg.installedVersion) && !pkg.hasUpdate));
        return <li key={`${pkg.sourceId}:${pkg.id}`}>
          <div className="mygo-plugin-row">
            <div className="mygo-plugin-disclosure">
              <span className="mygo-plugin-title">
                <span className="truncate font-medium">{pkg.name}</span>
                <span className="text-xs tabular-nums text-muted-foreground">{pkg.latestVersion}</span>
                {type ? <span className="mygo-case-state">{type}</span> : null}
                <span className="mygo-case-state">{pkg.sourceName}</span>
                {licensed ? <span className="mygo-case-state">{activated ? '已授权' : '需授权'}</span> : null}
                {pkg.revoked ? <span className="mygo-case-state text-destructive">已撤销</span> : null}
              </span>
              <span className="mygo-plugin-status">
                <span className="truncate">{latest?.incompatibleReason || pkg.description || pkg.id}</span>
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {licensed && activated && !pkg.installedVersion ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy}
                  onClick={() => {
                    setError('');
                    setLicenseMessage('');
                    setLicensePrompt({
                      pluginId: pkg.id,
                      pluginName: pkg.name,
                      sourceId: pkg.sourceId,
                      sourceName: pkg.sourceName,
                      applyUrl: pkg.licenseApplyUrl,
                    });
                  }}>更换码</Button>
              ) : null}
              <Button type="button" size="sm" variant={pkg.hasUpdate ? 'default' : 'outline'} disabled={busy || blocked}
                onClick={() => {
                  if (needsLicense) {
                    setError('');
                    setLicenseMessage('');
                    setLicensePrompt({
                      pluginId: pkg.id,
                      pluginName: pkg.name,
                      sourceId: pkg.sourceId,
                      sourceName: pkg.sourceName,
                      applyUrl: pkg.licenseApplyUrl,
                    });
                  } else {
                    void previewRemotePackage(pkg);
                  }
                }}>{actionLabel}</Button>
            </div>
          </div>
        </li>;
      })}
    </ul>}
    {source === 'catalog' && !catalogPackages.length && <p className="text-sm text-muted-foreground">
      {catalog?.remoteReady ? '暂无可安装的在线目录项，可点击「检查更新」拉取。' : '当前未启用远程目录源，可在下方「目录源」添加或启用只读 HTTPS 源。'}
    </p>}
    <footer className="mygo-plugin-footer flex-wrap">
      {updates ? <output className="text-xs text-muted-foreground">{updates}</output> : null}
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setShowSources(v => !v)}>目录源</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void checkUpdates()}>检查更新</Button>
      </div>
    </footer>
    {showSources && <div className="mt-2 space-y-2 rounded-md border p-3 text-xs">
      <ul className="space-y-1.5">
        {activeSources.map(item => <li key={item.id} className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{item.name}</p>
            <p className="truncate text-muted-foreground">{item.url}{item.lastError ? ` · ${item.lastError}` : ''}</p>
          </div>
          <Switch checked={item.enabled} disabled={busy} aria-label={`启用目录源 ${item.name}`}
            onCheckedChange={checked => void toggleCatalogSource(item, checked)} />
        </li>)}
      </ul>
      <form className="grid gap-2 sm:grid-cols-[120px_140px_1fr_auto]" onSubmit={event => void addCatalogSource(event)}>
        <Input placeholder="源 ID" value={newSourceId} onChange={e => setNewSourceId(e.target.value)} required />
        <Input placeholder="源名称" value={newSourceName} onChange={e => setNewSourceName(e.target.value)} required />
        <Input placeholder="https://.../catalog.json" value={newSourceUrl} onChange={e => setNewSourceUrl(e.target.value)} required />
        <Button type="submit" size="sm" disabled={busy}>添加源</Button>
      </form>
    </div>}
  </section>;
}
