'use client';
import { logUsage } from '../lib/telemetry/client';
import * as React from 'react';
import {
  RefreshCw,
  FolderOpen,
  Copy,
  Check,
  ShieldCheck,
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
import { TaskFeedback } from './task-feedback';
import {
  SubmissionApiError,
  submissionApi as api,
  type TransportOnboardingInfo,
} from '../lib/submission/browser-api';
import type {
  SessionCheckResult,
  SessionProfilePreview,
} from '../lib/submission/check-session';
import type { TokenWatchState } from '../lib/submission/local-token-monitor';
import type { TransportOnboardingStep } from '../lib/plugins/contracts';
import { WechatAccessHelp } from './wechat-access-help';

const defaultSteps: TransportOnboardingStep[] = [
  {
    title: '在本台电脑登录微信客户端',
    detail: '进入对应小程序填报界面后再回到小程序首页，让登录态写入本机存储。',
  },
];

export function SubmissionLoginDialog({
  open,
  onOpenChange,
  onUpdated,
  profileReady,
  authReady = false,
  profilePreview = null,
  waiting,
  tokenWatch,
  transportOnboarding = null,
  onViewToken,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => Promise<void>;
  profileReady: boolean;
  authReady?: boolean;
  profilePreview?: SessionProfilePreview | null;
  waiting: boolean;
  tokenWatch: TokenWatchState | null;
  transportOnboarding?: TransportOnboardingInfo | null;
  onViewToken: () => void;
}) {
  const [credential, setCredential] = React.useState('');
  const [token, setToken] = React.useState('');
  const [check, setCheck] = React.useState<SessionCheckResult | null>(null);
  const [profileOverride, setHasProfile] = React.useState<boolean | null>(null);
  const hasProfile = profileOverride ?? profileReady;
  const [customProfilesRoot, setCustomProfilesRoot] = React.useState<string | null>(null);
  const [readLogs, setReadLogs] = React.useState<string[]>([]);
  const [copiedPathIndex, setCopiedPathIndex] = React.useState<number | null>(null);
  const [operation, setOperation] = React.useState('');
  const [startedAt, setStartedAt] = React.useState(0);
  const [error, setError] = React.useState('');
  const [errorCode, setErrorCode] = React.useState<string>();
  const controller = React.useRef<AbortController | null>(null);
  const generation = React.useRef(0);
  const busy = Boolean(operation);

  const onboarding = transportOnboarding?.onboarding ?? null;
  const prereqSteps = onboarding?.prereqSteps.length ? onboarding.prereqSteps : defaultSteps;
  const currentPlatform =
    typeof window !== 'undefined' ? window.evidenceDesktop?.platform : undefined;
  const pathHints = React.useMemo(() => {
    const hints = onboarding?.pathHints ?? [];
    if (!currentPlatform || (currentPlatform !== 'darwin' && currentPlatform !== 'win32'))
      return hints;
    return hints.filter((item) => item.platform === currentPlatform);
  }, [onboarding?.pathHints, currentPlatform]);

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
    (overrideRoot?: string, readOptions?: { resetRoot?: boolean }) =>
      run('local-check', async (signal) => {
        logUsage('feature_used', 'desktop', { source: 'tasks', action: 'login' });
        setCheck(null);
        setReadLogs([]);
        const resetRoot = Boolean(readOptions?.resetRoot);
        const rootArg = resetRoot ? undefined : (overrideRoot ?? customProfilesRoot ?? undefined);
        const data = await api(
          '/session/local-check',
          {
            autoSave: true,
            ...(resetRoot ? { resetProfilesRoot: true } : {}),
            ...(rootArg ? { profilesRoot: rootArg } : {}),
          },
          'POST',
          signal,
        );
        if (signal.aborted) return;
        const nextCheck = data.check ?? null;
        setCheck(nextCheck);
        setReadLogs(Array.isArray(data.logs) ? data.logs : []);
        if (data.check?.profileReady !== undefined) {
          setHasProfile(Boolean(data.check.profileReady));
        }
        setCustomProfilesRoot(data.profilesRoot ?? null);
        if (data.saved) {
          await onUpdated();
          onOpenChange(false);
        }
      }),
    [customProfilesRoot, onOpenChange, onUpdated, run],
  );

  const pickDirectory = async () => {
    const picker = window.evidenceDesktop?.chooseDirectory;
    if (!picker || busy) return;
    try {
      const picked = await picker('credentials');
      if (picked) {
        setCustomProfilesRoot(picked);
        await readLocal(picked);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '选择目录失败。');
    }
  };

  const copyPath = async (path: string, index: number) => {
    try {
      await navigator.clipboard.writeText(path);
      setCopiedPathIndex(index);
      setTimeout(() => setCopiedPathIndex((prev) => (prev === index ? null : prev)), 1800);
    } catch {
      /* Clipboard may be restricted. */
    }
  };

  const saveManual = () =>
    run('manual-save', async (signal) => {
      const session = credential.trim() ? JSON.parse(credential) : undefined;
      const data = session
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

  const completeFirstTimeProfile = () =>
    run('local-save', async (signal) => {
      const session = JSON.parse(credential);
      const data = await api('/session', { session, useLocalToken: true }, 'POST', signal);
      if (signal.aborted) return;
      setCheck(data.check ?? null);
      if (data.ok === false) {
        setError(data.localReadProblem ?? data.check?.message ?? '保存失败');
        return;
      }
      await onUpdated();
      onOpenChange(false);
    });

  const logout = () =>
    run('logout', async (signal) => {
      await api('/session', undefined, 'DELETE', signal);
      if (signal.aborted) return;
      setCheck(null);
      setHasProfile(false);
      await onUpdated();
    });

  const needsManualProfileAfterLocalToken =
    check?.status === 'valid' && !hasProfile && !check.autoProfileReady;

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) onOpenChange(value);
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-x-hidden overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {transportOnboarding?.displayName
              ? `${transportOnboarding.displayName}登录`
              : '平台提交登录'}
          </DialogTitle>
          <DialogDescription>
            读取一次后有效登录态将保存于本机，失效前无需重复读取。
          </DialogDescription>
        </DialogHeader>

        {authReady ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/5 px-3 py-2 text-xs">
            <div className="flex min-w-0 items-center gap-2">
              <ShieldCheck className="size-4 shrink-0 text-emerald-600" />
              <div className="min-w-0">
                <p className="font-medium text-foreground">当前登录态有效</p>
                {profilePreview ? (
                  <p className="truncate text-muted-foreground">
                    {profilePreview.nameMasked} · {profilePreview.mobileMasked}
                  </p>
                ) : null}
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void logout()}
            >
              退出登录
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={busy}
            onClick={() => void readLocal()}
            className="min-w-0 flex-1"
          >
            <RefreshCw className={operation === 'local-check' ? 'animate-spin' : undefined} />
            {waiting ? '从微信读取并继续' : '从本机微信读取'}
          </Button>
          {canPickDirectory ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void pickDirectory()}
            >
              <FolderOpen />
              选择目录…
            </Button>
          ) : null}
        </div>

        {customProfilesRoot ? (
          <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 truncate" title={customProfilesRoot}>
              当前目录：{customProfilesRoot}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => void readLocal(undefined, { resetRoot: true })}
            >
              恢复默认
            </Button>
          </div>
        ) : null}

        {operation ? (
          <TaskFeedback
            label={
              operation === 'local-check'
                ? '正在读取微信凭据并验证…'
                : operation === 'logout'
                  ? '正在清除登录态…'
                  : '正在保存登录态…'
            }
            startedAt={startedAt}
          />
        ) : check && check.status !== 'valid' ? (
          <div className="min-w-0 space-y-2">
            <TaskFeedback
              state="error"
              label={check.status === 'expired' ? '登录态已失效' : '未读取到有效登录态'}
              detail={check.message}
            />
            {readLogs.length > 0 ? (
              <details className="min-w-0 max-w-full overflow-hidden rounded-md border px-3 py-2 text-xs text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">
                  查看扫描诊断摘要（已脱敏）
                </summary>
                <ul className="mt-2 space-y-1 font-mono text-[11px] leading-relaxed">
                  {readLogs.map((line, idx) => (
                    <li key={idx} className="break-all">
                      {line}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}

        {needsManualProfileAfterLocalToken ? (
          <div className="space-y-2 rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">
              已取得有效 token，首次使用请粘贴一次完整登录响应 JSON 以补充举报人资料：
            </p>
            <Textarea
              id="submission-session-first"
              value={credential}
              disabled={busy}
              onChange={(e) => setCredential(e.target.value)}
              className="h-24 font-mono text-xs"
              placeholder="粘贴完整登录响应 JSON"
            />
            <Button
              type="button"
              size="sm"
              disabled={busy || !credential.trim()}
              onClick={() => void completeFirstTimeProfile()}
            >
              保存并启用
            </Button>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <WechatAccessHelp
          code={errorCode ?? (!check ? tokenWatch?.problem?.code : undefined)}
          busy={busy}
          onRetry={() => void readLocal()}
        />

        <details className="min-w-0 max-w-full overflow-hidden rounded-md border px-3 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">
            未读到？查看操作步骤与微信目录
          </summary>
          <div className="mt-2 min-w-0 space-y-2">
            <ol className="list-decimal space-y-1 pl-4 leading-relaxed">
              {prereqSteps.map((item, idx) => (
                <li key={idx} className="break-words">
                  <span className="font-medium text-foreground">{item.title}：</span>
                  {item.detail}
                </li>
              ))}
            </ol>
            {pathHints.map((hint, idx) => (
              <div key={idx} className="flex min-w-0 items-start gap-2">
                <code className="min-w-0 flex-1 break-all whitespace-normal rounded bg-muted px-2 py-1 font-mono text-[11px] leading-relaxed">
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
            ))}
          </div>
        </details>

        <details className="min-w-0 max-w-full overflow-hidden rounded-md border px-3 py-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">
            手动输入 Token / JSON
          </summary>
          <div className="mt-2 space-y-2">
            <Input
              id="submission-token"
              type="password"
              autoComplete="off"
              value={token}
              disabled={busy}
              placeholder="32 位十六进制 token"
              onChange={(e) => setToken(e.target.value)}
            />
            {!hasProfile || credential ? (
              <Textarea
                id="submission-session"
                value={credential}
                disabled={busy}
                onChange={(e) => setCredential(e.target.value)}
                className="h-24 font-mono text-xs"
                placeholder="完整登录响应 JSON（首次需填写）"
              />
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="px-0 text-xs"
                onClick={() => setCredential('{')}
              >
                粘贴完整登录响应 JSON 更新资料
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={busy || (!token.trim() && !credential.trim())}
              onClick={() => void saveManual()}
            >
              验证并保存
            </Button>
          </div>
        </details>

        <div className="flex items-center justify-between border-t pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onViewToken}
          >
            查看 token
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
