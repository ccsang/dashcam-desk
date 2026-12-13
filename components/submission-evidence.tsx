'use client';
/* oxlint-disable next/no-img-element -- Local original evidence must not be transformed by an image optimizer. */
import * as React from 'react';
import {
  ClipboardPaste,
  ImagePlus,
  X,
  Check,
  LoaderCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Attachment } from './ui/attachment';
import { CaseArchive } from './case-archive';
import { featureUsed, usageIdentity } from '../lib/telemetry/client';
import {
  isSubmissionImageType,
  submissionClipboardFiles,
} from '../lib/submission/clipboard-image';

type SavedImage = { id: string; url: string; createdAt: string };
type PendingImage = { id: string; file: File; url: string };
export function SubmissionEvidence({
  eventId,
  exportId,
  onSaved,
  workspacePaste = true,
  offlineFeedback = false,
  showArchive = true,
}: {
  eventId: string;
  exportId: string;
  onSaved?: () => void;
  workspacePaste?: boolean;
  offlineFeedback?: boolean;
  showArchive?: boolean;
}) {
  const [reload, setReload] = React.useState(0);
  const [images, setImages] = React.useState<SavedImage[]>([]);
  const [pending, setPending] = React.useState<PendingImage[]>([]);
  const pendingRef = React.useRef<PendingImage[]>([]);
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const [preview, setPreview] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const panel = React.useRef<HTMLElement>(null);
  const usageFeature = offlineFeedback ? 'offline' : 'receipt';
  const endpoint = `/api/local/history/${encodeURIComponent(eventId)}/export/${encodeURIComponent(exportId)}/attachments`;
  React.useEffect(() => {
    const controller = new AbortController();

    void fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error('无法读取提交凭证');
        const data = (await response.json()) as { attachments: SavedImage[] };
        if (!controller.signal.aborted) {
          setImages(data.attachments);
          setError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [endpoint, reload]);
  React.useEffect(
    () => () =>
      pendingRef.current.forEach((item) => URL.revokeObjectURL(item.url)),
    [],
  );
  const updatePending = (items: PendingImage[]) => {
    pendingRef.current = items;
    setPending(items);
  };
  async function add(files: File[]) {
    if (busy) return;
    setError('');
    setMessage('');
    const accepted: PendingImage[] = [];
    for (const file of files) {
      if (!isSubmissionImageType(file.type)) {
        setError('请选择 PNG、JPEG 或 WebP 图片');
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        setError('每张图片需小于 10 MB');
        continue;
      }
      if (pendingRef.current.length + accepted.length >= 10) {
        setError('每次最多添加 10 张图片');
        break;
      }
      accepted.push({
        id: crypto.randomUUID(),
        file,
        url: URL.createObjectURL(file),
      });
    }
    if (!files.length) setError('剪贴板中没有图片，可选择图片文件');
    updatePending([...pendingRef.current, ...accepted]);
  }
  async function paste(pastedFiles?: File[]) {
    try {
      await add(await submissionClipboardFiles(
        window.evidenceDesktop?.readClipboardImage,
        () => navigator.clipboard.read(),
        pastedFiles,
      ));
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取剪贴板，请选择图片');
    }
  }
  // The visible receipt panel owns workspace image paste, while text fields keep normal paste.
  const pasteActions = React.useRef({paste, busy});
  React.useEffect(() => { pasteActions.current = {paste, busy}; });
  React.useEffect(() => {
    const handler = (event: ClipboardEvent) => {
      if (!panel.current?.getClientRects().length || event.defaultPrevented || pasteActions.current.busy || (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable=true]'))) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!files.length && !window.evidenceDesktop?.readClipboardImage) return;
      event.preventDefault();
      void pasteActions.current.paste(files);
    };
    if(!workspacePaste) return;
    document.addEventListener('paste',handler);
    return () => document.removeEventListener('paste',handler);
  }, [workspacePaste]);
  async function save() {
    if (!pendingRef.current.length || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const attachments = await Promise.all(
        pendingRef.current.map(async (item) => ({
          mimeType: item.file.type,
          data: await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve(
                (typeof reader.result === 'string' ? reader.result : '').split(
                  ',',
                )[1],
              );
            reader.onerror = () => reject(Error('图片读取失败'));
            reader.readAsDataURL(item.file);
          }),
        })),
      );
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attachments, note, submitted: false, usage:usageIdentity(eventId) }),
      });
      const result = (await response.json().catch(() => ({
        error: { message: `保存失败（${response.status}），请重试` },
      }))) as {
        attachments: SavedImage[];
        error?: { message?: string };
      };
      if (!response.ok) throw Error(result.error?.message ?? '凭证保存失败');
      if (!mounted.current) return;
      setImages(result.attachments);
      pendingRef.current.forEach((item) => URL.revokeObjectURL(item.url));
      updatePending([]);
      setMessage('提交凭证已保存');
      onSaved?.();
    } catch (e) {
      if (mounted.current)
        setError(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    /* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Paste and drop bubble from the explicit upload controls. */
    <section
      ref={panel}
      aria-label={offlineFeedback ? '线下沟通记录' : '提交凭证'}
      className="relative space-y-3"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        void add(Array.from(event.dataTransfer.files));
      }}
    >
      <h3 className="font-semibold">{offlineFeedback ? '线下沟通记录' : '提交凭证'}</h3>
      <div className="flex flex-wrap gap-2">
        {images.map((item) => (
          <Button
            key={item.id}
            variant="outline"
            className="h-28 w-24 p-1"
            aria-label="查看已保存提交截图"
            onClick={() => {
              featureUsed(usageFeature,'view',eventId);
              setPreview(item.url);
            }}
          >
            <img
              src={item.url}
              alt="已保存提交截图"
              className="h-full w-full object-contain"
            />
          </Button>
        ))}
        {pending.map((item) => (
          <Attachment key={item.id} state="idle" className="relative p-1">
            <Button
              variant="ghost"
              className="h-28 w-24 p-0"
              onClick={() => setPreview(item.url)}
              aria-label="预览待保存截图"
            >
              <img
                src={item.url}
                alt="待保存截图"
                className="h-full w-full object-contain"
              />
            </Button>
            <Button
              variant="outline"
              size="icon-xs"
              className="absolute right-0 top-0"
              aria-label="移除待保存截图"
              disabled={busy}
              onClick={() => {
                URL.revokeObjectURL(item.url);
                updatePending(
                  pendingRef.current.filter((image) => image.id !== item.id),
                );
              }}
            >
              <X />
            </Button>
          </Attachment>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-4">
        <Button variant="ghost" disabled={busy} onClick={() => void paste()}>
          <ClipboardPaste />
          粘贴截图 <span className="text-xs text-muted-foreground">⌘V</span>
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <ImagePlus />
          选择图片
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          aria-label="选择提交截图文件"
          onChange={(event) => {
            void add(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {offlineFeedback ? '线下反馈 · 可粘贴沟通截图或接收凭证' : '线上提交 · 凭证截图，不代表平台处理结果'}
      </p>
      {pending.length ? (
        <>
          <Textarea
            aria-label={offlineFeedback ? '线下沟通备注' : '提交凭证备注'}
            placeholder="备注（选填）"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={busy}
          />
          <Button
            className="w-full"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Check />}
            {busy ? '正在保存…' : '保存截图'}
          </Button>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}{' '}
          <Button
            variant="link"
            size="sm"
            onClick={() => setReload((n) => n + 1)}
          >
            重试读取
          </Button>
        </p>
      ) : null}
      {message ? (
        <output className="block text-sm text-primary">{message}</output>
      ) : null}
      {showArchive && <CaseArchive
        key={`${eventId}:${exportId}`}
        eventId={eventId}
        exportId={exportId}
      />}
      <Dialog
        open={Boolean(preview)}
        onOpenChange={(open) => !open && setPreview(null)}
      >
        <DialogContent className="sm:max-w-3xl">
          <DialogTitle>提交截图</DialogTitle>
          {preview ? (
            <img
              src={preview}
              alt="提交凭证原图"
              className="max-h-[75vh] w-full object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
