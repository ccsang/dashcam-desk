'use client';

import * as React from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { Spinner } from './ui/spinner';
import { Progress } from './ui/progress';
import { cn } from '@/lib/utils';

/** Unknown duration uses a spinner and a real stage, never an invented percentage. */
export function TaskFeedback({
  label,
  detail,
  startedAt,
  value,
  state = 'working',
  className,
}: {
  label: string;
  detail?: string;
  startedAt?: number;
  value?: number;
  state?: 'working' | 'success' | 'error';
  className?: string;
}) {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    if (!startedAt || state !== 'working') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt, state]);
  const seconds = startedAt
    ? Math.max(0, Math.floor((now - startedAt) / 1000))
    : null;
  return (
    <div
      className={cn('space-y-1.5 text-xs', className)}
      aria-busy={state === 'working'}
    >
      <div className="flex min-w-0 items-center gap-2">
        {state === 'working' ? (
          <Spinner
            aria-label="处理中"
            className="shrink-0 text-primary motion-reduce:animate-none"
          />
        ) : state === 'success' ? (
          <CheckCircle2 className="size-4 shrink-0 text-green-700" />
        ) : (
          <AlertCircle className="size-4 shrink-0 text-destructive" />
        )}
        <span
          role={state === 'error' ? 'alert' : 'status'}
          className={state === 'error' ? 'text-destructive' : 'font-medium'}
        >
          {label}
        </span>
        {seconds !== null && state === 'working' ? (
          <span
            className="ml-auto shrink-0 tabular-nums text-muted-foreground"
            aria-hidden="true"
          >
            {seconds} 秒
          </span>
        ) : null}
      </div>
      {detail ? <p className="pl-6 text-muted-foreground">{detail}</p> : null}
      {state === 'working' && value !== undefined ? (
        <Progress value={value} aria-label={label} />
      ) : null}
    </div>
  );
}
