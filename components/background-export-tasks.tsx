'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';
import { requestBackgroundExport } from '../lib/export/background-client';
import type { ReviewExportJob } from '../lib/export/review-job';
import { featureUsed, measuredWorkflow } from '../lib/telemetry/client';

export function BackgroundExportTasks({
  onOpen,
  className,
}: {
  onOpen: (job: ReviewExportJob) => Promise<void>;
  className?: string;
}) {
  const [jobs, setJobs] = useState<ReviewExportJob[]>([]);
  const [offset, setOffset] = useState(0);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [disconnected, setDisconnected] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const response = await fetch(
          '/api/local/export-requests?offset=' + offset,
          { signal: controller.signal, priority: 'low' },
        );
        if (!response.ok) throw Error();
        const rows = (await response.json()) as ReviewExportJob[];
        if (!controller.signal.aborted) {
          setJobs(rows);
          setDisconnected(false);
        }
      } catch {
        if (!controller.signal.aborted) setDisconnected(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [offset, version]);
  async function act(job: ReviewExportJob, retry: boolean) {
    if (lock.current) return;
    lock.current = true;
    setError('');
    try {
      if (retry) {
        await measuredWorkflow('export','retry',job.caseId,
          () => requestBackgroundExport(job.caseId, job.revision, 'tasks', job.requestId),
          {source:'tasks',revision:job.revision},
          value=>({commandId:value.requestId}),
        );
        setVersion((v) => v + 1);
      } else {
        await measuredWorkflow('tasks','open',job.caseId,() => onOpen(job),{
          source:'tasks',revision:job.revision,commandId:job.requestId,
        });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出任务读取失败');
    } finally {
      lock.current = false;
    }
  }
  if (!jobs.length && !offset && !error && !disconnected) return null;
  return (
    <details className={`shrink-0 rounded-md border bg-card text-sm ${className ?? ''}`} onToggle={event => {
      if (event.currentTarget.open) featureUsed('export','view','desktop',{source:'tasks'});
    }}>
      <summary className="cursor-pointer px-3 py-2">
        后台导出
        {jobs.some((job) => job.status === 'running') ? ' · 生成中' : ''}
      </summary>
      <div className="max-h-48 overflow-auto px-3">
        {disconnected && <output>导出记录暂不可读，正在重连。</output>}
        {error && <p role="alert">{error}</p>}
        {jobs.map((job) => (
          <div
            key={job.requestId}
            className="flex items-center gap-3 border-t py-1"
          >
            <span className="min-w-0 flex-1 break-words">
              {job.label || job.caseId.slice(0, 8)} · 版本 {job.revision} ·{' '}
              {job.stage}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void act(job, false)}
            >
              查看原案材料
            </Button>
            {['failed', 'interrupted'].includes(job.status) && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void act(job, true)}
              >
                重试此版本
              </Button>
            )}
          </div>
        ))}
        {offset > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOffset((v) => Math.max(0, v - 30))}
          >
            上一页
          </Button>
        )}
        {jobs.length === 30 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOffset((v) => v + 30)}
          >
            下一页
          </Button>
        )}
      </div>
    </details>
  );
}
