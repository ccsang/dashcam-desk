'use client';

import { Button } from './ui/button';
import { useOptionalAutomaticSubmissions } from './automatic-submissions';
import { showTransportLogin } from '@/lib/submission/transport-target';
import type { PluginListItem } from '@/lib/plugins/contracts';

export function PluginTransportLogin({ entry }: { entry: PluginListItem }) {
  const queue = useOptionalAutomaticSubmissions();
  if (
    !queue ||
    !showTransportLogin({
      pluginId: entry.id,
      provides: entry.manifest.provides,
      transportAvailable: queue.transportAvailable,
      loginTransportId: queue.transportPluginId,
    })
  ) {
    return null;
  }

  const loggedIn = queue.ready && queue.sessionProviderId === entry.id;

  return (
    <fieldset
      aria-label="平台登录"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2"
    >
      <span className="mr-auto text-sm text-muted-foreground">
        {loggedIn ? '已设置登录态（有效期内自动保持）' : '尚未设置登录态'}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={queue.login}>
        {loggedIn ? '更新登录' : '设置登录'}
      </Button>
    </fieldset>
  );
}
