'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReviewExportJob } from '../lib/export/review-job';
import { latestBackgroundExport } from '../lib/export/background-client';

export function useBackgroundExport(caseId?: string, generation = 0) {
  const [observed, setObserved] = useState<{
    job: ReviewExportJob;
    generation: number;
  } | null>(null);
  const sequence = useRef(0);
  const attach = useCallback(
    (job: ReviewExportJob) => {
      sequence.current++;
      setObserved({ job, generation });
    },
    [generation],
  );
  useEffect(() => {
    if (!caseId) return;
    const controller = new AbortController();
    const started = sequence.current;
    let timer: ReturnType<typeof setTimeout>;
    async function discover() {
      try {
        const [latest] = await latestBackgroundExport(
          caseId!,
          controller.signal,
        );
        if (
          !controller.signal.aborted &&
          started === sequence.current &&
          latest
        )
          setObserved({ job: latest, generation });
      } catch {
        if (!controller.signal.aborted && started === sequence.current)
          timer = setTimeout(discover, 3000);
      }
    }
    void discover();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [caseId, generation]);
  const job =
    observed?.generation === generation && observed.job.caseId === caseId
      ? observed.job
      : null;
  const runningId = job?.status === 'running' ? job.requestId : null;
  useEffect(() => {
    if (!runningId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let delay = 80;
      try {
        const response = await fetch(
          '/api/local/export-requests/' + runningId + '?wait=1',
          { signal: controller.signal, priority: 'low' },
        );
        if (!response.ok) throw Error();
        const value = (await response.json()) as ReviewExportJob;
        if (
          controller.signal.aborted ||
          value.requestId !== runningId ||
          value.caseId !== caseId
        )
          return;
        setObserved((current) =>
          current?.job.requestId === runningId &&
          current.generation === generation
            ? { job: value, generation }
            : current,
        );
        if (value.status !== 'running') return;
      } catch {
        if (controller.signal.aborted) return;
        delay = 2000;
        setObserved((current) =>
          current?.job.requestId === runningId
            ? {
                ...current,
                job: { ...current.job, stage: '等待本地服务恢复…' },
              }
            : current,
        );
      }
      timer = setTimeout(poll, delay);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [caseId, generation, runningId]);
  return { job, attach };
}
