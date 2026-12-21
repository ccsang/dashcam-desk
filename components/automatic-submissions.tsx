'use client';
import * as React from 'react';
import {featureUsed,logUsage,measuredWorkflow,usageIdentity} from '../lib/telemetry/client';
import type { ManualArchiveJob } from '../lib/history/archive-queue';
import {
  archiveTaskViews,
  type ArchiveTaskView,
} from '../lib/history/archive-task-view';
import { TaskCenterList } from './task-center-list';
import { taskViews, type TaskFilter, type TaskView } from '../lib/tasks/task-view';
import { caseSubmissionBlock } from '../lib/submission/case-lock';
import type { ArchiveProgressDismissals } from '../lib/history/archive-progress';
import { submissionHistoryRevision } from '../lib/submission/history-revision';
import { submissionWindowFor } from '../lib/submission/report-match';
import type { TokenWatchState } from '../lib/submission/local-token-monitor';
import {
  Send,
  RefreshCw,
  Archive,
} from 'lucide-react';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { defaultSubmissionDescription, MAX_SUBMISSION_DESCRIPTION_LENGTH } from '../lib/submission/description';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectSeparator,
} from './ui/select';
import {
  platformVehicleTypes,
  unverifiedPlatformVehicleTypes,
  platformViolationTypes,
  isPlatformViolationType,
  requiredPlatformVehicleType,
  isBareHongKongPlate,
  plateFormatHint,
  suggestPlatformVehicleType,
  type PlatformViolationType,
  isPlatformVehicleType,
  type PlatformVehicleType,
} from '../lib/submission/catalog';
import type {
  SubmissionAction,
  SubmissionJob,
} from '../lib/submission/types';
import {
  submissionApi as api,
  type SubmissionPreview,
  type TransportOnboardingInfo,
} from '../lib/submission/browser-api';
import {
  authRecoveryFor,
  authRecoveryMessage,
  type SubmissionTransportTarget,
} from '../lib/submission/transport-target';
import { SubmissionLoginDialog } from './submission-login-dialog';
import { SubmissionTokenViewer } from './submission-token-viewer';
import { TaskFeedback } from './task-feedback';
import {
  immediateSubmission,
  selectedSubmissionTime,
  SubmissionScheduleFields,
  type SubmissionTiming,
} from './submission-schedule-fields';
interface SubmissionContextValue {
  jobs: SubmissionJob[];
  archiveJobs: ManualArchiveJob[];
  archives: ArchiveTaskView[];
  archiveAction: (id: string, action: string) => Promise<void>;
  archiveProgressDismissals: ArchiveProgressDismissals;
  dismissArchiveProgress: (batchId: string, revision: string) => Promise<void>;
  version: number;
  refresh: () => Promise<void>;
  error: string;
  ready: boolean;
  sessionProviderId: string | null;
  transportAvailable: boolean;
  transportPluginId: string | null;
  transportTarget: (jobId: string) => SubmissionTransportTarget;
  openPluginSettings: () => void;
  registerPluginSettingsOpener: (open: () => void) => () => void;
  request: (ids: string[], action: SubmissionAction, reviewedExportId?: string) => void;
  login: () => void;
  viewToken: () => void;
  logout: () => Promise<void>;
  action: (id: string, action: string, remoteId?: string) => Promise<boolean>;
}
const Context = React.createContext<SubmissionContextValue | null>(null);
export function useAutomaticSubmissions() {
  const value = React.useContext(Context);
  if (!value) throw Error('SubmissionProvider missing');
  return value;
}
export function useOptionalAutomaticSubmissions() {
  return React.useContext(Context);
}
export function SubmissionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [transportAvailable, setTransportAvailable] = React.useState(true);
  const [transportOnboarding, setTransportOnboarding] = React.useState<TransportOnboardingInfo | null>(null);
  const [transportTargets, setTransportTargets] = React.useState<Record<string, SubmissionTransportTarget>>({});
  const pluginSettingsOpener = React.useRef<(() => void) | null>(null);
  const registerPluginSettingsOpener = React.useCallback((open: () => void) => {
    pluginSettingsOpener.current = open;
    return () => {
      if (pluginSettingsOpener.current === open) pluginSettingsOpener.current = null;
    };
  }, []);
  const openPluginSettings = React.useCallback(() => pluginSettingsOpener.current?.(), []);
  const [jobs, setJobs] = React.useState<SubmissionJob[]>([]),
    [ready, setReady] = React.useState(false),
    [sessionProviderId, setSessionProviderId] = React.useState<string | null>(null),
    [error, setError] = React.useState('');
  const [loginOpen, setLoginOpen] = React.useState(false);
  const [tokenOpen, setTokenOpen] = React.useState(false);
  const [profileReady, setProfileReady] = React.useState(false);
  const [profilePreview, setProfilePreview] = React.useState<
    import('../lib/submission/check-session').SessionProfilePreview | null
  >(null);
  const [timing, setTiming] = React.useState<SubmissionTiming>(immediateSubmission);
  const [intent, setIntent] = React.useState<{
      ids: string[];
      action: SubmissionAction;
      reviewedExportId?: string;
    } | null>(null),
    [preview, setPreview] = React.useState<SubmissionPreview[]>([]),
    [vehicleTypes, setVehicleTypes] = React.useState<
      Record<string, PlatformVehicleType>
    >({}),
    [categoryOverrides, setCategoryOverrides] = React.useState<
      Record<string, PlatformViolationType>
    >({}),
    [descriptionOverrides, setDescriptionOverrides] = React.useState<Record<string, string>>({}),
    [busy, setBusy] = React.useState(false);
  const submitInFlightRef = React.useRef(false);
  const [archiveJobs, setArchiveJobs] = React.useState<ManualArchiveJob[]>([]);
  const [archiveProgressDismissals, setArchiveProgressDismissals] = React.useState<ArchiveProgressDismissals>({});
  const archiveDismissalEpoch = React.useRef(0);
  const archives = React.useMemo(
    () => archiveTaskViews(jobs, archiveJobs),
    [jobs, archiveJobs],
  );
  const [version, setVersion] = React.useState(0);
  const [tokenWatch, setTokenWatch] = React.useState<TokenWatchState | null>(
    null,
  );
  const [archivePromptId, setArchivePromptId] = React.useState<string | null>(
    null,
  );
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  const shownArchivePrompts = React.useRef(new Set<string>());
  const archivePrompt = jobs.find(
    (job) =>
      job.id === archivePromptId &&
      job.archive?.state === 'awaiting_confirmation',
  );
  const signature = React.useRef<string | null>(null),
    shownAuth = React.useRef('');
  const refresh = React.useCallback(async () => {
    const dismissalEpoch = archiveDismissalEpoch.current;
    const data = await api('');
    setJobs(data.jobs);
    setTransportAvailable(data.transportAvailable !== false);
    if ('transportOnboarding' in data) setTransportOnboarding(data.transportOnboarding ?? null);
    setTransportTargets(data.transportTargets ?? {});
    setArchiveJobs(data.archiveJobs ?? []);
    if (dismissalEpoch === archiveDismissalEpoch.current)
      setArchiveProgressDismissals(data.archiveProgressDismissals ?? {});
    setReady(data.auth.ready);
    setSessionProviderId(data.auth.providerId ?? null);
    setProfileReady(Boolean(data.auth.profileReady));
    setProfilePreview(data.auth.profilePreview ?? null);
    if (data.tokenWatch) setTokenWatch(data.tokenWatch);
    const next = submissionHistoryRevision(data.jobs);
    if (signature.current !== next) {
      signature.current = next;
      setVersion((v) => v + 1);
    }
    const waiting = (data.jobs as SubmissionJob[])
      .filter((j) => j.state === 'auth_required' && data.transportTargets?.[j.id]?.status === 'ready')
      .map((j) => j.id)
      .join(',');
    if (data.transportAvailable !== false && waiting && waiting !== shownAuth.current) {
      shownAuth.current = waiting;
      setLoginOpen(true);
    }
    if (!waiting) shownAuth.current = '';
  }, []);
  React.useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        await refresh();
      } catch {
        /* Preserve explicit action errors, don't turn polling into notifications. */
      }
      if (!stopped) timer = setTimeout(() => void poll(), 2000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [refresh]);
  React.useEffect(() => {
    if (loginOpen || intent || archiveBusy || archivePrompt) return;
    const next = jobs.find(
      (job) =>
        job.archive?.state === 'awaiting_confirmation' &&
        !shownArchivePrompts.current.has(job.id),
    );
    if (next) {
      shownArchivePrompts.current.add(next.id);
      setArchivePromptId(next.id);
    }
  }, [jobs, loginOpen, intent, archiveBusy, archivePrompt]);
  async function decideArchive(command: 'archive' | 'keep_materials') {
    if (!archivePrompt || archiveBusy) return;
    setArchiveBusy(true);
    setError('');
    try {
      await api(`/${archivePrompt.id}/action`, { action: command, usage:usageIdentity(archivePrompt.caseId,'tasks') });
      await refresh();
      setArchivePromptId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '归档操作失败');
    } finally {
      setArchiveBusy(false);
    }
  }
  async function action(id: string, command: string, remoteId?: string) {
    setError('');
    try {
      await api(`/${id}/action`, {
        action: command,
        usage:usageIdentity('', 'tasks'),
        ...(remoteId ? { remoteId } : {}),
      });
      await refresh();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
      return false;
    }
  }
  async function submit() {
    if (!intent || busy || submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setBusy(true);
    setError('');
    try {
      const pending=intent;
      const scheduledAt = pending.action === 'submit' ? selectedSubmissionTime(timing) : undefined;
      const eventId = pending.ids.length === 1 ? pending.ids[0] : 'desktop';
      const identity = usageIdentity(eventId, pending.ids.length === 1 ? undefined : 'library');
      const measure = {source:identity?.source,trigger:scheduledAt?'scheduled' as const:'manual' as const,
        counts:{selected:pending.ids.length,category_overrides:Object.keys(categoryOverrides).length}};
      const enqueue=()=>api('', {
        caseIds: pending.ids,
        usage: identity,
        action: pending.action,
        reviewedExportId: pending.reviewedExportId,
        carType: vehicleTypes,
        categoryOverrides,
        scheduledAt,
        descriptionOverrides: Object.fromEntries(preview
          .filter(row => (categoryOverrides[row.caseId] ?? row.type) === 99 && descriptionOverrides[row.caseId] !== undefined)
          .map(row => [row.caseId, descriptionOverrides[row.caseId]])),
      });
      await measuredWorkflow('submission',pending.action==='submit'?'authorize':'sync',eventId,enqueue,
        measure,value=>({count:value.jobs.length}));
      if(pending.action==='submit'){
        for(const id of pending.ids)logUsage('submission_queued',id);
      }
      setIntent(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '加入任务失败');
    } finally {
      submitInFlightRef.current = false;
      setBusy(false);
    }
  }
  async function stopTokenWatch() {
    try {
      await api('/session/watch/stop', {usage:usageIdentity('desktop','tasks')});
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '停止监测失败');
    }
  }
  return (
    <Context.Provider
      value={{
        jobs,
        transportAvailable,
        transportPluginId: transportOnboarding?.pluginId ?? null,
        transportTarget: (jobId) =>
          transportTargets[jobId] ?? { pluginId: null, status: 'unavailable' },
        openPluginSettings,
        registerPluginSettingsOpener,
        archiveJobs,
        archiveProgressDismissals,
        dismissArchiveProgress: async (batchId, revision) => {
          archiveDismissalEpoch.current++;
          try {
            const data = await api('/archive/dismiss-progress', { batchId, revision });
            archiveDismissalEpoch.current++;
            setArchiveProgressDismissals(data.archiveProgressDismissals ?? {});
          } catch (error) {
            archiveDismissalEpoch.current++;
            throw error;
          }
        },
        archives,
        archiveAction: async (id, action) => {
          await api(`/archive/${id}/action`, { action });
          await refresh();
        },
        version,
        refresh,
        error,
        ready,
        sessionProviderId,
        request: (ids, action, reviewedExportId) => {
          setError('');
          setVehicleTypes({});
          setCategoryOverrides({});
          setDescriptionOverrides({});
          setTiming(immediateSubmission);
          setPreview([]);
          const eventId = ids.length === 1 ? ids[0] : 'desktop';
          const usage = usageIdentity(eventId,ids.length === 1 ? undefined : 'library');
          featureUsed('submission',action,eventId,{source:usage?.source,count:ids.length});
          setIntent({ ids, action, reviewedExportId });
          if (action === 'submit') {
            setBusy(true);
            void measuredWorkflow('submission','preview',eventId,()=>api('/preview', { caseIds:ids, usage, reviewedExportId }),
              {source:usage?.source,count:ids.length},value=>({count:value.preview?.length ?? 0}))
              .then((result) => {
                const rows = result.preview ?? [];
                setPreview(rows);
                setVehicleTypes(
                  Object.fromEntries(
                    rows.flatMap((row) => {
                      const suggestion = suggestPlatformVehicleType(row.plate);
                      return suggestion ? [[row.caseId, suggestion]] : [];
                    }),
                  ),
                );
              })
              .catch((e) =>
                setError(e instanceof Error ? e.message : '读取案件失败'),
              )
              .finally(() => setBusy(false));
          }
        },
        login: () => {
          featureUsed('login','view','desktop',{source:'tasks'});
          setTokenOpen(false);
          setError('');
          setLoginOpen(true);
        },
        viewToken: () => {
          featureUsed('login','token_view','desktop',{source:'tasks'});
          setLoginOpen(false); setTokenOpen(true);
        },
        logout: async () => {
          try {
            await api('/session', undefined, 'DELETE');
            await refresh();
          } catch {
            setError('清除登录信息失败，请重试。');
          }
        },
        action,
      }}
    >
      {children}
      <Dialog
        open={Boolean(archivePrompt)}
        onOpenChange={(open) => {
          if (!open && !archiveBusy) {
            for (const job of jobs)
              if (job.archive?.state === 'awaiting_confirmation')
                shownArchivePrompts.current.add(job.id);
            setArchivePromptId(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>审核未通过，要归档这条案件吗？</DialogTitle>
            <DialogDescription>
              {archivePrompt?.plate} ·{' '}
              {archivePrompt
                ? new Date(archivePrompt.eventTime).toLocaleString('zh-CN')
                : ''}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            归档保留提交视频、三张证据图、举报信息和回执，校验成功后清理导出副本及其中复制的整段原片。存储卡原片保留。若准备修改或重新举报，可以先保留原材料。
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              disabled={archiveBusy}
              onClick={() => {
                for (const job of jobs)
                  if (job.archive?.state === 'awaiting_confirmation')
                    shownArchivePrompts.current.add(job.id);
                setArchivePromptId(null);
              }}
            >
              稍后处理
            </Button>
            <Button
              variant="outline"
              disabled={archiveBusy}
              onClick={() => void decideArchive('keep_materials')}
            >
              保留原材料
            </Button>
            <Button
              disabled={archiveBusy}
              onClick={() => void decideArchive('archive')}
            >
              <Archive />
              归档并清理
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {tokenWatch?.state === 'found' ? (
        <output className="fixed bottom-4 right-4 z-50 block max-w-sm rounded-lg border bg-background p-4 shadow-lg">
          <p className="text-sm font-medium">已发现新的平台登录态</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {tokenWatch.message}
          </p>
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              onClick={() => {
                setError('');
                setLoginOpen(true);
              }}
            >
              查看并使用
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void stopTokenWatch()}
            >
              关闭提示
            </Button>
          </div>
        </output>
      ) : null}
      <Dialog
        open={Boolean(intent)}
        onOpenChange={(open) => {
          if (!open && !busy && intent) {
            featureUsed('submission','cancel',intent.ids.length===1?intent.ids[0]:'desktop',{
              count:intent.ids.length,outcome:'cancelled',
            });
            setIntent(null);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {intent?.action === 'sync' ? '同步审核状态' : '提交审核'}
            </DialogTitle>
            <DialogDescription>
              {intent?.action === 'sync'
                ? `查询所选 ${intent.ids.length} 个案件的最新平台状态。已关联回执直接查询；首次关联的案件共用一次完整列表查询。`
                : `将所选 ${intent?.ids.length ?? 0} 个已研判案件依次提交到已配置的线上平台。缺少导出材料时先自动生成，提交成功后自动同步平台编号和状态。`}
            </DialogDescription>
          </DialogHeader>
          {intent?.action === 'submit' ? (
            <div className="grid gap-3">
              <p className="text-xs text-muted-foreground">
                两字母加四位数字（如 VF 2359）或粤Z港澳牌预选港澳号牌（04），8 位大型新能源预选 06，警车按蓝牌（01）、挂车按黄牌（02）；普通号牌蓝/黄/黑底色仍请核对原图。
              </p>
              {preview.length > 1 ? (
                <Select
                  items={platformVehicleTypes}
                  value={null}
                  onValueChange={(value) => {
                    if (isPlatformVehicleType(value))
                      setVehicleTypes(
                        Object.fromEntries(
                          preview.map((row) => [row.caseId, value]),
                        ),
                      );
                  }}
                >
                  <SelectTrigger aria-label="统一设置车型">
                    <SelectValue placeholder="统一设置本批次车型…" />
                  </SelectTrigger>
                  <SelectContent>
                    {platformVehicleTypes.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                    {unverifiedPlatformVehicleTypes.length > 0 ? (
                      <>
                        <SelectSeparator />
                        {unverifiedPlatformVehicleTypes.map((label) => (
                          <SelectItem key={label} value={label} disabled>
                            {label} · 待核实编码
                          </SelectItem>
                        ))}
                      </>
                    ) : null}
                  </SelectContent>
                </Select>
              ) : null}
              <div className="max-h-72 overflow-y-auto divide-y rounded-md border">
                {preview.map((row) => {
                  const requiredVehicle = requiredPlatformVehicleType(row.plate);
                  const vehicleMismatch = Boolean(
                    requiredVehicle &&
                      vehicleTypes[row.caseId] &&
                      vehicleTypes[row.caseId] !== requiredVehicle.value,
                  );
                  return (
                  <div
                    key={row.caseId}
                    className="grid grid-cols-[minmax(0,1fr)_10rem] items-center gap-3 p-3"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">{row.plate}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.violationType}
                        {row.violationCode ? ` · ${row.violationCode}` : ''}
                      </p>
                      <p className="text-xs text-muted-foreground">提交位置：{row.location || '未填写'}</p>
                      {isBareHongKongPlate(row.plate) ? (
                        <p className="text-xs text-amber-700">
                          疑似香港号牌：请核对完整号码；若拍到车尾，核对黑字黄底
                        </p>
                      ) : null}
                      {vehicleMismatch && requiredVehicle ? (
                        <p className="text-xs text-amber-700">
                          {requiredVehicle.label}需选择对应平台车型（{requiredVehicle.value}）
                        </p>
                      ) : null}
                      {plateFormatHint(row.plate) ? (
                        <p className="text-xs text-amber-700">
                          疑似{plateFormatHint(row.plate)}
                          ，平台编码待核实，暂不能自动提交
                        </p>
                      ) : null}
                      {(categoryOverrides[row.caseId] ?? row.type) ===
                      undefined ? (
                        <p className="text-xs text-amber-700">
                          请按平台实际类别确认
                        </p>
                      ) : null}
                    </div>
                    <Select
                      items={platformVehicleTypes}
                      value={vehicleTypes[row.caseId] ?? null}
                      onValueChange={(value) => {
                        if (isPlatformVehicleType(value))
                          setVehicleTypes((previous) => ({
                            ...previous,
                            [row.caseId]: value,
                          }));
                      }}
                    >
                      <SelectTrigger
                        aria-label={`${row.plate} 车型`}
                        className="w-40"
                      >
                        <SelectValue placeholder="选择车型" />
                      </SelectTrigger>
                      <SelectContent>
                        {platformVehicleTypes.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                        {unverifiedPlatformVehicleTypes.length > 0 ? (
                          <>
                            <SelectSeparator />
                            {unverifiedPlatformVehicleTypes.map((label) => (
                              <SelectItem key={label} value={label} disabled>
                                {label} · 待核实编码
                              </SelectItem>
                            ))}
                          </>
                        ) : null}
                      </SelectContent>
                    </Select>
                    <Select
                      items={platformViolationTypes.map((item) => ({
                        value: String(item.value),
                        label: item.label,
                      }))}
                      value={
                        (categoryOverrides[row.caseId] ?? row.type) ===
                        undefined
                          ? null
                          : String(categoryOverrides[row.caseId] ?? row.type)
                      }
                      onValueChange={(value) => {
                        const category = Number(value);
                        if (isPlatformViolationType(category))
                          setCategoryOverrides((previous) => ({
                            ...previous,
                            [row.caseId]: category,
                          }));
                      }}
                    >
                      <SelectTrigger
                        aria-label={`${row.plate} 平台举报类别`}
                        className="col-span-2 w-full"
                      >
                        <SelectValue placeholder="选择平台举报类别" />
                      </SelectTrigger>
                      <SelectContent>
                        {platformViolationTypes.map((item) => (
                          <SelectItem
                            key={item.value}
                            value={String(item.value)}
                          >
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {(categoryOverrides[row.caseId] ?? row.type) === 99 ? (
                      <div className="col-span-2 min-w-0 space-y-2">
                        <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                          提交说明：{descriptionOverrides[row.caseId]?.trim() || defaultSubmissionDescription(row)}
                        </p>
                        <details className="space-y-2">
                          <summary className="cursor-pointer text-xs text-primary">编辑提交说明（选填）</summary>
                          <Textarea
                            aria-label={`${row.plate} 提交说明`}
                            value={descriptionOverrides[row.caseId] ?? defaultSubmissionDescription(row)}
                            onChange={event => setDescriptionOverrides(previous => ({ ...previous, [row.caseId]: event.target.value }))}
                            maxLength={MAX_SUBMISSION_DESCRIPTION_LENGTH}
                            rows={3}
                            disabled={busy}
                          />
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs text-muted-foreground">留空时使用默认说明。</p>
                            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDescriptionOverrides(previous => {
                              const next = { ...previous };
                              delete next[row.caseId];
                              return next;
                            })}>恢复默认说明</Button>
                          </div>
                        </details>
                      </div>
                    ) : null}
                  </div>
                  );
                })}
                {busy && !preview.length ? (
                  <TaskFeedback className="p-3" label="读取所选案件" />
                ) : null}
              </div>
            </div>
          ) : null}
          <form
            className="grid gap-3"
            action="/api/local/submission-queue"
            method="post"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}
          >
            {intent?.action === 'submit' && preview.length > 0 ? (
              <SubmissionScheduleFields
                deadline={preview.some((row) => !row.deadline) ? null : preview.map((row) => row.deadline!).sort()[0]}
                timing={timing}
                onChange={(next) => {
                  if (next.mode !== timing.mode)
                    featureUsed('submission','change',intent.ids.length===1?intent.ids[0]:'desktop',{
                      trigger:next.mode==='now'?'manual':'scheduled',count:intent.ids.length,
                    });
                  setTiming(next);setError('');
                }}
                disabled={busy}
              />
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              disabled={
                busy ||
                (intent?.action === 'submit' &&
                  (!preview.length ||
                    !preview.every(
                      (row) => {
                        const requiredVehicle = requiredPlatformVehicleType(row.plate);
                        return (
                          !plateFormatHint(row.plate) &&
                          isPlatformVehicleType(vehicleTypes[row.caseId]) &&
                          (!requiredVehicle ||
                            vehicleTypes[row.caseId] === requiredVehicle.value) &&
                          (row.type !== undefined ||
                            isPlatformViolationType(categoryOverrides[row.caseId]))
                        );
                      },
                    )))
              }
            >
              {busy
                ? '正在加入队列…'
                : intent?.action === 'sync'
                  ? '同步状态'
                  : timing.mode === 'now' ? '立即提交' : '预约提交'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      {loginOpen ? (
        <SubmissionLoginDialog
          open={loginOpen}
          onOpenChange={setLoginOpen}
          onUpdated={refresh}
          profileReady={profileReady}
          authReady={ready}
          profilePreview={profilePreview}
          waiting={jobs.some(
            (job) => job.state === 'auth_required' && transportTargets[job.id]?.status === 'ready',
          )}
          tokenWatch={tokenWatch}
          transportOnboarding={transportOnboarding}
          onViewToken={() => { setLoginOpen(false); setTokenOpen(true); }}
        />
      ) : null}
      {tokenOpen ? <SubmissionTokenViewer onClose={() => setTokenOpen(false)} /> : null}
    </Context.Provider>
  );
}
function SubmissionAuthRecovery({ job }: { job: SubmissionJob }) {
  const queue = useAutomaticSubmissions();
  const recovery = authRecoveryFor(queue.transportTarget(job.id));
  if (recovery.kind === 'login') {
    return (
      <Button variant="link" size="sm" onClick={queue.login}>
        更新登录
      </Button>
    );
  }
  return (
    <>
      <output className="text-xs text-muted-foreground">
        {authRecoveryMessage(recovery)}
      </output>
      <Button variant="link" size="sm" onClick={queue.openPluginSettings}>
        插件设置
      </Button>
    </>
  );
}
export function AutomaticCaseActions({
  caseId,
  submit,
  sync,
  disabled,
  beforeAction,
  showCompletedFeedback = true,
  hidePrimarySubmit = false,
  reviewedExportId,
  size = 'default',
}: {
  caseId: string;
  submit?: boolean;
  sync?: boolean;
  disabled?: boolean;
  beforeAction?: () => Promise<boolean>;
  showCompletedFeedback?: boolean;
  hidePrimarySubmit?: boolean;
  reviewedExportId?: string;
  size?: React.ComponentProps<typeof Button>['size'];
}) {
  const queue = useAutomaticSubmissions();
  const [busy, setBusy] = React.useState(false);
  const requestInFlightRef = React.useRef(false);
  const block = caseSubmissionBlock(queue.jobs, caseId);
  const job = block ?? queue.jobs.findLast((j) => j.caseId === caseId);
  const active =
    job &&
    [
      'queued',
      'preparing',
      'uploading',
      'submitting',
      'syncing',
      'auth_required',
    ].includes(job.state);
  async function request(action: SubmissionAction) {
    if (busy || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setBusy(true);
    try {
      if (beforeAction && !(await beforeAction())) return;
      queue.request([caseId], action, action === 'submit' ? reviewedExportId : undefined);
    } finally {
      requestInFlightRef.current = false;
      setBusy(false);
    }
  }
  const hasSubmitButton = Boolean(submit && !hidePrimarySubmit && queue.transportAvailable);
  const hasSyncButton = Boolean(sync && queue.transportAvailable);
  const hasFeedback = Boolean(job && (showCompletedFeedback || job.state !== 'succeeded'));
  const hasDisabledNotice = Boolean(!queue.transportAvailable && (submit || sync));
  const hasAuthLink = Boolean(queue.transportAvailable && job?.state === 'auth_required');
  const hasRetryLink = job?.state === 'failed';
  const hasUncertainLink = job?.state === 'uncertain';
  if (!hasSubmitButton && !hasSyncButton && !hasFeedback && !hasDisabledNotice && !hasAuthLink && !hasRetryLink && !hasUncertainLink) {
    return null;
  }
  return (
    <span className={`inline-flex flex-wrap items-center ${size === 'sm' ? 'gap-1.5' : 'gap-2'}`}>
      {hasSubmitButton ? (
        <Button
          size={size}
          disabled={disabled || busy || Boolean(active || block)}
          title={block ? (block.state === 'uncertain' ? '先核对原提交结果' : '本案已有提交记录') : undefined}
          onClick={() => void request('submit')}
        >
          <Send />
          {active && job?.action === 'submit' ? '提交中…' : '提交审核'}
        </Button>
      ) : null}
      {hasSyncButton ? (
        <Button
          size={size}
          variant="outline"
          disabled={disabled || busy || Boolean(active)}
          onClick={() => void request('sync')}
        >
          <RefreshCw />
          同步审核状态
        </Button>
      ) : null}
      {hasFeedback ? (
        <output
          className={`max-w-72 text-xs ${['failed', 'expired', 'uncertain'].includes(job!.state) ? 'text-destructive' : 'text-muted-foreground'}`}
        >
          {job!.message}
        </output>
      ) : null}
      {hasDisabledNotice ? <output className="text-xs text-muted-foreground">提交插件已停用</output> : null}
      {hasAuthLink ? <SubmissionAuthRecovery job={job!} /> : null}
      {hasRetryLink ? (
        <Button
          variant="link"
          size="sm"
          onClick={() => void queue.action(job!.id, 'retry')}
        >
          重试
        </Button>
      ) : null}
      {hasUncertainLink ? (
        <Button
          variant="link"
          size="sm"
          onClick={() => void queue.action(job!.id, 'sync')}
        >
          核对提交结果
        </Button>
      ) : null}
    </span>
  );
}
export function SubmissionTasks({ compact = false, initialFilter = 'all', initialQuery = '' }: {
  compact?: boolean;
  initialFilter?: TaskFilter;
  initialQuery?: string;
} = {}) {
  const queue = useAutomaticSubmissions();
  const [busy, setBusy] = React.useState(''),
    [lookup, setLookup] = React.useState<SubmissionJob | null>(null),
    [remoteId, setRemoteId] = React.useState(''),
    [confirmUnsubmitted, setConfirmUnsubmitted] = React.useState<SubmissionJob | null>(null);
  async function action(job: SubmissionJob, command: string, id?: string) {
    setBusy(job.id);
    try {
      return await queue.action(job.id, command, id);
    } finally {
      setBusy('');
    }
  }
  const lookupJob = lookup ? (queue.jobs.find(job => job.id === lookup.id) ?? lookup) : null;
  const submittedJob = lookupJob?.action === 'submit' ? lookupJob :
    queue.jobs.find(job => job.id === lookupJob?.reconciles && job.action === 'submit');
  const lookupWindow = lookupJob ? submissionWindowFor(lookupJob, submittedJob) : undefined;
  function openLookup(job: SubmissionJob) {
    const target = job.action === 'submit' ? queue.jobs.toReversed().find(candidate =>
      candidate.reconciles === job.id && candidate.action === 'sync' && candidate.state === 'failed') ?? job : job;
    featureUsed('tasks','match',target.caseId,{source:'tasks',commandId:target.id});
    setLookup(target);
    setRemoteId(target.remoteId ?? '');
    // Legacy failures have no saved candidate summary. Refresh them through the
    // ordinary read-only sync queue, with its existing account/session checks.
    if (target.action === 'sync' && target.state === 'failed' && !target.reportCandidates?.length)
      void action(target, 'sync');
  }
  async function associate(id: string) {
    if (lookupJob && await action(lookupJob, 'sync', id)) setLookup(null);
  }
  const [localError, setLocalError] = React.useState('');
  const rows = taskViews(queue.jobs, queue.archiveJobs);
  async function taskAction(row: TaskView, command: string) {
    setLocalError('');
    if (row.source !== 'manual-archive') {
      if (command === 'confirm_unsubmitted') {
        setConfirmUnsubmitted(row.job);
        return;
      }
      await action(row.job, command);
      return;
    }
    setBusy(row.key);
    try {
      await queue.archiveAction(row.job.id, command);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '操作失败');
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TaskCenterList
        compact={compact}
        initialFilter={initialFilter}
        initialQuery={initialQuery}
        rows={rows}
        ready={queue.ready}
        loading={queue.version === 0}
        busy={Boolean(busy)}
        error={localError || queue.error}
        onLogin={queue.login}
        onLogout={() => void queue.logout()}
        authAction={(job) => {
          const recovery = authRecoveryFor(queue.transportTarget(job.id));
          return recovery.kind === 'login'
            ? { label: '更新登录', run: queue.login }
            : { label: '插件设置', run: queue.openPluginSettings };
        }}
        onAction={(row, command) => void taskAction(row, command)}
        onLookup={openLookup}
      />
      <Dialog
        open={Boolean(lookup)}
        onOpenChange={(open) => {
          if (!open) setLookup(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{lookupJob?.reportCandidates?.length ? '选择对应的平台回执' : '查找平台回执'}</DialogTitle>
            <DialogDescription>
              {lookupJob?.reportCandidates?.length
                ? `${lookupJob.plate} 有多份相同违法时间和类别的记录。请按提交时间和位置选择，关联后会记住这份回执。`
                : '系统会先按车牌、违法时间和举报类型查找，再展示可选择的回执。'}
            </DialogDescription>
          </DialogHeader>
          {lookupWindow ? <p className="text-sm">本次举报发送时段：{new Date(lookupWindow.startedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} — {new Date(lookupWindow.finishedAt!).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</p> : null}
          {queue.error ? <p role="alert" className="text-sm text-destructive">{queue.error}</p> : null}
          {lookupJob?.action === 'sync' && ['queued', 'syncing'].includes(lookupJob.state) ?
            <TaskFeedback label="正在读取匹配回执" /> : null}
          {lookupJob?.state === 'auth_required'
            ? (() => {
                const recovery = authRecoveryFor(queue.transportTarget(lookupJob.id));
                if (recovery.kind === 'login') {
                  return (
                    <Button variant="outline" onClick={queue.login}>
                      更新登录后读取回执
                    </Button>
                  );
                }
                return (
                  <div className="flex flex-wrap items-center gap-2">
                    <output className="text-sm text-muted-foreground">
                      {authRecoveryMessage(recovery)}
                    </output>
                    <Button variant="outline" onClick={queue.openPluginSettings}>
                      插件设置
                    </Button>
                  </div>
                );
              })()
            : null}
          {lookupJob?.reportCandidates?.length ? <div aria-label="匹配的平台回执" className="grid max-h-[55vh] gap-3 overflow-y-auto">
            {lookupJob.reportCandidates.map(candidate => <section key={candidate.id} className="space-y-2 rounded-md border p-3 text-sm">
              <div className="space-y-1">
                <p className="flex justify-between gap-3 font-medium"><span>回执：{candidate.receipt ?? candidate.id}</span>
                  <span className="shrink-0">{candidate.status === 3 ? '审核通过' : candidate.status === 4 ? '审核未通过' : candidate.status === 0 ? '受理中' : '待核对状态'}</span></p>
                <p>平台提交时间：{candidate.reportedAt ?? '未返回'}</p>
                <p className="break-words">位置：{candidate.location ?? '未返回'}</p>
                {candidate.failureReason ? <p className="text-muted-foreground">审核说明：{candidate.failureReason}</p> : null}
              </div>
              <Button size="sm" variant="outline" disabled={Boolean(busy) || lookupJob.state !== 'failed'} onClick={() => void associate(candidate.id)}>关联这条回执</Button>
            </section>)}
            {lookupJob.reportCandidateCount && lookupJob.reportCandidateCount > lookupJob.reportCandidates.length ? <p className="text-xs text-muted-foreground">仅显示最近 {lookupJob.reportCandidates.length} 条；其他回执可手动填写编号。</p> : null}
          </div> : null}
          {lookupJob?.action === 'sync' && lookupJob.state === 'succeeded' ? <p className="text-sm">已关联回执：{lookupJob.receipt}</p> : null}
          {lookupJob?.action === 'sync' && lookupJob.state === 'failed' && !lookupJob.reportCandidates?.length ? <div className="space-y-2 text-sm">
            <output className="block">{lookupJob.message}</output>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={Boolean(busy)} onClick={() => void action(lookupJob, 'sync')}>重新查找回执</Button>
              {submittedJob?.state === 'uncertain' ? (
                <Button
                  variant="outline"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    setLookup(null);
                    setConfirmUnsubmitted(submittedJob);
                  }}
                >
                  确认平台未收到
                </Button>
              ) : null}
            </div>
          </div> : null}
          <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">已知详情编号（可选）</summary>
          <Input className="mt-2"
            aria-label="平台详情编号"
            inputMode="numeric"
            value={remoteId}
            onChange={(e) => setRemoteId(e.target.value)}
          />
          <Button
            className="mt-2"
            disabled={Boolean(busy) || !/^\d{1,24}$/.test(remoteId) || (lookupJob?.action === 'sync' && lookupJob.state !== 'failed')}
            onClick={() => void associate(remoteId)}
          >
            核对并同步
          </Button>
          </details>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(confirmUnsubmitted)}
        onOpenChange={(open) => {
          if (!open) setConfirmUnsubmitted(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确认平台未收到本次提交？</DialogTitle>
            <DialogDescription>
              {confirmUnsubmitted
                ? `请确认已在「核对提交结果」或微信小程序中核实平台没有 ${confirmUnsubmitted.plate}（${new Date(confirmUnsubmitted.eventTime).toLocaleString('zh-CN', { hour12: false })}）的对应记录。确认后将解除“待核对”锁定，你可手动点击「重试提交」（不会自动重新发送）。`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={Boolean(busy)} onClick={() => setConfirmUnsubmitted(null)}>
              取消
            </Button>
            <Button
              disabled={Boolean(busy) || !confirmUnsubmitted}
              onClick={async () => {
                if (!confirmUnsubmitted) return;
                const ok = await action(confirmUnsubmitted, 'confirm_unsubmitted');
                if (ok) setConfirmUnsubmitted(null);
              }}
            >
              确认未收到并解锁
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
