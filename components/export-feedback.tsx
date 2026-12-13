'use client';
import * as React from 'react';
import { AlertCircle, FolderOpen, LoaderCircle, Copy } from 'lucide-react';
import { Button } from './ui/button';
import { Alert, AlertTitle, AlertDescription } from './ui/alert';
export function ExportFolderButton({
  path,
  compact = false,
}: {
  path: string;
  compact?: boolean;
}) {
  const [message, setMessage] = React.useState('');
  const label =
    typeof window !== 'undefined' && window.evidenceDesktop
      ? '打开文件夹'
      : '复制文件夹路径';
  return (
    <div className="space-y-1">
      <Button
        variant={compact ? 'ghost' : 'outline'}
        size={compact ? 'icon-sm' : 'default'}
        aria-label={label}
        title={label}
        onClick={async () => {
          try {
            if (window.evidenceDesktop) {
              await window.evidenceDesktop.revealExportFolder(path);
              setMessage('已打开保存文件夹');
            } else {
              await navigator.clipboard.writeText(path);
              setMessage('路径已复制，可在访达中前往该文件夹');
            }
          } catch (e) {
            setMessage(e instanceof Error ? e.message : '无法打开文件夹');
          }
        }}
      >
        {typeof window !== 'undefined' && window.evidenceDesktop ? (
          <FolderOpen />
        ) : (
          <Copy />
        )}
        {compact ? null : label}
      </Button>
      {message ? (
        <output aria-live="polite" className="text-xs text-muted-foreground">
          {message}
        </output>
      ) : null}
    </div>
  );
}
export function ExportFeedback({busy,stage,elapsed,error}:{busy:boolean;stage:string;elapsed:number;error:string|null}) {
  if(!busy && !error) return null;
  return <Alert role={error?'alert':'status'} aria-live={error?'assertive':'polite'} className="rounded-none border-x-0 border-b-0 px-5 py-3">
    {busy ? <LoaderCircle className="animate-spin"/> : <AlertCircle className="text-destructive"/>}
    <AlertTitle>{busy ? `正在导出 · ${elapsed} 秒` : '导出失败'}</AlertTitle>
    <AlertDescription>{busy ? `${stage}，请保持应用开启。` : error}</AlertDescription>
  </Alert>;
}
