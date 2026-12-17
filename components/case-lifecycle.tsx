'use client';
import {usageIdentity} from '../lib/telemetry/client';
import {
  AutomaticCaseActions,
  useAutomaticSubmissions,
} from './automatic-submissions';
import * as React from 'react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Textarea } from './ui/textarea';
import { CaseStateBadge } from './case-state-badge';
import { type CaseState } from '../lib/history/lifecycle';
import {canTransferOffline,offlineStates} from '../lib/history/lifecycle';
import type {CaseHistoryDetail, OfflineReferral, CasePlatformReview} from '../lib/history/types';
import {OfflineReferralDialog,type OfflineCommand} from './offline-referral-dialog';
import { OfflineReportButton } from './offline-report';
import {MessagesSquare,MoreHorizontal,Plus} from 'lucide-react';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuItem} from './ui/dropdown-menu';
export function CaseLifecycle({
  eventId,
  refresh = 0,
  onChanged,
  onState,
  beforeCommand,
  onRestored,
  onReselect,
  onAdditionalCase,
  disabled = false,
  additionalCaseDisabled = disabled,
  restoreDisabled = disabled,
  compact = false,
  quiet = false,
  hideState = false,
}: {
  eventId: string;
  disabled?: boolean;
  additionalCaseDisabled?: boolean;
  restoreDisabled?: boolean;
  compact?: boolean;
  quiet?: boolean;
  hideState?: boolean;
  refresh?: number;
  onChanged?: () => void;
  onState?: (
    state: CaseState,
    revision: number,
    reviewRevision: number,
    hasCurrentExport?: boolean,
  ) => void;
  beforeCommand?: () => Promise<boolean>;
  onRestored?: () => Promise<void>;
  onReselect?: (detail: CaseHistoryDetail) => void;
  onAdditionalCase?: (detail: CaseHistoryDetail) => void;
}) {
  const submissions = useAutomaticSubmissions();
  const [row, setRow] = React.useState<{
    workflowState: CaseState;
    revision: number;
    platformReview?: CasePlatformReview | null;
    offlineReferral?:OfflineReferral|null;
    history?: {
      exportId: string;
      result: string;
      note: string;
      createdAt: string;
    }[];
  } | null>(null);
  const [busy, setBusy] = React.useState(false),
    [error, setError] = React.useState(''),
    [open, setOpen] = React.useState(false),
    [note, setNote] = React.useState('');
  const [reload, setReload] = React.useState(0);
  const additionalRequestId = React.useRef<string | null>(null);
  const [offlineAction,setOfflineAction]=React.useState<OfflineCommand|null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/local/history/${eventId}/state`, {
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error('状态读取失败');
        const value = (await r.json()) as {
          workflowState: CaseState;
          revision: number;
          reviewRevision: number;
          hasCurrentExport?: boolean;
        };
        if (!controller.signal.aborted) {
          setError('');
          setRow(value);
          onState?.(
            value.workflowState,
            value.revision,
            value.reviewRevision,
            value.hasCurrentExport,
          );
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [eventId, refresh, reload, onState, submissions.version]);
  async function command(action: string) {
    if (!row || busy || (action === 'restore' ? restoreDisabled : disabled)) return;
    setBusy(true);
    setError('');
    try {
      if (action !== 'restore' && beforeCommand && !(await beforeCommand())) return;
      const current = (await fetch(`/api/local/history/${eventId}/state`).then(
        (r) => r.json(),
      )) as { revision: number };
      const response = await fetch(`/api/local/history/${eventId}/command`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          usage: usageIdentity(eventId), command: action,
          revision: current.revision,
          requestId: crypto.randomUUID(),
          note,
        }),
      });
      const result = (await response.json()) as CaseHistoryDetail & { error?: { message: string } };
      if (!response.ok) throw Error(result.error?.message ?? '操作失败');
      setOpen(false);
      setReload((n) => n + 1);
      onChanged?.();
      if (action === 'restore') await onRestored?.();
      if (action === 'reselect_evidence') onReselect?.(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }
  async function addCase() {
    if (busy || additionalCaseDisabled || !onAdditionalCase) return;
    setBusy(true);
    setError('');
    try {
      if (beforeCommand && !(await beforeCommand())) return;
      const stateResponse = await fetch(`/api/local/history/${eventId}/state`);
      if (!stateResponse.ok) throw Error('状态读取失败');
      const current = await stateResponse.json() as { revision: number };
      const response = await fetch(`/api/local/history/${eventId}/additional-case`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: current.revision, requestId: additionalRequestId.current ??= crypto.randomUUID() }),
      });
      const result = await response.json() as CaseHistoryDetail & { error?: { message: string } };
      if (!response.ok) throw Error(result.error?.message ?? '新增举报失败');
      if (!result.event || result.offline) throw Error('新举报已创建，素材暂不可读取，请从案件库重新打开。');
      onAdditionalCase(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : '新增举报失败');
    } finally {
      setBusy(false);
    }
  }
  const Actions = compact ? 'details' : 'div';
  const buttonSize = compact ? 'sm' : 'default';
  const iconSize = compact ? 'icon-sm' : 'icon';
  const isOffline = Boolean(row && offlineStates.includes(row.workflowState));
  const showSubmit = Boolean(
    row && !compact && ['awaiting_export', 'awaiting_submission'].includes(row.workflowState),
  );
  const showSync = Boolean(
    row && ['awaiting_review', 'approved', 'rejected'].includes(row.workflowState),
  );
  const caseJob = submissions.jobs.findLast((job) => job.caseId === eventId);
  const hasAutoActions = Boolean(
    row && (showSubmit || showSync || (caseJob && (compact || caseJob.state !== 'succeeded'))),
  );
  const hasReselect = Boolean(row?.workflowState === 'rejected' && onReselect);
  const hasTransferOffline = Boolean(row && canTransferOffline(row.workflowState));
  const hasManualSubmit = Boolean(row?.workflowState === 'awaiting_submission');
  const hasReviewAction = Boolean(
    row && ['awaiting_review', 'approved', 'rejected'].includes(row.workflowState),
  );
  const hasHistory = Boolean(row?.history?.length);
  const hasActionButtons =
    hasAutoActions || hasReselect || hasTransferOffline || hasManualSubmit || hasReviewAction;
  const hasSecondaryActions = hasActionButtons || hasHistory;
  const showHeader = !hideState || Boolean(row && onAdditionalCase);
  return (
    <div className="space-y-2">
      {showHeader ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!hideState ? (
              <div className="flex items-center gap-2">
                {compact && !quiet ? <h2 className="text-sm font-semibold">本案资料</h2> : null}
                <span className="text-xs text-muted-foreground">
                  {row ? <CaseStateBadge state={row.workflowState} /> : '正在读取状态…'}
                </span>
              </div>
            ) : null}
            {row && onAdditionalCase ? (
              <Button
                size={buttonSize}
                variant="outline"
                disabled={busy || additionalCaseDisabled}
                onClick={() => void addCase()}
              >
                <Plus />用此素材新增举报
              </Button>
            ) : null}
          </div>
          {row && onAdditionalCase && !quiet ? (
            <p className="text-xs text-muted-foreground">
              同一视频有多辆车违章时，可分别选材和提交。
            </p>
          ) : null}
        </div>
      ) : null}
      {row?.workflowState === 'rejected' ? <p aria-label="未通过原因" className="whitespace-pre-wrap break-words rounded-md bg-amber-50 p-2 text-xs leading-5 text-amber-900">
        {row.platformReview?.note || '平台尚未提供未通过原因，可同步审核状态更新。'}
      </p> : null}
      {row?.workflowState === 'ignored' ? (
        <Button size={buttonSize} disabled={busy || restoreDisabled} onClick={() => void command('restore')}>
          恢复案件
        </Button>
      ) : null}
      {isOffline && row ? (
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/35 p-2.5">
          {row.offlineReferral?.note || row.offlineReferral?.reportedAt ? (
            <div className="space-y-0.5 text-xs leading-5 text-muted-foreground">
              {row.offlineReferral?.note ? (
                <p
                  title={row.offlineReferral.note}
                  className="line-clamp-2 whitespace-pre-wrap break-words text-foreground/85"
                >
                  {row.offlineReferral.note}
                </p>
              ) : null}
              {row.offlineReferral?.reportedAt ? (
                <p>已反馈 · {new Date(row.offlineReferral.reportedAt).toLocaleString('zh-CN')}</p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <OfflineReportButton
              caseId={eventId}
              size={buttonSize}
              beforeOpen={beforeCommand}
              disabled={busy}
              canRecordReported={row.workflowState === 'offline_pending'}
              onReported={() => {
                setReload((n) => n + 1);
                onChanged?.();
              }}
            />
            {row.workflowState === 'offline_pending' ? (
              <Button
                size={buttonSize}
                variant="outline"
                disabled={busy || disabled}
                onClick={() => setOfflineAction('offline_reported')}
              >
                记录线下反馈
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size={iconSize}
                    className="ml-auto"
                    disabled={busy || disabled}
                    aria-label="线下反馈更多操作"
                  />
                }
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setOfflineAction('update_offline')}>
                  修改反馈备注
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => void command('offline_online')}>
                  恢复线上提交流程
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      ) : null}
      {hasSecondaryActions ? (
        <Actions className="space-y-2">
          {compact ? (
            <summary className="cursor-pointer py-0.5 text-xs text-muted-foreground select-none">
              其他处理
            </summary>
          ) : null}
          <div className={compact ? 'mt-2 space-y-2' : 'space-y-2'}>
            {hasActionButtons ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {row ? (
                  <AutomaticCaseActions
                    caseId={eventId}
                    size={buttonSize}
                    showCompletedFeedback={compact}
                    submit={showSubmit}
                    sync={showSync}
                    disabled={busy || disabled}
                    beforeAction={beforeCommand}
                  />
                ) : null}
                {hasReselect ? (
                  <Button
                    size={buttonSize}
                    disabled={busy || disabled}
                    onClick={() => void command('reselect_evidence')}
                  >
                    重新选材
                  </Button>
                ) : null}
                {hasTransferOffline ? (
                  <Button
                    size={buttonSize}
                    variant="outline"
                    disabled={busy || disabled}
                    onClick={() => setOfflineAction('transfer_offline')}
                  >
                    <MessagesSquare />转线下反馈
                  </Button>
                ) : null}
                {hasReviewAction && row ? (
                  <Button
                    size={buttonSize}
                    variant={
                      row.workflowState === 'awaiting_review' ? 'default' : 'outline'
                    }
                    disabled={busy || disabled}
                    onClick={() => setOpen(true)}
                  >
                    {row.workflowState === 'awaiting_review'
                      ? '记录审核结果'
                      : '更正审核结果'}
                  </Button>
                ) : null}
                {hasManualSubmit ? (
                  <Button
                    size={buttonSize}
                    disabled={busy || disabled}
                    variant="ghost"
                    onClick={() => void command('submit')}
                  >
                    已在小程序手动提交
                  </Button>
                ) : null}
              </div>
            ) : null}
            {hasReselect ? (
              <p className="text-xs text-muted-foreground">
                复核新材料后可再次提交，上一轮材料和审核记录会保留。
              </p>
            ) : null}
            {hasHistory && row?.history ? (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  审核记录 · {row.history.length}
                </summary>
                <ul className="mt-2 space-y-2">
                  {row.history.map((item, i) => (
                    <li key={`${item.createdAt}-${i}`}>
                      {new Date(item.createdAt).toLocaleString('zh-CN')} ·{' '}
                      {item.result === 'approved' ? '审核通过' : '审核未通过'}
                      {item.note ? ` · ${item.note}` : ''}
                      <span className="block truncate" title={item.exportId}>
                        导出版本：{item.exportId}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        </Actions>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
          <Button
            variant="link"
            size="sm"
            onClick={() => setReload((n) => n + 1)}
          >
            重试读取
          </Button>
        </p>
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>登记平台审核结果</DialogTitle>
          <Textarea
            aria-label="审核结果备注"
            placeholder="未通过原因或其他备注（选填）"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
          />
          <div className="flex gap-2">
            <Button
              disabled={busy || disabled}
              onClick={() => void command('approved')}
            >
              审核通过
            </Button>
            <Button
              disabled={busy || disabled}
              variant="outline"
              onClick={() => void command('rejected')}
            >
              审核未通过
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <OfflineReferralDialog open={Boolean(offlineAction)} onOpenChange={value=>{if(!value)setOfflineAction(null);}} cases={[{caseId:eventId}]} action={offlineAction??'transfer_offline'}
        initialNote={offlineAction==='transfer_offline' ? undefined : row?.offlineReferral?.note}
        beforeCommand={beforeCommand} onSaved={()=>{setReload(n=>n+1);onChanged?.();}} />
    </div>
  );
}
