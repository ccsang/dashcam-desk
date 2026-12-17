'use client';

import type { AppUpdateState } from '../types/evidence-desktop';
import type { AppLocale } from '../lib/ui/brand';
import { Button } from './ui/button';

function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function unavailableText(reason: AppUpdateState['unavailableReason'], en: boolean): string {
  if (reason === 'readonly') {
    return en
      ? 'Install directory is read-only; update manually from the latest release.'
      : '当前安装目录只读，请下载最新安装包手动更新。';
  }
  if (reason === 'unsupported') {
    return en
      ? 'In-app updates are unavailable in this environment.'
      : '当前环境不支持应用内更新。';
  }
  return en
    ? 'Development or preview builds do not self-update.'
    : '开发或试用构建不支持应用内自更新。';
}

export function AppUpdateCard({
  locale,
  state,
  relaunching = false,
  relaunchError = '',
  onCheck,
  onDownload,
  onCancel,
  onRelaunch,
  onToggleAutoCheck,
}: {
  locale: AppLocale;
  state: AppUpdateState | null;
  relaunching?: boolean;
  relaunchError?: string;
  onCheck: () => void;
  onDownload: () => void;
  onCancel: () => void;
  onRelaunch: () => void;
  onToggleAutoCheck: (enabled: boolean) => void;
}) {
  if (!state) return null;
  const en = locale === 'en';
  const checking = state.status === 'checking';
  const downloading = state.status === 'downloading';
  const available = state.status === 'available';
  const ready = state.status === 'ready';
  const preparingInstall =
    downloading && state.totalBytes > 0 && state.downloadedBytes >= state.totalBytes;
  const percent =
    state.totalBytes > 0
      ? Math.min(100, Math.floor((state.downloadedBytes / state.totalBytes) * 100))
      : undefined;

  return (
    <section
      aria-label={en ? 'App Updates' : '应用更新'}
      className="space-y-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{en ? 'App Updates' : '应用更新'}</h2>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            v{state.currentVersion}
          </span>
        </div>

        {!state.enabled ? null : ready ? (
          <Button size="sm" disabled={relaunching} onClick={onRelaunch}>
            {relaunching
              ? en ? 'Restarting…' : '正在重启并安装…'
              : en ? 'Restart to Update' : '重启并更新'}
          </Button>
        ) : downloading ? (
          <Button size="sm" variant="outline" disabled={preparingInstall} onClick={onCancel}>
            {en ? 'Cancel' : '取消'}
          </Button>
        ) : available ? (
          <Button size="sm" onClick={onDownload}>
            {en ? 'Download & Install' : '下载并安装'}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={checking} onClick={onCheck}>
            {checking
              ? en ? 'Checking…' : '检查中…'
              : en ? 'Check for Updates' : '检查更新'}
          </Button>
        )}
      </div>

      {!state.enabled ? (
        <p className="text-xs text-muted-foreground">
          {unavailableText(state.unavailableReason, en)}
        </p>
      ) : (
        <>
          {state.status === 'up-to-date' ? (
            <output className="block text-xs text-muted-foreground">
              {en ? 'You are on the latest version.' : '当前已是最新版本。'}
            </output>
          ) : null}

          {available ? (
            <output className="block text-xs font-medium text-primary">
              {en
                ? `Dashcam Desk v${state.availableVersion} is available.`
                : `发现新版本 v${state.availableVersion}`}
            </output>
          ) : null}

          {downloading ? (
            <output aria-live="polite" className="block space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span>
                  {preparingInstall
                    ? en
                      ? `Verifying and preparing v${state.availableVersion}…`
                      : `下载完成，正在校验并准备安装 v${state.availableVersion}…`
                    : en
                      ? `Downloading v${state.availableVersion}…`
                      : `正在下载 v${state.availableVersion}…`}
                </span>
                <span>
                  {state.totalBytes > 0
                    ? `${formatMegabytes(state.downloadedBytes)} / ${formatMegabytes(state.totalBytes)} (${percent ?? 0}%)`
                    : formatMegabytes(state.downloadedBytes)}
                </span>
              </div>
              <progress
                aria-label={en ? 'Update download progress' : '更新下载进度'}
                className="h-2 w-full accent-primary"
                max={state.totalBytes || 1}
                value={state.totalBytes > 0 ? Math.min(state.downloadedBytes, state.totalBytes) : undefined}
              />
            </output>
          ) : null}

          {ready ? (
            <output className="block text-xs font-medium text-primary">
              {en
                ? `v${state.availableVersion} is ready to install.`
                : `v${state.availableVersion} 已准备就绪，重启后生效。`}
            </output>
          ) : null}

          {(state.status === 'error' && state.error) || relaunchError ? (
            <p role="alert" className="text-xs text-destructive">
              {relaunchError || state.error}
            </p>
          ) : null}

          {(available || downloading || ready) && state.releaseNotes ? (
            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 p-2.5 font-sans text-xs text-muted-foreground">
              {state.releaseNotes}
            </pre>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={state.automaticChecks}
                onChange={(event) => onToggleAutoCheck(event.target.checked)}
                className="size-3.5 accent-primary"
              />
              <span>
                {en
                  ? 'Automatically check and download updates'
                  : '自动检查并在后台下载更新（重启后生效）'}
              </span>
            </label>
            {state.lastCheckedAt ? (
              <span className="tabular-nums">
                {en ? 'Last checked: ' : '上次检查：'}
                {new Date(state.lastCheckedAt).toLocaleString(en ? 'en-US' : 'zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                })}
              </span>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
