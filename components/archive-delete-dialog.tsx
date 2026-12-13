'use client';
import * as React from 'react';
import { LoaderCircle, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { useAutomaticSubmissions } from './automatic-submissions';

export interface ArchiveDeleteTarget {
  caseId: string;
  exportId: string;
  plate?: string;
}
export function ArchiveDeleteDialog({
  targets,
  onClose,
  onDeleted,
}: {
  targets: ArchiveDeleteTarget[];
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const queue = useAutomaticSubmissions();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [progress, setProgress] = React.useState(0);
  const lock = React.useRef(false);
  async function remove() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setProgress(0);
    const failures: string[] = [];
    try {
      for (const [i, target] of targets.entries()) {
        try {
          const response = await fetch(
            `/api/local/history/${encodeURIComponent(target.caseId)}/export/${encodeURIComponent(target.exportId)}/archive/delete`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ confirmed: true }),
            },
          );
          const result = (await response.json()) as {
            error?: { message?: string };
          };
          if (!response.ok) throw Error(result.error?.message ?? '删除失败');
        } catch (cause) {
          failures.push(
            `${target.plate || '案件'}：${cause instanceof Error ? cause.message : '删除失败'}`,
          );
        }
        setProgress(i + 1);
      }
      try {
        await queue.refresh();
      } catch {
        failures.push('删除已完成，但状态刷新失败，请刷新列表查看。');
      }
      onDeleted?.();
      if (failures.length) setError(failures.join('；'));
      else onClose();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={targets.length > 0}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogTitle>
          删除
          {targets.length > 1
            ? ` ${targets.length} 个案件的`
            : targets[0]?.plate
              ? ` ${targets[0].plate} 的`
              : ''}
          归档材料？
        </DialogTitle>
        <DialogDescription>
          删除本机归档的视频、证据图片和素材
          ZIP，包括旧归档版本。案件信息、审核结果和举报回执保留；存储卡原片及另存的文件不受影响。
        </DialogDescription>
        <p className="text-sm text-destructive">
          删除后无法从归档播放或下载材料，需要原片才能重新制作。
        </p>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {busy ? (
          <output className="text-sm text-muted-foreground">
            正在删除 {progress}/{targets.length}
          </output>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => void remove()}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Trash2 />}
            {busy ? '正在删除…' : '删除归档材料'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
