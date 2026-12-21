'use client';
import * as React from 'react';
import { Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { Input } from './ui/input';
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs';
import { SubmissionApiError, submissionApi } from '../lib/submission/browser-api';
import { WechatAccessHelp } from './wechat-access-help';
import type {
  SubmissionTokenView,
  TokenViewSource,
} from '../lib/submission/token-view';

/** Mounted only while open, so closing removes the secret and aborts its request. */
export function SubmissionTokenViewer({ onClose }: { onClose: () => void }) {
  const [source, setSource] = React.useState<TokenViewSource>('current');
  const [revision, setRevision] = React.useState(0);
  const [value, setValue] = React.useState<SubmissionTokenView | null>(null);
  const [visible, setVisible] = React.useState(false);
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState('');
  const [errorCode, setErrorCode] = React.useState<string>();
  const [copied, setCopied] = React.useState(false);
  const generation = React.useRef(0);
  React.useEffect(() => {
    const controller = new AbortController();
    const current = ++generation.current;
    void submissionApi(
      '/session/token/view',
      { source },
      'POST',
      controller.signal,
    )
      .then((data) => {
        if (controller.signal.aborted || generation.current !== current) return;
        if (!data.tokenView || data.tokenView.source !== source)
          throw Error('token 读取结果无法识别，请重试。');
        setValue(data.tokenView);
      })
      .catch((error) => {
        if (!controller.signal.aborted && generation.current === current) {
          setError(
            error instanceof Error ? error.message : '无法读取 token，请重试。',
          );
          setErrorCode(error instanceof SubmissionApiError ? error.code : undefined);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && generation.current === current)
          setBusy(false);
      });
    return () => {
      controller.abort();
    };
  }, [source, revision]);
  function read(next: TokenViewSource) {
    // Invalidate immediately, before the effect cleanup, including a pending clipboard write.
    generation.current++;
    setSource(next);
    setRevision((value) => value + 1);
    setValue(null);
    setVisible(false);
    setCopied(false);
    setError('');
    setErrorCode(undefined);
    setBusy(true);
  }
  async function copy() {
    if (!value?.token) return;
    const current = generation.current;
    try {
      await navigator.clipboard.writeText(value.token);
      if (current === generation.current) setCopied(true);
    } catch {
      if (current === generation.current)
        setError('复制失败，请显示 token 后手动选中复制。');
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>平台提交 token</DialogTitle>
          <DialogDescription>
            查看客户端当前使用的 token，或由提交插件读取本机记录。
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={source}
          onValueChange={(next) =>
            read(next === 'wechat' ? 'wechat' : 'current')
          }
        >
          <TabsList className="w-full">
            <TabsTrigger value="current">客户端当前</TabsTrigger>
            <TabsTrigger value="wechat">本机存储</TabsTrigger>
          </TabsList>
          <TabsContent value={source} className="pt-3">
            {busy ? (
              <output className="block py-3 text-sm text-muted-foreground">
                正在读取…
              </output>
            ) : value?.token ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label="平台提交 token"
                    type={visible ? 'text' : 'password'}
                    value={value.token}
                    readOnly
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono text-[13px]"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    aria-label={visible ? '隐藏 token' : '显示 token'}
                    title={visible ? '隐藏 token' : '显示 token'}
                    onClick={() => setVisible((value) => !value)}
                  >
                    {visible ? <EyeOff /> : <Eye />}
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-muted-foreground">
                    {source === 'current'
                      ? '客户端当前使用'
                      : '微信本地记录 · 未检查有效性'}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void copy()}
                  >
                    <Copy />
                    复制 token
                  </Button>
                </div>
                {copied ? (
                  <output className="block text-xs text-muted-foreground">
                    已复制
                  </output>
                ) : null}
              </div>
            ) : !error ? (
              <div className="space-y-3 py-2">
                <p className="text-sm text-muted-foreground">
                  客户端暂未设置 token。
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => read('wechat')}
                >
                  从微信读取
                </Button>
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <WechatAccessHelp
              code={errorCode}
              busy={busy}
              onRetry={() => read(source)}
            />
          </TabsContent>
        </Tabs>
        <div className="flex justify-between gap-2 border-t pt-4">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => read(source)}
          >
            <RefreshCw />
            重新读取
          </Button>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
