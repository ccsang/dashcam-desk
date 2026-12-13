'use client';
import { useEffect, useRef, useState } from 'react';
import type { CaseHistoryDetail } from '../lib/history/types';
import type { ScanEvent } from '../vite/scan-events';

type Neighbor = {
  state: 'pending' | 'ready' | 'end' | 'error';
  event?: ScanEvent;
};
export async function findReviewNeighbor(
  ids: readonly string[],
  mode: 'browse' | 'review',
  batched: boolean,
  signal: AbortSignal,
) {
  if (batched) {
    for (let start = 0; start < ids.length; start += 64) {
      const response = await fetch('/api/local/history/queue/next', {
        method: 'POST',
        signal,
        priority: 'low',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: ids.slice(start, start + 64), mode }),
      });
      if (!response.ok) throw Error('下一案读取失败');
      const { event } = (await response.json()) as { event: ScanEvent | null };
      if (event) return event;
    }
  } else {
    for (const id of ids) {
      const response = await fetch(
        '/api/local/history/' + encodeURIComponent(id),
        { signal },
      );
      if (response.status === 404) continue;
      if (!response.ok) throw Error('下一案读取失败');
      const detail = (await response.json()) as CaseHistoryDetail;
      if (
        detail.event &&
        !detail.offline &&
        !detail.case.ignored &&
        (mode === 'browse' || detail.case.workflowState === 'unreviewed')
      )
        return detail.event as ScanEvent;
    }
  }
  return null;
}

export function useReviewNeighbor(
  caseId: string | undefined,
  ids: readonly string[],
  mode: 'browse' | 'review',
  batched: boolean,
) {
  type RequestKey = {
    owner: string;
    ids: readonly string[];
    mode: string;
    batched: boolean;
    attempt: number;
  };
  const [result, setResult] = useState<(Neighbor & RequestKey) | null>(null);
  const pending = useRef<
    (RequestKey & { promise: Promise<ScanEvent | null> }) | null
  >(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!caseId) return;
    const controller = new AbortController();
    const key = { owner: caseId, ids, mode, batched, attempt };
    const position = ids.indexOf(caseId);
    const promise = findReviewNeighbor(
      position < 0 ? [] : ids.slice(position + 1),
      mode,
      batched,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    );
    pending.current = { ...key, promise };
    void promise.then(
      (event) => {
        if (!controller.signal.aborted)
          setResult(
            event
              ? { ...key, state: 'ready', event }
              : { ...key, state: 'end' },
          );
      },
      () => {
        if (!controller.signal.aborted) setResult({ ...key, state: 'error' });
      },
    );
    return () => controller.abort();
  }, [caseId, ids, mode, batched, attempt]);
  const matches = (request: RequestKey) =>
    request.owner === caseId &&
    request.ids === ids &&
    request.mode === mode &&
    request.batched === batched &&
    request.attempt === attempt;
  const current: Neighbor =
    result && matches(result) ? result : { state: 'pending' };
  const resolve = () =>
    pending.current && matches(pending.current)
      ? pending.current.promise
      : Promise.reject(new Error('案件队列正在读取，请重试。'));
  return { ...current, resolve, retry: () => setAttempt((n) => n + 1) };
}
