import type { ReviewExportJob } from './review-job.ts';
import { usageIdentity } from '../telemetry/client.ts';
import type { UsageSource } from '../telemetry/schema.ts';

// Keep the same command across a lost response and reload in this window.
const pending = new Map<string, string>();
export async function requestBackgroundExport(
  caseId: string,
  revision: number,
  source: UsageSource,
  retryOf?: string,
) {
  const key = ['desk.export', caseId, revision, retryOf ?? 'new'].join('.');
  let requestId = pending.get(key);
  try {
    requestId ??= sessionStorage.getItem(key) ?? undefined;
  } catch {
    /* Memory fallback. */
  }
  requestId ??= crypto.randomUUID();
  pending.set(key, requestId);
  try {
    sessionStorage.setItem(key, requestId);
  } catch {
    /* Memory fallback. */
  }
  const clear = () => {
    pending.delete(key);
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Memory fallback. */
    }
  };
  const response = await fetch('/api/local/export-case', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      photoId: caseId,
      reviewRevision: revision,
      requestId,
      background: true,
      retryOf,
      usage: usageIdentity(caseId, source),
    }),
  });
  if (!response.ok) {
    const payload = (await response.json()) as {
      error?: { code?: string; message?: string };
    };
    if (payload.error?.code === 'export_running') {
      const [active] = await latestBackgroundExport(caseId);
      if (active?.status === 'running' && active.revision === revision) {
        clear();
        return active;
      }
    }
    if (response.status >= 400 && response.status < 500) clear();
    throw Error(payload.error?.message ?? '导出受理结果待核对，请重试原请求。');
  }
  const job = (await response.json()) as ReviewExportJob;
  if (
    job.caseId !== caseId ||
    job.revision !== revision ||
    job.requestId !== requestId
  )
    throw Error('任务版本不匹配，请重新读取。');
  clear();
  return job;
}
export async function latestBackgroundExport(
  caseId: string,
  signal?: AbortSignal,
): Promise<ReviewExportJob[]> {
  const response = await fetch(
    '/api/local/export-requests?caseId=' + encodeURIComponent(caseId),
    { signal, priority: 'low' },
  );
  if (!response.ok) throw Error('导出任务读取失败');
  return (await response.json()) as ReviewExportJob[];
}
