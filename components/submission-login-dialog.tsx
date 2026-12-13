'use client';
import {logUsage} from '../lib/telemetry/client';
import * as React from 'react';
import { RefreshCw, KeyRound, Monitor, ChevronDown } from 'lucide-react';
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
import { SubmissionApiError, submissionApi as api } from '../lib/submission/browser-api';
import type { SessionCheckResult } from '../lib/submission/check-session';
import type { TokenWatchState } from '../lib/submission/local-token-monitor';
import { WechatAccessHelp } from './wechat-access-help';

type Mode = 'local' | 'manual';
export function SubmissionLoginDialog({
  open,
  onOpenChange,
  onUpdated,
  profileReady,
  waiting,
  tokenWatch,
  onViewToken,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => Promise<void>;
  profileReady: boolean;
  waiting: boolean;
  tokenWatch: TokenWatchState | null;
  onViewToken: () => void;
}) {
  const [mode, setMode] = React.useState<Mode>('local');
  const [credential, setCredential] = React.useState(''),
    [token, setToken] = React.useState('');
  const [check, setCheck] = React.useState<SessionCheckResult | null>(null);
  const [profileOverride, setHasProfile] = React.useState<boolean | null>(null);
  const hasProfile = profileOverride ?? profileReady;
  const [operation, setOperation] = React.useState(''),
    [startedAt, setStartedAt] = React.useState(0),
    [error, setError] = React.useState('');
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [errorCode, setErrorCode] = React.useState<string>();
  const controller = React.useRef<AbortController | null>(null),
    generation = React.useRef(0);
  const saving = operation === 'local-save' || operation === 'manual-save';
  const run = React.useCallback(
    async (name: string, action: (signal: AbortSignal) => Promise<void>) => {
      controller.current?.abort();
      const current = ++generation.current,
        abort = new AbortController();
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
    () =>
      run('local-check', async (signal) => {
        logUsage('feature_used','desktop',{source:'tasks',action:'login'});
        setCheck(null);
        const data = await api('/session/local-check', {}, 'POST', signal);
        if (signal.aborted) return;
        setCheck(data.check ?? null);
        setHasProfile(Boolean(data.check?.profileReady));
      }),
    [run],
  );
  React.useEffect(() => {
    const timer = setTimeout(() => {
      if (open && mode === 'local') void readLocal();
    }, 0);
    return () => clearTimeout(timer);
  }, [open, mode, readLocal]);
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
  const save = () =>
    run(mode === 'local' ? 'local-save' : 'manual-save', async (signal) => {
      const session = credential.trim() ? JSON.parse(credential) : undefined;
      const data =
        mode === 'local'
          ? session
            ? await api(
                '/session',
                { session, useLocalToken: true },
                'POST',
                signal,
              )
            : await api('/session/token', { source: 'local' }, 'POST', signal)
          : session
            ? await api(
                '/session',
                { session, ...(token.trim() ? { token: token.trim() } : {}) },
                'POST',
                signal,
              )
            : await api(
                '/session/token',
                { token: token.trim() },
                'POST',
                signal,
              );
      if (signal.aborted) return;
      setCheck(data.check ?? null);
      if (data.ok === false) {
        setHasProfile(Boolean(data.profileSaved));
        setCredential('');
        setError(
          data.localReadProblem ?? data.check?.message ?? '登录态未通过验证。',
        );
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
        command === 'clear'
          ? '/session/local-clear'
          : `/session/watch/${command}`,
        {},
        'POST',
        signal,
      );
      if (signal.aborted) return;
      setConfirmClear(false);
      if (command === 'clear') setCheck(null);
      await onUpdated();
    });
  const operationLabel =
    operation === 'local-check'
      ? '读取并验证微信登录态'
      : operation === 'manual-check'
        ? '验证手动登录态'
        : saving
          ? '更新登录态'
          : '更新监测状态';
  const profileInput = (
    <label className="grid gap-2 text-sm" htmlFor="submission-session">
      完整登录响应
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
      <DialogContent className="sm:max-w-md">
        <DialogTitle>平台提交登录</DialogTitle>
        <DialogDescription>
          通过已安装提交插件读取本机登录态，或手动更新 token。
        </DialogDescription>
        <Tabs value={mode} onValueChange={changeMode}>
          <TabsList className="w-full">
            <TabsTrigger value="local" disabled={saving}>
              <Monitor />
              插件读取
            </TabsTrigger>
            <TabsTrigger value="manual" disabled={saving}>
              <KeyRound />
              手动更新
            </TabsTrigger>
          </TabsList>
          <TabsContent value="local" className="space-y-4 pt-3">
            <div className="min-h-14 space-y-3">
              {operation ? (
                <TaskFeedback label={operationLabel} startedAt={startedAt} />
              ) : check ? (
                <TaskFeedback
                  state={
                    check.status === 'valid'
                      ? 'success'
                      : check.status === 'expired'
                        ? 'error'
                        : 'error'
                  }
                  label={
                    check.status === 'valid'
                      ? '本机登录态有效'
                      : check.status === 'expired'
                        ? '本机登录态已失效'
                        : '尚未取得有效登录态'
                  }
                  detail={check.status === 'valid' ? undefined : check.message}
                />
              ) : !error ? (
                <p className="text-sm text-muted-foreground">
                  在对应客户端登录提交平台后，点击重新读取。
                </p>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(operation)}
                onClick={() => void readLocal()}
              >
                <RefreshCw />
                重新读取
              </Button>
            </div>
            {check?.status === 'valid' && !hasProfile ? (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  首次提交还需补充举报人资料，请确认与当前微信为同一账号。
                </p>
                {profileInput}
              </div>
            ) : null}
            <details className="space-y-3 text-xs text-muted-foreground">
              <summary className="flex cursor-pointer items-center gap-1">
                登录维护
                <ChevronDown className="size-3" />
              </summary>
              <div className="space-y-2 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={Boolean(operation)}
                  onClick={() =>
                    void watch(
                      tokenWatch?.state === 'watching' ? 'stop' : 'start',
                    )
                  }
                >
                  {tokenWatch?.state === 'watching'
                    ? '停止监测'
                    : '监测新登录态'}
                </Button>
                {tokenWatch?.state === 'watching' ? (
                  <TaskFeedback
                    label="等待微信写入新登录态"
                    detail="可关闭此窗口，监测继续进行。"
                  />
                ) : null}
                <div>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={Boolean(operation)}
                    onClick={() => setConfirmClear(true)}
                  >
                    清除微信旧登录态
                  </Button>
                </div>
                {confirmClear ? (
                  <div className="space-y-2 rounded-md border p-3">
                    <p>先退出对应桌面客户端。将仅清理该提交插件缓存的旧登录态，随后开始监测。</p>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={Boolean(operation)}
                        onClick={() => void watch('clear')}
                      >
                        确认清除
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmClear(false)}
                      >
                        取消
                      </Button>
                    </div>
                  </div>
                ) : null}
                {hasProfile ? (
                  <details>
                    <summary className="cursor-pointer">更新举报人资料</summary>
                    <div className="pt-2">{profileInput}</div>
                  </details>
                ) : null}
              </div>
            </details>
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
                placeholder="32 位 token"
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
                label={
                  check.status === 'valid' ? '手动登录态有效' : check.message
                }
              />
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={
                Boolean(operation) || (!token.trim() && !credential.trim())
              }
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
          <Button variant="ghost" disabled={saving} onClick={onViewToken} className="mr-auto">查看 token</Button>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            disabled={
              Boolean(operation) ||
              (mode === 'local'
                ? check?.status !== 'valid' ||
                  (!hasProfile && !credential.trim())
                : (!token.trim() && !credential.trim()) ||
                  (!hasProfile && !credential.trim()))
            }
            onClick={() => void save()}
          >
            {saving
              ? '更新中…'
              : waiting
                ? '使用并继续任务'
                : mode === 'local'
                  ? '使用此登录态'
                  : '更新登录态'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
