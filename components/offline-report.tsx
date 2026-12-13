'use client';

import * as React from 'react';
import { Copy, FileText } from 'lucide-react';
import { ExportFolderButton } from './export-feedback';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './ui/dialog';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import {
  renderOfflineReport,
  type OfflineReportMaterials,
} from '../lib/export/case-summary';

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
  const [name, setName] = React.useState(materials.reporter.name);
  const [phone, setPhone] = React.useState(materials.reporter.phone);
  const [channel, setChannel] = React.useState('线下向交警举报');
  const [status, setStatus] = React.useState('');
  const previewId = React.useId();
  const preview = React.useRef<HTMLTextAreaElement>(null);
  const timeout = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const copy = React.useCallback(async () => {
    const field = preview.current;
    if (!field) return;
    clearTimeout(timeout.current);
    try {
      await navigator.clipboard.writeText(field.value);
      setStatus('已复制');
      timeout.current = setTimeout(() => setStatus(''), 2000);
    } catch {
      setStatus('复制失败，已选中文本，可手动复制。');
      field.focus();
      field.select();
    }
  }, []);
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
        <label className="grid gap-1.5" htmlFor={`${previewId}-name`}>
          举报人姓名
          <Input
            id={`${previewId}-name`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
          />
        </label>
        <label className="grid gap-1.5" htmlFor={`${previewId}-phone`}>
          举报人报警电话
          <Input
            id={`${previewId}-phone`}
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            maxLength={100}
          />
        </label>
        <label
          className="grid gap-1.5 sm:col-span-2"
          htmlFor={`${previewId}-channel`}
        >
          举报渠道
          <Input
            id={`${previewId}-channel`}
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
            maxLength={100}
          />
        </label>
      </div>
      <Textarea
        id={previewId}
        ref={preview}
        aria-label="举报文本"
        className="max-h-60 overflow-y-auto leading-relaxed"
        value={renderOfflineReport(materials, { name, phone, channel })}
        readOnly
      />
      {materials.needsReexport ? (
        <p className="text-xs text-muted-foreground">
          此材料来自上次导出。要使用当前草稿，请先重新导出。
        </p>
      ) : null}
      <div className="flex flex-wrap items-start justify-end gap-2">
        {materials.exportFolder ? (
          <ExportFolderButton path={materials.exportFolder} />
        ) : null}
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
        <output className="self-center text-xs text-muted-foreground">
          {status}
        </output>
      </div>
    </>
  );
}
