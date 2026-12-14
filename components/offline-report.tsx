'use client';

import * as React from 'react';
import { Copy, FileText } from 'lucide-react';
import { ExportFolderButton } from './export-feedback';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './ui/dialog';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { Textarea } from './ui/textarea';
import {
  OFFLINE_REPORT_REGIONS,
  defaultOfflineReporterSettings,
  effectiveOfflineChannel,
  offlineRegionChannels,
  renderOfflineReport,
  type OfflineReportMaterials,
  type OfflineReportRegionId,
  type OfflineReporterSettings,
} from '../lib/export/case-summary';

async function saveOfflineReporterDefaults(
  settings: OfflineReporterSettings,
): Promise<OfflineReporterSettings | null> {
  const response = await fetch('/api/local/settings/offline-reporter', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(settings),
  });
  if (!response.ok) return null;
  return (await response.json()) as OfflineReporterSettings;
}

export function OfflineReportButton({
  caseId,
  disabled,
  beforeOpen,
}: {
  caseId: string;
  disabled?: boolean;
  beforeOpen?: () => Promise<boolean>;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" disabled={disabled} />}>
        <FileText aria-hidden="true" />
        线下举报材料
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-lg">
        <DialogTitle>线下举报材料</DialogTitle>
        {open ? (
          <OfflineReportLoader
            key={caseId}
            caseId={caseId}
            beforeOpen={beforeOpen}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OfflineReportLoader({
  caseId,
  beforeOpen,
}: {
  caseId: string;
  beforeOpen?: () => Promise<boolean>;
}) {
  const [materials, setMaterials] = React.useState<OfflineReportMaterials>();
  const [error, setError] = React.useState('');
  const flushDraft = React.useEffectEvent(async () => {
    if (beforeOpen && !(await beforeOpen()))
      throw Error('草稿尚未保存，请先重试保存。');
  });
  React.useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await flushDraft();
      const response = await fetch(
        `/api/local/history/${encodeURIComponent(caseId)}/offline-report`,
        {
          headers: { 'x-accidant-offline-report': '1' },
          signal: controller.signal,
        },
      );
      if (!response.ok) throw Error('无法读取线下举报材料，请重新打开。');
      const data = (await response.json()) as OfflineReportMaterials;
      if (!controller.signal.aborted) setMaterials(data);
    })().catch((failure: unknown) => {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '材料读取失败。');
    });
    return () => controller.abort();
  }, [caseId]);
  if (error)
    return (
      <p role="alert" className="text-destructive">
        {error}
      </p>
    );
  if (!materials)
    return <output className="text-muted-foreground">正在读取材料…</output>;
  return <OfflineReportPreview materials={materials} />;
}

