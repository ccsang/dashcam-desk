'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/utils';
import type {
  RecoveryRestoreOutcome,
} from '@/lib/review/recovery';
import { parseRecoveryEnvelope, type ParsedRecoveryDraft } from '@/lib/review/recovery';
import type { ReviewDraft } from '@/lib/review/document';
import type { ReviewRecoveryController } from '@/hooks/use-review-recovery';

export interface ReviewRecoveryPanelProps {
  controller: ReviewRecoveryController;
  className?: string;
  /** Called after a restore or discard action has completed. */
  onOutcome?: (outcome: RecoveryRestoreOutcome) => void;
}

function savedAtLabel(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toLocaleString();
}

function reasonLabel(value: string): string {
  if (value === 'close-save-failed') return '关闭应用时保存失败';
  if (value === 'review-switch-save-failed') return '切换案件时保存失败';
  if (value === 'manual-recovery') return '手动保留';
  return '本地恢复草稿';
}

function draftFromEnvelope(value: {
  draft: unknown;
}): ParsedRecoveryDraft['draft'] | null {
  try {
    return parseRecoveryEnvelope(value).draft;
  } catch {
    return null;
  }
}

function eventTimeLabel(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value || '未填写';
}

function rangeLabel(draft: ReviewDraft): string {
  if (!draft.exportRange) return '未设置';
  return `${draft.exportRange.startSeconds.toFixed(1)}–${draft.exportRange.endSeconds.toFixed(1)} 秒`;
}

function conflictDifferences(local: ReviewDraft, saved: ReviewDraft): Array<[string, string, string]> {
  const rows: Array<[string, string, string]> = [];
  const add = (label: string, left: string, right: string) => {
    if (left !== right) rows.push([label, left, right]);
  };
  add('事件时间', eventTimeLabel(local.eventTime), eventTimeLabel(saved.eventTime));
  add('车牌', local.fields.plate || '未填写', saved.fields.plate || '未填写');
  add('道路', local.fields.road || '未填写', saved.fields.road || '未填写');
  add('疑似违法行为', local.fields.violationType || '未填写', saved.fields.violationType || '未填写');
  add('证据帧', `${local.evidence?.length ?? 0} 张`, `${saved.evidence?.length ?? 0} 张`);
  add('导出范围', rangeLabel(local), rangeLabel(saved));
  if (rows.length === 0) rows.push(['其他复核内容', '有修改', '有修改']);
  return rows;
}

function outcomeMessage(outcome: RecoveryRestoreOutcome): string {
  if (outcome.status === 'restored') return '恢复草稿已应用。';
  if (outcome.status === 'discarded') return '已保留已保存版本，并删除本地草稿。';
  if (outcome.status === 'failed') return outcome.message;
  return '检测到已保存版本与本地草稿不同。';
}

export function ReviewRecoveryPanel({
  controller,
  className,
  onOutcome,
}: ReviewRecoveryPanelProps) {
  if (!controller.isDesktop) return null;
  if (
    controller.drafts.length === 0 &&
    !controller.loading &&
    !controller.error &&
    !controller.conflict
  ) {
    return null;
  }

  const conflict = controller.conflict;
  const conflictBusy = conflict ? controller.busyId === conflict.envelope.id : false;

  const run = async (task: () => Promise<RecoveryRestoreOutcome>) => {
    const outcome = await task();
    onOutcome?.(outcome);
  };

  return (
    <Card className={cn('gap-0', className)} data-recovery-panel>
      <CardHeader className="gap-1 border-b">
        <CardTitle>本地恢复草稿</CardTitle>
        <CardDescription>
          保存失败或关闭应用时保留的复核内容，可在这里恢复。
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 pt-4">
        {controller.loading ? (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            正在读取恢复草稿…
          </p>
        ) : null}
        {controller.error ? (
          <p className="text-sm text-destructive" role="alert">
            {controller.error}
          </p>
        ) : null}
        {controller.drafts.length > 0 ? (
          <ul className="grid gap-2" aria-label="恢复草稿列表">
            {controller.drafts.map((draft) => {
              const busy = controller.busyId === draft.id;
              const parsed = draftFromEnvelope(draft);
              return (
                <li
                  key={draft.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                >
                  <div className="min-w-0 text-sm">
                    <p className="font-medium">
                      {parsed?.fields.plate || '未填写车牌'} · {eventTimeLabel(parsed?.eventTime ?? draft.savedAt)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      事件 {draft.eventId} · {reasonLabel(draft.reason)} · {savedAtLabel(draft.savedAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button
                      size="sm"
                      disabled={controller.busyId !== null}
                      onClick={() => void controller.restore(draft.id)}
                    >
                      {busy ? '正在恢复…' : '恢复'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={controller.busyId !== null}
                      onClick={() => void controller.deleteDraft(draft.id)}
                    >
                      删除
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
        {conflict ? (
          <div
            className="grid gap-3 border-t border-amber-500/40 bg-amber-50/50 px-1 py-4 dark:bg-amber-950/20"
            role="alertdialog"
            aria-labelledby="recovery-conflict-title"
          >
            <div>
              <h3 id="recovery-conflict-title" className="font-medium">
                已保存版本发生变化
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                事件 {conflict.envelope.eventId} 在本地草稿生成后已有新的保存版本。请选择要保留的内容。
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                本地草稿：{savedAtLabel(conflict.envelope.savedAt)} · 已保存版本：第 {conflict.latest.revision} 版
              </p>
            </div>
            <div className="overflow-x-auto rounded-md border bg-background text-xs">
              <table className="w-full min-w-[34rem]">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="px-2 py-1.5 font-medium">字段</th>
                    <th className="px-2 py-1.5 font-medium">本地草稿</th>
                    <th className="px-2 py-1.5 font-medium">已保存版本</th>
                  </tr>
                </thead>
                <tbody>
                  {conflictDifferences(conflict.envelope.draft, conflict.latest.draft).map(([label, local, saved]) => (
                    <tr key={label} className="border-b last:border-0">
                      <th className="px-2 py-1.5 text-left font-medium">{label}</th>
                      <td className="max-w-[14rem] break-words px-2 py-1.5">{local}</td>
                      <td className="max-w-[14rem] break-words px-2 py-1.5">{saved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={conflictBusy}
                onClick={() => void run(() => controller.resolveConflict('local').then((result) => result ?? {
                  status: 'failed',
                  message: '恢复冲突已经取消。',
                }))}
              >
                使用本地草稿
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={conflictBusy}
                onClick={() => void run(() => controller.resolveConflict('saved').then((result) => result ?? {
                  status: 'failed',
                  message: '恢复冲突已经取消。',
                }))}
              >
                保留已保存版本
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={conflictBusy}
                onClick={() => void controller.resolveConflict('cancel')}
              >
                稍后处理
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
      <CardFooter className="justify-between gap-2">
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {controller.drafts.length ? `${controller.drafts.length} 份草稿` : '没有可恢复草稿'}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={controller.loading || controller.busyId !== null}
          onClick={() => void controller.refresh()}
        >
          刷新
        </Button>
      </CardFooter>
    </Card>
  );
}

/** Short alias for callers that use the feature name instead of the layout name. */
export const ReviewRecovery = ReviewRecoveryPanel;

export { outcomeMessage };
