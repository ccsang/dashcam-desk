'use client';

import * as React from 'react';
import { Check, Copy } from 'lucide-react';

import {
  caseSummaryFromMetadata,
  caseSummaryRows,
  renderCaseSummary,
  type CaseSummaryField,
  type CaseSummarySnapshot,
} from '@/lib/export/case-summary';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface CaseSummaryProps {
  /** Prefer this measured/export-time snapshot when it is available. */
  snapshot?: CaseSummarySnapshot | null;
  /** Legacy history callers may pass the parsed contents of metadata.json. */
  metadata?: unknown;
  heading?: string;
  className?: string;
  compact?: boolean;
  review?: boolean;
}

type CopiedKey = 'all' | CaseSummaryField | null;

async function copyText(value: string): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    throw new Error('当前环境不支持复制，请手动选择文字。');
  }
  await navigator.clipboard.writeText(value);
}

function CopiedIcon({ copied }: { copied: boolean }) {
  return copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />;
}

/**
 * Compact, reusable report summary.  It only displays values supplied by the
 * snapshot/metadata adapter and makes no recognition or location claims.
 */
export function CaseSummary({
  snapshot,
  metadata,
  heading = '举报信息',
  className,
  compact = false,
  review = false,
}: CaseSummaryProps) {
  const resolved =
    snapshot ??
    (metadata === undefined ? null : caseSummaryFromMetadata(metadata));
  const [copied, setCopied] = React.useState<CopiedKey>(null);
  const [error, setError] = React.useState('');
  if (!resolved) return null;

  const rows = caseSummaryRows(resolved);
  const allText = renderCaseSummary(resolved);
  const copy = async (key: CopiedKey, value: string) => {
    setError('');
    try {
      await copyText(value);
      setCopied(key);
      window.setTimeout(
        () => setCopied((current) => (current === key ? null : current)),
        1600,
      );
    } catch (failure) {
      setCopied(null);
      setError(
        failure instanceof Error
          ? failure.message
          : '复制失败，请手动选择文字。',
      );
    }
  };

  if (review) return <section aria-label="本次提交内容" className={cn('space-y-3',className)}>
    <h3 className="text-sm font-medium">本次提交内容</h3>
    <dl className="divide-y divide-border">
      {(['plate','violation','eventTime','location'] as const).map(key => {
        const row = rows.find(item => item.key === key);
        return row ? <div key={key} className="py-2">
          <dt className="text-xs text-muted-foreground">{row.label}</dt>
          <dd className={`mt-1 break-words text-sm leading-6 ${key === 'plate' ? 'font-semibold' : ''}`}>{row.value}</dd>
        </div> : null;
      })}
    </dl>
  </section>;

  return (
    <section aria-label="举报信息摘要" className={cn('grid gap-3', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{heading}</h3>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void copy('all', allText)}
          aria-label="复制完整举报信息"
        >
          <CopiedIcon copied={copied === 'all'} />
          {copied === 'all' ? '已复制' : '复制全部'}
        </Button>
      </div>
      <details open={compact ? undefined : true}>
        <summary
          className={
            compact ? 'cursor-pointer text-xs text-muted-foreground' : 'hidden'
          }
        >
          查看举报信息
        </summary>
        <div className="grid gap-1.5">
          {rows.map((row) => (
            <div
              key={row.key}
              className="flex items-start justify-between gap-2 border-b border-border/60 py-2"
            >
              <div className="min-w-0 text-sm">
                <span className="text-muted-foreground">{row.label}：</span>
                <span
                  className={
                    row.key === 'attachment' ? 'whitespace-pre-wrap' : undefined
                  }
                >
                  {row.value}
                </span>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => void copy(row.key, row.value)}
                aria-label={`复制${row.label}`}
              >
                <CopiedIcon copied={copied === row.key} />
                {copied === row.key ? '已复制' : '复制'}
              </Button>
            </div>
          ))}
        </div>
      </details>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export const CaseSummaryCard = CaseSummary;
