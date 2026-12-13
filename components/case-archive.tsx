'use client';
import * as React from 'react';
import { Archive, LoaderCircle, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { ArchiveDeleteDialog } from './archive-delete-dialog';
import { useAutomaticSubmissions } from './automatic-submissions';
export function CaseArchive({
  eventId,
  exportId,
}: {
  eventId: string;
  exportId: string;
}) {
  const queue = useAutomaticSubmissions();
  const automatic = queue.archives
    .toReversed()
    .find(
      (job) =>
        job.caseId === eventId && job.exportId === exportId && job.archive,
    );
  const [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(''),
    [message, setMessage] = React.useState('');
  const [retryBusy, setRetryBusy] = React.useState(false);
  async function retryArchive() {
    if (!automatic || retryBusy) return;
    setRetryBusy(true);
    setError('');
    try {
      if (automatic.manual) await queue.archiveAction(automatic.id, 'retry');
      else await queue.action(automatic.id, 'archive');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法重试归档');
    } finally {
      setRetryBusy(false);
    }
  }
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [hasArchive, setHasArchive] = React.useState(false);
  const [summaryVersion, setSummaryVersion] = React.useState(0);
  const [download, setDownload] = React.useState('');
  const [approved, setApproved] = React.useState(false);
  const endpoint = `/api/local/history/${encodeURIComponent(eventId)}/export/${encodeURIComponent(exportId)}/archive`;
  React.useEffect(() => {
    const controller = new AbortController();
    void fetch(`${endpoint}/summary`, { signal: controller.signal })
      .then(async (response) => {
        if (response.ok) {
          const data = (await response.json()) as { exists?: boolean };
          if (!controller.signal.aborted) setHasArchive(data.exists === true);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [endpoint, automatic?.archive?.state, summaryVersion]);
  const archiving = ['queued', 'archiving'].includes(
    automatic?.archive?.state ?? '',
  );
  React.useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/local/history/${encodeURIComponent(eventId)}/state`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.ok) {
          const value = (await response.json()) as { workflowState?: string };
          if (!controller.signal.aborted)
            setApproved(value.workflowState === 'approved');
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [eventId, queue.version]);
  const cleanupMessage = (result: {
    deletedBytes: number;
    retained: string[];
  }) =>
    `已释放 ${(result.deletedBytes / 1_000_000).toFixed(1)} MB${result.retained.length ? '；已修改的文件保留' : ''}`;
  async function cleanup() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch(`${endpoint}/cleanup`, { method: 'POST' });
      const result = (await response.json()) as {
        deletedBytes: number;
        retained: string[];
        error?: { message: string };
      };
      if (!response.ok) throw Error(result.error?.message ?? '清理失败');
      setMessage(cleanupMessage(result));
    } catch (e) {
      setError(e instanceof Error ? e.message : '清理失败');
    } finally {
      setBusy(false);
      setSummaryVersion((v) => v + 1);
    }
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    setDownload('');
    try {
      if (window.evidenceDesktop?.saveCaseArchive) {
        const result = await window.evidenceDesktop.saveCaseArchive({
          caseId: eventId,
          exportId,
        });
        setMessage(
          `${result.canceled ? '归档已保留，已取消另存' : '素材已保存，已在 Finder 中显示'}${result.cleanup ? `；${cleanupMessage(result.cleanup)}` : ''}`,
        );
        if (result.cleanupError) setError(result.cleanupError);
      } else {
        const endpoint = `/api/local/history/${encodeURIComponent(eventId)}/export/${encodeURIComponent(exportId)}/archive`;
        const response = await fetch(endpoint, { method: 'POST' });
        const result = (await response.json()) as {
          status: string;
          cleanup?: { deletedBytes: number; retained: string[] };
          cleanupError?: string;
          missing?: string[];
          error?: { message: string };
        };
        if (!response.ok || result.status !== 'ready')
          throw Error(
            result.error?.message ??
              `缺少文件：${result.missing?.map((p) => p.split('/').at(-1)).join('、')}`,
          );
        setDownload(`${endpoint}/download`);
        setMessage(
          `素材包已准备好${result.cleanup ? `；${cleanupMessage(result.cleanup)}` : ''}`,
        );
        if (result.cleanupError) setError(result.cleanupError);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试');
    } finally {
      setBusy(false);
      setSummaryVersion((v) => v + 1);
    }
  }
  return (
    <div className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">素材归档</h3>
      {automatic?.archive ? (
        <p
          className={`flex items-center gap-1 text-xs ${automatic.archive.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
          role={automatic.archive.state === 'archiving' ? 'status' : undefined}
        >
          {['queued', 'archiving'].includes(automatic.archive.state) ? (
            <LoaderCircle className="size-3 animate-spin" />
          ) : (
            <Archive className="size-3" />
          )}
          {automatic.archive.message}
        </p>
      ) : null}
      {automatic?.archive &&
      ['failed', 'awaiting_confirmation'].includes(automatic.archive.state) ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || retryBusy}
          onClick={() => void retryArchive()}
        >
          {automatic.archive.state === 'failed' ? '重试归档' : '归档并清理'}
        </Button>
      ) : null}
      <Button
        variant="outline"
        disabled={busy || archiving || automatic?.archive?.state === 'deleted'}
        onClick={() => void save()}
      >
        {busy ? <LoaderCircle className="animate-spin" /> : <Archive />}
        {busy ? '正在准备素材…' : '另存创作素材…'}
      </Button>
      {hasArchive ? (
        <Button
          variant="outline"
          disabled={busy || archiving}
          onClick={() => setDeleteOpen(true)}
        >
          <Trash2 />
          删除归档材料…
        </Button>
      ) : null}
      {automatic?.archive?.state === 'deleted' ? (
        <p className="text-xs text-muted-foreground">
          视频和图片已清理，举报回执仍可查看。
        </p>
      ) : null}
      <ArchiveDeleteDialog
        targets={deleteOpen ? [{ caseId: eventId, exportId }] : []}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => {
          setHasArchive(false);
          setDownload('');
          setMessage('归档材料已删除，案件与回执保留');
          setSummaryVersion((v) => v + 1);
        }}
      />
      {approved && hasArchive ? (
        <>
          <Button
            variant="ghost"
            disabled={busy || archiving}
            onClick={() => void cleanup()}
          >
            <Trash2 />
            清理原导出副本
          </Button>
          <p className="text-xs text-muted-foreground">
            归档后自动清理导出副本（含复制的原片）；保留归档和存储卡原片。
          </p>
        </>
      ) : null}
      {download ? (
        <Button
          nativeButton={false}
          render={<a href={download} download aria-label="下载创作素材 ZIP" />}
          variant="ghost"
        >
          下载 ZIP
        </Button>
      ) : null}
      {message ? (
        <output className="block text-xs text-primary">{message}</output>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
