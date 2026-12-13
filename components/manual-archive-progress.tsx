'use client';
import * as React from 'react';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { TaskFeedback } from './task-feedback';
import { useAutomaticSubmissions } from './automatic-submissions';
import { archiveBatchRevision } from '../lib/history/archive-progress';

export function ManualArchiveProgress({ onTasks, allowRetry = false }: { onTasks?: () => void; allowRetry?: boolean }) {
  const queue = useAutomaticSubmissions();
  const [busy, setBusy] = React.useState(''),
    [error, setError] = React.useState('');
  const recent = queue.archiveJobs
    .toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .toReversed();
  const last =
      recent.find((job) => job.archive.state === 'archiving') ??
      recent.find((job) => job.archive.state === 'queued') ??
      recent[0],
    batch = queue.archiveJobs.filter((job) => job.batchId === last?.batchId);
  const failedJobs = batch.filter(job => job.archive.state === 'failed');
  const completed = batch.filter(
      (job) => job.archive.state === 'succeeded',
    ).length,
    failed = batch.filter((job) => job.archive.state === 'failed').length;
  const cancelled = batch.filter(
    (job) => job.archive.state === 'skipped',
  ).length;
  const running = batch.some((job) =>
    ['queued', 'archiving'].includes(job.archive.state),
  );
  const revision = archiveBatchRevision(batch);
  async function dismiss() {
    if (!last || busy) return;
    setBusy('dismiss-progress');
    setError('');
    try {
      await queue.dismissArchiveProgress(last.batchId, revision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '关闭提示失败，请重试');
    } finally {
      setBusy('');
    }
  }
  async function retryFailed() {
    if (busy) return;
    setBusy('retry');
    setError('');
    const errors: string[] = [];
    try {
      for (const job of failedJobs) {
        try {
          await queue.archiveAction(job.id, 'retry');
        } catch (cause) {
          errors.push(cause instanceof Error ? cause.message : '归档重试失败');
        }
      }
      setError([...new Set(errors)].join('。'));
    } finally {
      setBusy('');
    }
  }
  if (
    !last ||
    (!allowRetry && !running && queue.archiveProgressDismissals[last.batchId] === revision)
  )
    return null;
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-3 py-2"
      aria-label="手动归档进度"
    >
      <TaskFeedback
        className="min-w-0 flex-1"
        state={running ? 'working' : failed ? 'error' : 'success'}
        label={`手动归档 · ${completed}/${batch.length} 已完成${failed ? ` · ${failed} 项失败` : ''}${cancelled ? ` · ${cancelled} 项取消` : ''}`}
        detail={
          batch.find((job) => job.archive.state === 'archiving')?.archive
            .message
        }
        value={
          running
            ? (batch.filter(
                (job) => !['queued', 'archiving'].includes(job.archive.state),
              ).length /
                batch.length) *
              100
            : undefined
        }
      />
      {onTasks ? (
        <Button variant="ghost" size="sm" onClick={onTasks}>
          查看任务
        </Button>
      ) : null}
      {allowRetry && failed > 0 ? <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void retryFailed()}>
        {busy === 'retry' ? '正在重试…' : `仅重试失败项 (${failed})`}
      </Button> : null}
      {!allowRetry && !running ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="收起归档进度"
          title="关闭提示，任务记录仍保留在任务中心"
          disabled={Boolean(busy)}
          onClick={() => void dismiss()}
        >
          <X />
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="basis-full text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
