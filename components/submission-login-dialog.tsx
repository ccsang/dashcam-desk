'use client';
import { logUsage } from '../lib/telemetry/client';
import * as React from 'react';
import {
  RefreshCw,
  KeyRound,
  Monitor,
  ChevronDown,
  FolderOpen,
  Copy,
  Check,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { TaskFeedback } from './task-feedback';
import {
  SubmissionApiError,
  submissionApi as api,
  type TransportOnboardingInfo,
} from '../lib/submission/browser-api';
import type { SessionCheckResult } from '../lib/submission/check-session';
import type { TokenWatchState } from '../lib/submission/local-token-monitor';
import type { TransportOnboardingStep } from '../lib/plugins/contracts';
import { WechatAccessHelp } from './wechat-access-help';

type Mode = 'local' | 'manual';
type WizardStep = 1 | 2 | 3;

const defaultSteps: TransportOnboardingStep[] = [
  {
    title: '在本台电脑登录对应客户端',
    detail: '确认当前电脑的桌面客户端已登录目标提交账号（仅手机端登录的会话无法被桌面客户端读取）。',
  },
  {
    title: '进入业务填报页并让数据落盘',
    detail: '打开提交平台页面并进入表单填写界面以写入新登录态，随后返回首页或退出小窗让本地存储落盘。',
  },
];

export function SubmissionLoginDialog({
  open,
  onOpenChange,
  onUpdated,
  profileReady,
  waiting,
  tokenWatch,
  transportOnboarding = null,
  onViewToken,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => Promise<void>;
  profileReady: boolean;
  waiting: boolean;
  tokenWatch: TokenWatchState | null;
  transportOnboarding?: TransportOnboardingInfo | null;
  onViewToken: () => void;
}) {
  const [mode, setMode] = React.useState<Mode>('local');
  const [step, setStep] = React.useState<WizardStep>(profileReady ? 2 : 1);
  const [credential, setCredential] = React.useState('');
  const [token, setToken] = React.useState('');
  const [check, setCheck] = React.useState<SessionCheckResult | null>(null);
  const [profileOverride, setHasProfile] = React.useState<boolean | null>(null);
  const hasProfile = profileOverride ?? profileReady;
  const [sourcePath, setSourcePath] = React.useState<string | null>(null);
  const [scanLogs, setScanLogs] = React.useState<string[]>([]);
  const [customProfilesRoot, setCustomProfilesRoot] = React.useState<string | null>(null);
  const [copiedPathIndex, setCopiedPathIndex] = React.useState<number | null>(null);
  const [operation, setOperation] = React.useState('');
  const [startedAt, setStartedAt] = React.useState(0);
  const [error, setError] = React.useState('');
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [errorCode, setErrorCode] = React.useState<string>();
  const controller = React.useRef<AbortController | null>(null);
  const generation = React.useRef(0);
  const saving = operation === 'local-save' || operation === 'manual-save';

  const onboarding = transportOnboarding?.onboarding ?? null;
  const prereqSteps = onboarding?.prereqSteps.length ? onboarding.prereqSteps : defaultSteps;
  const pathHints = React.useMemo(() => {
    const hints = onboarding?.pathHints ?? [];
    const currentPlatform = typeof window !== 'undefined' ? window.evidenceDesktop?.platform : undefined;
    if (!currentPlatform || (currentPlatform !== 'darwin' && currentPlatform !== 'win32')) return hints;
    return [...hints].sort((a, b) => (a.platform === currentPlatform ? -1 : b.platform === currentPlatform ? 1 : 0));
  }, [onboarding?.pathHints]);

  const currentPlatform = typeof window !== 'undefined' ? window.evidenceDesktop?.platform : undefined;
  const canPickDirectory = Boolean(
    typeof window !== 'undefined' &&
      window.evidenceDesktop?.chooseDirectory &&
      (onboarding?.supportsDirectoryPick ?? true),
  );

  const run = React.useCallback(
    async (name: string, action: (signal: AbortSignal) => Promise<void>) => {
      controller.current?.abort();
      const current = ++generation.current;
      const abort = new AbortController();
      controller.current = abort;
      setOperation(name);
      setStartedAt(Date.now());
      setError('');
      setErrorCode(undefined);
      try {
        await action(abort.signal);
      } catch (e) {
        if (current === generation.current && !abort.signal.aborted) {
          setErrorCode(e instanceof SubmissionApiError ? e.code : undefined);
          setError(
            e instanceof SyntaxError
              ? '请粘贴完整登录响应 JSON。'
              : e instanceof Error
                ? e.message
                : '操作失败，请重试。',
          );
        }
      } finally {
        if (current === generation.current) {
          setOperation('');
          controller.current = null;
        }
      }
    },
    [],
  );

  const readLocal = React.useCallback(
    (overrideRoot?: string) =>
      run('local-check', async (signal) => {
        logUsage('feature_used', 'desktop', { source: 'tasks', action: 'login' });
        setCheck(null);
        const rootArg = overrideRoot ?? customProfilesRoot ?? undefined;
        const data = await api(
          '/session/local-check',
          rootArg ? { profilesRoot: rootArg } : {},
          'POST',
          signal,
        );
        if (signal.aborted) return;
        const nextCheck = data.check ?? null;
        setCheck(nextCheck);
        if (data.check?.profileReady !== undefined) {
          setHasProfile(Boolean(data.check.profileReady));
        }
        setSourcePath(data.sourcePath ?? null);
        setScanLogs(data.logs ?? []);
        if (data.profilesRoot) setCustomProfilesRoot(data.profilesRoot);
        if (nextCheck?.status === 'valid') {
          setStep(3);
        }
      }),
    [customProfilesRoot, run],
  );

  const autoStartedRef = React.useRef(false);
  React.useEffect(() => {
    if (!open) {
      autoStartedRef.current = false;
      return;
    }
    if (mode === 'local' && profileReady && !autoStartedRef.current) {
      autoStartedRef.current = true;
      setStep(2);
      const timer = setTimeout(() => {
        void readLocal();
      }, 0);
      return () => clearTimeout(timer);
    }
    if (!profileReady && !autoStartedRef.current) {
      autoStartedRef.current = true;
      setStep(1);
    }
  }, [open, mode, profileReady, readLocal]);

  const cancelCurrent = React.useCallback(() => {
    generation.current++;
    controller.current?.abort();
  }, []);
  React.useEffect(() => cancelCurrent, [cancelCurrent]);

  const changeMode = (value: unknown) => {
    if (saving) return;
    generation.current++;
    controller.current?.abort();
    setOperation('');
    setCheck(null);
    setError('');
    setErrorCode(undefined);
    setCredential('');
    setToken('');
    setMode(value === 'manual' ? 'manual' : 'local');
  };

  const pickDirectory = async () => {
    const picker = window.evidenceDesktop?.chooseDirectory;
    if (!picker || Boolean(operation)) return;
    try {
      const picked = await picker('credentials');
      if (picked) {
        setCustomProfilesRoot(picked);
        setStep(2);
        await readLocal(picked);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '选择凭据目录失败。');
    }
  };

  const copyPath = async (path: string, index: number) => {
    try {
      await navigator.clipboard.writeText(path);
      setCopiedPathIndex(index);
      setTimeout(() => setCopiedPathIndex((prev) => (prev === index ? null : prev)), 1800);
    } catch {
      /* Clipboard may be restricted in headless contexts. */
    }
  };

  const save = () =>
    run(mode === 'local' ? 'local-save' : 'manual-save', async (signal) => {
      const session = credential.trim() ? JSON.parse(credential) : undefined;
      const rootPayload = customProfilesRoot ? { profilesRoot: customProfilesRoot } : {};
      const data =
        mode === 'local'
          ? session
            ? await api('/session', { session, useLocalToken: true }, 'POST', signal)
            : await api(
                '/session/token',
                { source: 'local', useDiscoveredProfile: true, ...rootPayload },
                'POST',
                signal,
              )
          : session
            ? await api(
                '/session',
                { session, ...(token.trim() ? { token: token.trim() } : {}) },
                'POST',
                signal,
              )
            : await api('/session/token', { token: token.trim() }, 'POST', signal);
      if (signal.aborted) return;
      setCheck(data.check ?? null);
      if (data.ok === false) {
        setHasProfile(Boolean(data.profileSaved));
        setCredential('');
        setError(data.localReadProblem ?? data.check?.message ?? '登录态未通过验证。');
        setErrorCode(data.localReadError?.code);
        await onUpdated();
        return;
      }
      await onUpdated();
      onOpenChange(false);
    });

  const checkManual = () =>
    run('manual-check', async (signal) => {
      setCheck(null);
      const data = await api(
        '/session/check',
        {
          ...(credential.trim() ? { session: JSON.parse(credential) } : {}),
          ...(token.trim() ? { token: token.trim() } : {}),
        },
        'POST',
        signal,
      );
      if (!signal.aborted) setCheck(data.check ?? null);
    });

  const watch = (command: 'start' | 'stop' | 'clear') =>
    run('watch', async (signal) => {
      await api(
        command === 'clear' ? '/session/local-clear' : `/session/watch/${command}`,
        {},
        'POST',
        signal,
      );
      if (signal.aborted) return;
      setConfirmClear(false);
      if (command === 'clear') {
        setCheck(null);
        setScanLogs([]);
      }
      await onUpdated();
    });

  const operationLabel =
    operation === 'local-check'
      ? '正在扫描本机凭据并联网校验'
      : operation === 'manual-check'
        ? '正在验证手动登录态'
        : saving
          ? '正在保存并启用登录态'
          : '更新监测状态';

  const canConfirmLocal =
    check?.status === 'valid' &&
    Boolean(hasProfile || check.autoProfileReady || credential.trim());

  const profileInput = (
    <label className="grid gap-2 text-sm" htmlFor="submission-session">
      完整登录响应 JSON
      <Textarea
        id="submission-session"
        value={credential}
        disabled={Boolean(operation)}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          setCredential(e.target.value);
          if (mode === 'manual') setCheck(null);
          setError('');
          setErrorCode(undefined);
        }}
        className="h-28 font-mono text-xs"
        placeholder="粘贴完整登录响应 JSON"
      />
    </label>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!saving) onOpenChange(value);
      }}
    >
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>
          {transportOnboarding?.displayName
            ? `${transportOnboarding.displayName} · 账号与凭据向导`
            : '平台提交登录'}
        </DialogTitle>
        <DialogDescription>
          {onboarding
            ? '按以下步骤在本地只读提取并校验登录凭据，数据仅留存本机。'
            : '通过已安装提交插件读取本机登录态，或手动更新 token。'}
        </DialogDescription>

        <Tabs value={mode} onValueChange={changeMode}>
          <TabsList className="w-full">
            <TabsTrigger value="local" disabled={saving}>
              <Monitor />
              插件读取向导
            </TabsTrigger>
            <TabsTrigger value="manual" disabled={saving}>
              <KeyRound />
              手动输入 token
            </TabsTrigger>
          </TabsList>

          <TabsContent value="local" className="space-y-4 pt-3">
            {/* 3 步导航条 */}
            <nav aria-label="凭据引导步骤" className="grid grid-cols-3 gap-2">
              {(
                [
                  [1, '准备工作'],
                  [2, '读取本机凭据'],
                  [3, '校验与确认'],
                ] as const
              ).map(([idx, label]) => {
                const active = step === idx;
                const done =
                  (idx === 1 && step > 1) ||
                  (idx === 2 && check?.status === 'valid') ||
                  (idx === 3 && check?.status === 'valid' && step === 3);
                const disabled = idx === 3 && check?.status !== 'valid';
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={disabled || saving}
                    onClick={() => setStep(idx)}
                    aria-current={active ? 'step' : undefined}
                    className={`flex items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${
                      active
                        ? 'border-primary bg-primary/5 font-medium text-foreground'
                        : done
                          ? 'border-emerald-500/40 bg-emerald-500/5 text-foreground'
                          : 'border-border text-muted-foreground'
                    } disabled:cursor-not-allowed disabled:opacity-45`}
                  >
                    <span
                      className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                        active
                          ? 'bg-primary text-primary-foreground'
                          : done
                            ? 'bg-emerald-600 text-white'
                            : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {done && !active ? <Check className="size-3" /> : idx}
                    </span>
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </nav>

            {step === 1 ? (
              <div className="space-y-3">
                <div className="rounded-lg border bg-card p-3.5">
                  <p className="mb-3 text-sm font-medium">
                    {onboarding?.prereqTitle ?? '第 1 步：触发本机客户端登录态'}
                  </p>
                  <ol className="space-y-2.5">
                    {prereqSteps.map((item, idx) => (
                      <li key={idx} className="flex gap-2.5 text-sm">
                        <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 space-y-0.5">
                          <div className="font-medium text-foreground">{item.title}</div>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {item.detail}
                            {item.emphasis ? (
                              <span className="ml-1 font-medium text-foreground">{item.emphasis}</span>
                            ) : null}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>

                {onboarding?.prereqWarnings?.length ? (
                  <div className="space-y-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="size-3.5 shrink-0" />
                      <span>重要避坑提醒</span>
                    </div>
                    <ul className="list-disc space-y-1 pl-4 leading-relaxed">
                      {onboarding.prereqWarnings.map((warn, idx) => (
                        <li key={idx}>{warn}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="flex justify-end">
                  <Button
                    type="button"
                    disabled={Boolean(operation)}
                    onClick={() => {
                      setStep(2);
                      void readLocal();
                    }}
                  >
                    我已完成，读取本机凭据
                    <ArrowRight className="size-4" />
                  </Button>
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="space-y-3">
                <div className="rounded-lg border bg-card p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(operation)}
                      onClick={() => void readLocal()}
                    >
                      <RefreshCw className={operation === 'local-check' ? 'animate-spin' : undefined} />
                      自动读取微信目录
                    </Button>
                    {canPickDirectory ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(operation)}
                        onClick={() => void pickDirectory()}
                      >
                        <FolderOpen />
                        选择文件夹…
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(operation)}
                      onClick={() => setStep(1)}
                      className="ml-auto text-xs"
                    >
                      <ArrowLeft className="size-3.5" />
                      回看第 1 步指引
                    </Button>
                  </div>

                  {customProfilesRoot ? (
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      当前自定义目录：{customProfilesRoot}
                    </p>
                  ) : null}

                  {operation ? (
                    <TaskFeedback label={operationLabel} startedAt={startedAt} />
                  ) : check ? (
                    <div className="space-y-2">
                      <TaskFeedback
                        state={check.status === 'valid' ? 'success' : 'error'}
                        label={
                          check.status === 'valid'
                            ? '本机登录态有效'
                            : check.status === 'expired'
                              ? '本机登录态已失效'
                              : '尚未取得有效登录态'
                        }
                        detail={check.status === 'valid' ? undefined : check.message}
                      />
                      {check.status === 'valid' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setStep(3)}
                        >
                          查看并确认账号资料
                          <ArrowRight className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>
                  ) : !error ? (
                    <p className="text-xs text-muted-foreground">
                      仅在本机以只读方式扫描登录存储文件，绝不上传或修改微信目录。
                    </p>
                  ) : null}
                </div>

                {pathHints.length ? (
                  <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">常见微信数据目录（仅只读，不上传）</span>
                      <span className="text-muted-foreground">选上层目录也可自动向下查找</span>
                    </div>
                    <div className="space-y-1.5">
                      {pathHints.map((hint, idx) => {
                        const isHere = currentPlatform === hint.platform;
                        return (
                          <div
                            key={`${hint.platform}-${idx}`}
                            className={`space-y-1 rounded-md border p-2 ${
                              isHere ? 'border-primary/40 bg-primary/5' : 'bg-background'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium">
                                {hint.label}
                                {isHere ? (
                                  <span className="ml-1.5 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
                                    当前系统
                                  </span>
                                ) : null}
                              </span>
                              {hint.pasteShortcut ? (
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  跳转快捷键: {hint.pasteShortcut}
                                </span>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded bg-muted px-2 py-1 font-mono text-[11px]">
                                {hint.path}
                              </code>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 shrink-0 px-2 text-xs"
                                onClick={() => void copyPath(hint.path, idx)}
                              >
                                {copiedPathIndex === idx ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                {copiedPathIndex === idx ? '已复制' : '复制'}
                              </Button>
                            </div>
                            {hint.note ? (
                              <p className="text-[11px] text-muted-foreground">{hint.note}</p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {scanLogs.length ? (
                  <details className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
                    <summary className="cursor-pointer font-medium text-foreground">
                      查看扫描明细（{scanLogs.length} 条）
                    </summary>
                    <div className="mt-2 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[11px]">
                      {scanLogs.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                  </details>
                ) : null}

                <details className="space-y-3 text-xs text-muted-foreground">
                  <summary className="flex cursor-pointer items-center gap-1">
                    登录维护（后台自动监测 / 清除旧缓存）
                    <ChevronDown className="size-3" />
                  </summary>
                  <div className="space-y-2 pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(operation)}
                      onClick={() =>
                        void watch(tokenWatch?.state === 'watching' ? 'stop' : 'start')
                      }
                    >
                      {tokenWatch?.state === 'watching' ? '停止监测' : '监测新登录态'}
                    </Button>
                    {tokenWatch?.state === 'watching' ? (
                      <TaskFeedback
                        label="等待客户端写入新登录态"
                        detail="可关闭此窗口，监测继续进行。"
                      />
                    ) : null}
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={Boolean(operation)}
                        onClick={() => setConfirmClear(true)}
                      >
                        清除旧本地凭据缓存
                      </Button>
                    </div>
                    {confirmClear ? (
                      <div className="space-y-2 rounded-md border p-3">
                        <p>请先退出微信桌面客户端。将仅清理该提交插件匹配的旧登录记录，随后开启监测。</p>
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={Boolean(operation)}
                            onClick={() => void watch('clear')}
                          >
                            确认清除
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmClear(false)}
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </details>
              </div>
            ) : null}

            {step === 3 ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/5 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                    <ShieldCheck className="size-4 shrink-0" />
                    <span>{check?.message || '登录态校验通过'}</span>
                  </div>
                  {sourcePath ? (
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      凭据目录：{sourcePath}
                    </p>
                  ) : null}
                  {check?.profilePreview ? (
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-md border bg-background/80 p-2.5 text-xs">
                      <div>
                        <dt className="text-muted-foreground">举报人姓名</dt>
                        <dd className="font-mono font-medium">{check.profilePreview.nameMasked}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">手机号码</dt>
                        <dd className="font-mono font-medium">{check.profilePreview.mobileMasked}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">证件号</dt>
                        <dd className="font-mono font-medium">{check.profilePreview.idCardMasked}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">实名认证</dt>
                        <dd className="font-medium">
                          {check.profilePreview.isRealName === 1 ? '已实名' : '未实名'}
                        </dd>
                      </div>
                    </dl>
                  ) : null}
                </div>

                {!hasProfile && !check?.autoProfileReady ? (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      当前记录仅包含 token，未包含账号资料；请粘贴完整登录响应 JSON 以完成首次启用：
                    </p>
                    {profileInput}
                  </div>
                ) : (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">
                      {hasProfile && !check?.autoProfileReady
                        ? '更换账号 / 粘贴完整登录响应 JSON'
                        : '手动覆写完整登录响应 JSON（可选）'}
                    </summary>
                    <div className="pt-2">{profileInput}</div>
                  </details>
                )}

                {onboarding?.postSuccessTips?.length ? (
                  <div className="space-y-1 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
                    <div className="font-medium text-foreground">使用提醒</div>
                    <ul className="list-disc space-y-1 pl-4">
                      {onboarding.postSuccessTips.map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="flex items-center justify-between">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={Boolean(operation)}
                    onClick={() => setStep(2)}
                  >
                    <ArrowLeft className="size-3.5" />
                    返回重新读取
                  </Button>
                </div>
              </div>
            ) : null}
          </TabsContent>

          <TabsContent value="manual" className="space-y-4 pt-3">
            <label className="grid gap-2 text-sm" htmlFor="submission-token">
              新的 token
              <Input
                id="submission-token"
                type="password"
                autoComplete="off"
                value={token}
                disabled={Boolean(operation)}
                placeholder="32 位十六进制 token"
                onChange={(e) => {
                  setToken(e.target.value);
                  setCheck(null);
                  setError('');
                  setErrorCode(undefined);
                }}
              />
            </label>
            {!hasProfile ? (
              profileInput
            ) : (
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  粘贴完整登录响应 / 更新资料
                </summary>
                <div className="pt-2">{profileInput}</div>
              </details>
            )}
            <p className="text-xs text-muted-foreground">
              只使用本页填写的登录态。请与已保存的举报人资料保持同一账号。
            </p>
            {operation ? (
              <TaskFeedback label={operationLabel} startedAt={startedAt} />
            ) : check ? (
              <TaskFeedback
                state={check.status === 'valid' ? 'success' : 'error'}
                label={check.status === 'valid' ? '手动登录态有效' : check.message}
              />
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(operation) || (!token.trim() && !credential.trim())}
              onClick={() => void checkManual()}
            >
              检查有效性
            </Button>
          </TabsContent>
        </Tabs>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {mode === 'local' ? (
          <WechatAccessHelp
            code={errorCode ?? (!check ? tokenWatch?.problem?.code : undefined)}
            busy={Boolean(operation)}
            onRetry={() => void readLocal()}
          />
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={onViewToken}
            className="mr-auto"
          >
            查看 token
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={
              Boolean(operation) ||
              (mode === 'local'
                ? !canConfirmLocal
                : (!token.trim() && !credential.trim()) ||
                  (!hasProfile && !credential.trim()))
            }
            onClick={() => void save()}
          >
            {saving
              ? '保存中…'
              : waiting
                ? '使用并继续任务'
                : mode === 'local'
                  ? '保存并启用'
                  : '更新登录态'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