function OfflineReportPreview({
  materials,
}: {
  materials: OfflineReportMaterials;
}) {
  const initialRegion: OfflineReportRegionId =
    materials.savedChannel?.region ?? defaultOfflineReporterSettings.region;
  const initialChannels = offlineRegionChannels(initialRegion);
  const initialChannel =
    materials.savedChannel?.channel &&
    initialChannels.includes(materials.savedChannel.channel)
      ? materials.savedChannel.channel
      : initialChannels[0];
  const [name, setName] = React.useState(materials.reporter.name);
  const [phone, setPhone] = React.useState(materials.reporter.phone);
  const [region, setRegion] = React.useState<OfflineReportRegionId>(initialRegion);
  const [channel, setChannel] = React.useState(initialChannel);
  const [customChannel, setCustomChannel] = React.useState(
    materials.savedChannel?.customChannel ?? '',
  );
  const [status, setStatus] = React.useState('');
  const previewId = React.useId();
  const preview = React.useRef<HTMLTextAreaElement>(null);
  const timeout = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const channels = offlineRegionChannels(region);
  const resolvedChannel = effectiveOfflineChannel(channel, customChannel);

  const persist = React.useCallback(async () => {
    try {
      await saveOfflineReporterDefaults({
        name,
        phone,
        region,
        channel,
        customChannel,
      });
    } catch {
      /* Preference save failure must not block copying text. */
    }
  }, [name, phone, region, channel, customChannel]);

  const copy = React.useCallback(async () => {
    const field = preview.current;
    if (!field) return;
    clearTimeout(timeout.current);
    void persist();
    try {
      await navigator.clipboard.writeText(field.value);
      setStatus('已复制并记住默认信息');
      timeout.current = setTimeout(() => setStatus(''), 2000);
    } catch {
      setStatus('复制失败，已选中文本，可手动复制。');
      field.focus();
      field.select();
    }
  }, [persist]);

  React.useEffect(() => {
    const field = preview.current;
    const onCommand = (event: Event) => {
      if ('command' in event && event.command === '--copy') void copy();
    };
    field?.addEventListener('command', onCommand);
    return () => {
      clearTimeout(timeout.current);
      field?.removeEventListener('command', onCommand);
    };
  }, [copy]);

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm" htmlFor={`${previewId}-name`}>
          举报人姓名
          <Input
            id={`${previewId}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
          />
        </label>
        <label className="grid gap-1.5 text-sm" htmlFor={`${previewId}-phone`}>
          举报人报警电话
          <Input
            id={`${previewId}-phone`}
            type="tel"
            placeholder="填写常用联系电话"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={100}
          />
        </label>
        <label className="grid gap-1.5 text-sm" htmlFor={`${previewId}-region`}>
          举报地区
          <NativeSelect
            id={`${previewId}-region`}
            className="w-full"
            value={region}
            onChange={(event) => {
              const nextRegion = event.target.value as OfflineReportRegionId;
              const nextChannels = offlineRegionChannels(nextRegion);
              setRegion(nextRegion);
              if (!nextChannels.includes(channel)) {
                setChannel(nextChannels[0]);
              }
            }}
          >
            {OFFLINE_REPORT_REGIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label
          className="grid gap-1.5 text-sm"
          htmlFor={`${previewId}-channel`}
        >
          举报渠道
          <NativeSelect
            id={`${previewId}-channel`}
            className="w-full"
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            {channels.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        </label>
        {channel === '其他' ? (
          <label
            className="grid gap-1.5 text-sm sm:col-span-2"
            htmlFor={`${previewId}-custom-channel`}
          >
            自定义举报渠道
            <Input
              id={`${previewId}-custom-channel`}
              placeholder="填写举报渠道名称"
              value={customChannel}
              onChange={(event) => setCustomChannel(event.target.value)}
              maxLength={100}
            />
          </label>
        ) : null}
      </div>
      <Textarea
        id={previewId}
        ref={preview}
        aria-label="举报文本"
        className="max-h-60 overflow-y-auto leading-relaxed"
        value={renderOfflineReport(materials, {
          name,
          phone,
          channel: resolvedChannel,
        })}
        readOnly
      />
      {materials.needsReexport ? (
        <p className="text-xs text-muted-foreground">
          此材料来自上次导出。要使用当前草稿，请先重新导出。
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {materials.exportFolder ? (
          <ExportFolderButton path={materials.exportFolder} />
        ) : null}
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void persist().then(() => {
              clearTimeout(timeout.current);
              setStatus('已保存为默认');
              timeout.current = setTimeout(() => setStatus(''), 2000);
            });
          }}
        >
          设为默认
        </Button>
        <Button
          type="button"
          {...{ command: '--copy', commandfor: previewId }}
          onClick={() => {
            if (!('commandForElement' in HTMLButtonElement.prototype))
              void copy();
          }}
        >
          <Copy aria-hidden="true" />
          复制举报材料
        </Button>
        <output className="text-xs text-muted-foreground">{status}</output>
      </div>
    </>
  );
}

/** Settings card for persistent default offline reporter name, alarm phone, region and channel. */
export function OfflineReporterSettingsCard({
  active = true,
}: {
  active?: boolean;
}) {
  const [settings, setSettings] = React.useState<OfflineReporterSettings>(
    defaultOfflineReporterSettings,
  );
  const [loaded, setLoaded] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [status, setStatus] = React.useState('');
  const id = React.useId();

  React.useEffect(() => {
    if (!active || loaded) return;
    fetch('/api/local/settings/offline-reporter')
      .then((res) =>
        res.ok ? (res.json() as Promise<OfflineReporterSettings>) : null,
      )
      .then((data) => {
        if (data) setSettings(data);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [active, loaded]);

  const channels = offlineRegionChannels(settings.region);

  const handleSave = async () => {
    setSaving(true);
    setStatus('');
    try {
      const updated = await saveOfflineReporterDefaults(settings);
      if (updated) setSettings(updated);
      setStatus(updated ? '已保存' : '保存失败');
    } catch {
      setStatus('保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">线下举报默认信息</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-name`}>
          举报人姓名
          <Input
            id={`${id}-name`}
            value={settings.name}
            disabled={saving}
            maxLength={100}
            placeholder="留空则优先使用账号实名"
            onChange={(e) =>
              setSettings((s) => ({ ...s, name: e.target.value }))
            }
          />
        </label>
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-phone`}>
          举报人报警电话
          <Input
            id={`${id}-phone`}
            type="tel"
            value={settings.phone}
            disabled={saving}
            maxLength={100}
            placeholder="填写常用联系电话"
            onChange={(e) =>
              setSettings((s) => ({ ...s, phone: e.target.value }))
            }
          />
        </label>
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-region`}>
          默认地区
          <NativeSelect
            id={`${id}-region`}
            className="w-full"
            disabled={saving}
            value={settings.region}
            onChange={(e) => {
              const region = e.target.value as OfflineReportRegionId;
              const nextChannels = offlineRegionChannels(region);
              setSettings((s) => ({
                ...s,
                region,
                channel: nextChannels.includes(s.channel)
                  ? s.channel
                  : nextChannels[0],
              }));
            }}
          >
            {OFFLINE_REPORT_REGIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </label>
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-channel`}>
          默认渠道
          <NativeSelect
            id={`${id}-channel`}
            className="w-full"
            disabled={saving}
            value={settings.channel}
            onChange={(e) =>
              setSettings((s) => ({ ...s, channel: e.target.value }))
            }
          >
            {channels.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </NativeSelect>
        </label>
        {settings.channel === '其他' ? (
          <label
            className="grid gap-1.5 text-sm sm:col-span-2"
            htmlFor={`${id}-custom-channel`}
          >
            自定义举报渠道
            <Input
              id={`${id}-custom-channel`}
              value={settings.customChannel}
              disabled={saving}
              maxLength={100}
              placeholder="填写举报渠道名称"
              onChange={(e) =>
                setSettings((s) => ({ ...s, customChannel: e.target.value }))
              }
            />
          </label>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-3">
        {status ? (
          <output className="text-xs text-muted-foreground">{status}</output>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving ? '保存中…' : '保存'}
        </Button>
      </div>
    </div>
  );
}
