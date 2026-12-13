import type { UsageIdentity } from '../telemetry/schema.ts';
import {
  parseReviewDraft,
  type ReviewDraft,
  type ReviewRecord,
} from './document.ts';
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
/** A lost response does not prove that a write failed. Reconcile before retrying. */
export async function saveReviewRequest(
  eventId: string,
  revision: number,
  draft: ReviewDraft,
  request: typeof fetch = fetch,
  usage?: UsageIdentity,
): Promise<ReviewRecord> {
  const url = `/api/local/reviews/${encodeURIComponent(eventId)}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await request(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision, draft, usage }),
        signal: AbortSignal.timeout(30_000),
      });
      if (response.ok) return (await response.json()) as ReviewRecord;
      if (response.status !== 409) {
        const body = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new SaveRejected(
          body?.error?.message ?? '复核保存失败，请重试。',
        );
      }
    } catch (error) {
      if (error instanceof SaveRejected) throw error;
    }
    let current: ReviewRecord | null;
    try {
      const response = await request(url, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw Error();
      current = (await response.json()) as ReviewRecord | null;
    } catch {
      throw new Error(
        '本地保存服务响应超时，尚未确认写入。当前编辑仍保留，请稍后重试保存。',
      );
    }
    if (
      current &&
      current.revision === revision + 1 &&
      canonical(current.draft) === canonical(parseReviewDraft(draft,{allowUnidentifiedPlate:true}))
    )
      return current;
    if ((current?.revision ?? 0) !== revision)
      throw new Error(
        '案件已有其他修改，未覆盖新版本。请先保留恢复草稿再重新打开案件。',
      );
  }
  throw new Error('本地保存服务暂时繁忙，当前编辑仍保留，请稍后重试保存。');
}
class SaveRejected extends Error {}
