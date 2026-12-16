'use client';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { PluginKeyGuide } from './plugin-key-guide';

export function AmapSettings() {
  const [configured, setConfigured] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  const desktop = typeof window === 'undefined' ? undefined : window.evidenceDesktop;
  const getSettings = desktop?.channel === 'production' ? desktop.getAmapSettings : undefined;
  const saveSettings = desktop?.channel === 'production' ? desktop.saveAmapSettings : undefined;

  useEffect(() => {
    if (!getSettings) return;
    let active = true;
    void getSettings().then(
      status => { if (active) setConfigured(status.configured); },
      () => { if (active) setMessage({ text: '无法读取高德地图设置。', error: true }); },
    );
    return () => { active = false; };
  }, [getSettings]);

  if (!getSettings || !saveSettings) return null;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = input.current;
    if (!field || !saveSettings || saving) return;
    const key = field.value.trim();
    if (!key || !/^[\x21-\x7e]{1,256}$/u.test(key)) {
      setMessage({ text: '请输入有效的高德 Web 服务 API Key。', error: true });
      return;
    }
    field.value = '';
    setSaving(true);
    setMessage(undefined);
    try {
      const status = await saveSettings(key);
      setConfigured(status.configured);
      setMessage({ text: '已保存。' });
    } catch {
      setMessage({ text: '无法保存高德地图设置，请重新粘贴后重试。', error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 border-t border-border pt-6">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">高德地图搜索</h2>
        <output className="text-sm text-muted-foreground">
          {configured === undefined ? (message?.error ? '状态未知' : '正在读取…') : configured ? '已配置' : '未配置'}
        </output>
      </div>
      <form className="flex items-center gap-2" onSubmit={submit}>
        <Input ref={input} type="password" aria-label="高德 Web 服务 API Key" placeholder="粘贴高德 Web 服务 API Key"
          autoComplete="off" spellCheck={false} disabled={saving} required />
        <Button type="submit" disabled={saving || (configured === undefined && !message?.error)}>
          {saving ? '正在保存…' : configured ? '更新' : '保存'}
        </Button>
      </form>
      {message ? <p role={message.error ? 'alert' : 'status'} className={`text-sm ${message.error ? 'text-destructive' : 'text-muted-foreground'}`}>{message.text}</p> : null}
      <PluginKeyGuide kind="amap" defaultOpen={configured === false} />
    </section>
  );
}
