'use client';

import * as React from 'react';
import { CheckCircle2, Copy, FileText } from 'lucide-react';
import { usageIdentity } from '../lib/telemetry/client';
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
  label = '线下举报材料',
  variant = 'outline',
  size = 'default',
  className,
  canRecordReported = false,
  onReported,
}: {
  caseId: string;
  disabled?: boolean;
  beforeOpen?: () => Promise<boolean>;
  label?: string;
  variant?: React.ComponentProps<typeof Button>['variant'];
  size?: React.ComponentProps<typeof Button>['size'];
  className?: string;
  canRecordReported?: boolean;
  onReported?: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant={variant} size={size} className={className} disabled={disabled} />
        }
      >
        <FileText aria-hidden="true" />
        {label}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto overscroll-contain sm:max-w-lg">
        <DialogTitle>线下举报材料</DialogTitle>
        {open ? (
          <OfflineReportLoader
            key={caseId}
            caseId={caseId}
            beforeOpen={beforeOpen}
            canRecordReported={canRecordReported}
            onReported={() => {
              setOpen(false);
              onReported?.();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OfflineReportLoader({
  caseId,
  beforeOpen,
  canRecordReported,
  onReported,
}: {
  caseId: string;
  beforeOpen?: () => Promise<boolean>;
  canRecordReported?: boolean;
  onReported?: () => void;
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
  return (
    <OfflineReportPreview
      caseId={caseId}
      materials={materials}
      beforeOpen={beforeOpen}
      canRecordReported={canRecordReported}
      onReported={onReported}
    />
  );
}

function OfflineReportPreview({
  caseId,
  materials,
  beforeOpen,
  canRecordReported,
  onReported,
}: {
  caseId: string;
  materials: OfflineReportMaterials;
  beforeOpen?: () => Promise<boolean>;
  canRecordReported?: boolean;
  onReported?: () => void;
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
  const [confirmingReport, setConfirmingReport] = React.useState(false);
  const [reportNote, setReportNote] = React.useState('');
  const [reportBusy, setReportBusy] = React.useState(false);
  const [reportError, setReportError] = React.useState('');
  const reportLocked = React.useRef(false);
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

  const recordReported = React.useCallback(async () => {
    if (reportLocked.current) return;
    reportLocked.current = true;
    setReportBusy(true);
    setReportError('');
    try {
      if (beforeOpen && !(await beforeOpen())) {
        setReportError('草稿尚未保存，请先重试保存。');
        return;
      }
      const stateResponse = await fetch(
        `/api/local/history/${encodeURIComponent(caseId)}/state`,
      );
      if (!stateResponse.ok) throw Error('无法读取案件状态');
      const { revision } = (await stateResponse.json()) as { revision: number };
      const response = await fetch(
        `/api/local/history/${encodeURIComponent(caseId)}/command`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            usage: usageIdentity(caseId),
            command: 'offline_reported',
            revision,
            requestId: crypto.randomUUID(),
            note: reportNote,
          }),
        },
      );
      const result = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) throw Error(result.error?.message ?? '记录失败');
      void persist();
      onReported?.();
    } catch (failure) {
      setReportError(failure instanceof Error ? failure.message : '记录失败');
    } finally {
      reportLocked.current = false;
      setReportBusy(false);
    }
  }, [beforeOpen, caseId, onReported, persist, reportNote]);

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
          disabled={reportBusy}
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
          disabled={reportBusy}
          {...{ command: '--copy', commandfor: previewId }}
          onClick={() => {
            if (!('commandForElement' in HTMLButtonElement.prototype))
              void copy();
          }}
        >
          <Copy aria-hidden="true" />
          复制举报材料
        </Button>
        {canRecordReported && !confirmingReport ? (
          <Button
            type="button"
            variant="outline"
            disabled={reportBusy}
            onClick={() => {
              setReportError('');
              setConfirmingReport(true);
            }}
          >
            <CheckCircle2 aria-hidden="true" />
            记录已线下反馈
          </Button>
        ) : null}
        <output className="text-xs text-muted-foreground">{status}</output>
      </div>
      {canRecordReported && confirmingReport ? (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <p className="text-xs text-muted-foreground">
            记录联系交警的方式或沟通情况（选填），确认后将本案标记为「已线下反馈」。
          </p>
          <Textarea
            aria-label="线下反馈备注"
            placeholder={
              resolvedChannel
                ? `例如：已通过${resolvedChannel}提交（选填）`
                : '联系方式 / 沟通情况（选填）'
            }
            value={reportNote}
            onChange={(event) => setReportNote(event.target.value)}
            maxLength={1000}
            disabled={reportBusy}
            rows={2}
          />
          {reportError ? (
            <p role="alert" className="text-xs text-destructive">
              {reportError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={reportBusy}
              onClick={() => {
                setConfirmingReport(false);
                setReportError('');
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={reportBusy}
              onClick={() => void recordReported()}
            >
              {reportBusy ? '记录中…' : reportError ? '重试记录' : '确认已线下反馈'}
            </Button>
          </div>
        </div>
      ) : null}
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
