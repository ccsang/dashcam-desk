'use client';
import { Button } from './ui/button';

export function WechatAccessHelp({
  code,
  busy = false,
  onRetry,
}: {
  code: string | undefined;
  busy?: boolean;
  onRetry: () => void;
}) {
  if (code !== 'wechat_access_denied') return null;
  return (
    <div className="space-y-3 rounded-md border p-3 text-sm">
      <p>请检查证据台的完全磁盘访问权限，然后重新检测。</p>
      <details>
        <summary className="cursor-pointer">已开启，仍然无法读取？</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
          <li>保存工作并完全退出证据台。</li>
          <li>在“完全磁盘访问权限”列表中移除旧的证据台条目。</li>
          <li>重新添加“应用程序”中的“证据台.app”并开启权限。</li>
          <li>重新打开证据台，再次检测。也可以切换到手动更新登录态。</li>
        </ol>
      </details>
      <div className="flex flex-wrap gap-2">
        {typeof window !== 'undefined' &&
        window.evidenceDesktop?.canOpenPrivacySettings !== false &&
        window.evidenceDesktop?.openPrivacySettings ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void window.evidenceDesktop?.openPrivacySettings()}
          >
            打开 macOS 隐私设置
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={busy} onClick={onRetry}>
          重新检测
        </Button>
      </div>
    </div>
  );
}
