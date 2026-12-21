'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { AI_ENDPOINT_PRESETS, detectAiPreset, PluginKeyGuide } from './plugin-key-guide';
import { PluginTransportLogin } from './plugin-transport-login';
import type { PluginConfig, PluginHealth, PluginListItem } from '@/lib/plugins/contracts';

export async function requestPluginApi<T>(path = '', method = 'GET', body?: unknown): Promise<T> {
  const bridge = window.evidenceDesktop?.pluginMarketRequest;
  if (bridge) {
    return (await bridge(path, method, body)) as T;
  }
  if (method === 'GET' && path === '') {
    const response = await fetch('/api/local/plugins');
    if (!response.ok) throw new Error('无法读取本地插件列表。');
    return (await response.json()) as T;
  }
  throw new Error('修改插件配置或测试可用性需要在证据台桌面窗口中执行。');
}

export function PluginSettingsForm({
  entry,
  save,
  disabled,
}: {
  entry: PluginListItem;
  save: (change: unknown) => Promise<void>;
  disabled: boolean;
}) {
  const [config, setConfig] = React.useState<PluginConfig>(entry.config);
  const [secrets, setSecrets] = React.useState<Record<string, string>>({});
  const [health, setHealth] = React.useState<PluginHealth>();
  const [testing, setTesting] = React.useState(false);
  const fields = Object.entries(entry.manifest.configSchema.properties);
  const enteredSecrets = Object.fromEntries(
    Object.entries(secrets).filter(([, value]) => value.trim()),
  );
  const hasConfig = fields.length > 0 || entry.permissions.secretSlots.length > 0;
  const isAiPlugin = entry.id === 'builtin.judgment.gemini';
  const isAmapPlugin = entry.id === 'builtin.geo.amap';
  const activeAiPreset = isAiPlugin ? detectAiPreset(config.protocol, config.baseUrl) : undefined;
  const update = (key: string, value: PluginConfig[string]) =>
    setConfig((previous) => ({ ...previous, [key]: value }));

  async function runHealthTest() {
    setTesting(true);
    try {
      const result = await requestPluginApi<{ health: PluginHealth }>(`/${entry.id}/test`, 'POST', {
        config,
        secrets: enteredSecrets,
      });
      setHealth(result.health);
    } catch (error) {
      setHealth({
        ok: false,
        message: error instanceof Error ? error.message : '可用性检查失败。',
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ config, secrets: enteredSecrets, configRevision: entry.configRevision });
      }}
    >
      <PluginTransportLogin entry={entry} />
      {isAiPlugin && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="shrink-0">服务商预设</span>
            <Select
              value={activeAiPreset?.id ?? 'gemini'}
              items={AI_ENDPOINT_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
              onValueChange={(presetId) => {
                const picked = AI_ENDPOINT_PRESETS.find((item) => item.id === presetId);
                if (!picked) return;
                setConfig((previous) => ({
                  ...previous,
                  protocol: picked.protocol,
                  baseUrl: picked.baseUrl,
                  model: picked.defaultModel,
                }));
              }}
            >
              <SelectTrigger className="h-8 min-w-52" aria-label="AI 服务商预设">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AI_ENDPOINT_PRESETS.map((preset) => (
                  <SelectItem key={preset.id} value={preset.id}>
                    {preset.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
      {hasConfig && (
        <div className="grid gap-3 sm:grid-cols-2">
          {entry.permissions.secretSlots.map((slot) => (
            <label key={slot.key} className="grid gap-1 text-sm">
              <span>{slot.label}</span>
              <Input
                type="password"
                autoComplete="new-password"
                value={secrets[slot.key] ?? ''}
                maxLength={512}
                placeholder={
                  entry.configuredSecrets.includes(slot.key)
                    ? '已配置'
                    : activeAiPreset?.id === 'ollama'
                      ? '本地免 Key（可留空）'
                      : '未配置'
                }
                onChange={(event) =>
                  setSecrets((previous) => ({ ...previous, [slot.key]: event.target.value }))
                }
              />
            </label>
          ))}
          {fields.map(([key, field]) =>
            field.type === 'boolean' ? (
              <label key={key} className="flex items-center gap-2 self-center text-sm">
                <input
                  type="checkbox"
                  checked={config[key] === true}
                  onChange={(event) => update(key, event.target.checked)}
                />
                {field.title}
              </label>
            ) : (
              <label key={key} className="grid gap-1 text-sm">
                <span>{field.title}</span>
                {field.enum ? (
                  <select
                    className="h-8 rounded-md border bg-background px-2"
                    value={String(config[key] ?? '')}
                    onChange={(event) => {
                      const next = field.enum?.find((value) => String(value) === event.target.value);
                      if (next !== undefined) update(key, next);
                    }}
                  >
                    <option value="" disabled>
                      请选择
                    </option>
                    {field.enum.map((value) => (
                      <option key={String(value)} value={String(value)}>
                        {String(value)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    type={field.type === 'string' ? 'text' : 'number'}
                    value={String(config[key] ?? '')}
                    min={field.minimum}
                    max={field.maximum}
                    step={field.type === 'integer' ? 1 : 'any'}
                    maxLength={field.maxLength}
                    pattern={field.pattern}
                    minLength={field.minLength}
                    placeholder={
                      isAiPlugin && key === 'baseUrl'
                        ? config.protocol === 'openai-compatible'
                          ? 'https://api.openai.com/v1'
                          : '留空即默认 Google 官方接口'
                        : undefined
                    }
                    onChange={(event) =>
                      update(
                        key,
                        field.type === 'string'
                          ? event.target.value
                          : event.target.value === ''
                            ? ''
                            : Number(event.target.value),
                      )
                    }
                  />
                )}
              </label>
            ),
          )}
        </div>
      )}
      {(isAmapPlugin || isAiPlugin) && (
        <PluginKeyGuide
          kind={isAmapPlugin ? 'amap' : 'ai'}
          preset={activeAiPreset}
          defaultOpen={false}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {hasConfig && (
          <Button size="sm" type="submit" disabled={disabled || testing}>
            保存
          </Button>
        )}
        <Button
          size="sm"
          type="button"
          variant="outline"
          aria-disabled={disabled || testing}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!disabled && !testing) void runHealthTest();
          }}
        >
          {testing ? '正在测试…' : '测试可用性'}
        </Button>
        {health && (
          <output
            aria-live="polite"
            className={health.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}
          >
            {health.message}
          </output>
        )}
      </div>
    </form>
  );
}
