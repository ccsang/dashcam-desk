'use client';
import * as React from 'react';
import { Archive, LoaderCircle } from 'lucide-react';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { TaskFeedback } from './task-feedback';
import { submissionApi } from '../lib/submission/browser-api';
import { featureUsed, measuredWorkflow, usageIdentity } from '../lib/telemetry/client';
import type {
  ManualArchiveTarget,
  ManualArchivePreview,
} from '../lib/history/archive-queue';
import { useAutomaticSubmissions } from './automatic-submissions';

export function BatchArchiveDialog({
  targets,
  onClose,
}: {
  targets: ManualArchiveTarget[];
  onClose: () => void;
}) {
  const queue = useAutomaticSubmissions();
  const [preview, setPreview] = React.useState<ManualArchivePreview[]>([]);
  const [loading, setLoading] = React.useState(true),
    [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState('');
  const lock = React.useRef(false);
  React.useEffect(() => {
    const controller = new AbortController();
    void submissionApi(
      '/archive/preview',
      { targets, usage:usageIdentity('desktop','library') },
      'POST',
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) setPreview(data.archivePreview ?? []);
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : '无法读取归档版本');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [targets]);
  async function start() {
    if (lock.current || loading || !preview.length) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await measuredWorkflow('archive','authorize','desktop',() => submissionApi('/archive', {
        targets:preview, confirmed:true, usage:usageIdentity('desktop','library'),
      }),{source:'library',count:preview.length},result=>({count:result.archiveJobs?.length??0}));
      await queue.refresh();
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : '归档任务未创建，请重试',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent showCloseButton={!busy} className="sm:max-w-md">
        <DialogTitle>手动归档并清理 {targets.length} 个案件？</DialogTitle>
        <DialogDescription>
          保存举报视频、证据图片、举报信息和回执，校验完整后清理原导出副本，含其中复制的整段视频。案件状态保持不变。
        </DialogDescription>
        <p className="text-sm text-muted-foreground">
          存储卡原片、修改过的文件及另存文件保留。无需登录线上提交平台。
        </p>
        {loading ? (
          <TaskFeedback label="读取归档版本" />
        ) : (
          <ul className="max-h-40 overflow-auto rounded-md border divide-y">
            {preview.map((item) => (
              <li
                key={item.caseId}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="font-medium">{item.plate}</span>
                <span className="text-xs text-muted-foreground">
                  {new Date(item.eventTime).toLocaleString('zh-CN', {
                    timeZone: 'Asia/Shanghai',
                    hour12: false,
                  })}
                </span>
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={() => {
            featureUsed('archive','cancel','desktop',{source:'library'});
            onClose();
          }}>
            取消
          </Button>
          <Button
            disabled={loading || busy || !preview.length}
            onClick={() => void start()}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Archive />}
            {busy ? '正在加入队列…' : '确认归档并清理'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
