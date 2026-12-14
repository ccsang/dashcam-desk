'use client';
import * as React from 'react';
import { ExternalLink } from 'lucide-react';
import {
  officialViolationSource,
  violationCodeDatasets,
  violationReferenceDetails,
  violationSearchAliases,
  type ViolationCodeRegion,
  type ViolationReferenceDetail,
} from '../lib/ui/violation-options';
import {
  violationLabel,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
import { resolvePlatformViolation } from '../lib/submission/catalog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';

const PAGE_SIZE = 80;

function formatPenaltyLine(detail: ViolationReferenceDetail): string {
  const parts: string[] = [];
  if (detail.fineYuan !== null) parts.push(`罚款 ${detail.fineYuan} 元`);
  else if (detail.standardText) parts.push(detail.standardText);
  if (detail.points !== null) parts.push(`记 ${detail.points} 分`);
  return parts.join(' · ') || '以当地交管判定为准';
}

export function ViolationCodeLookup({
  entries,
  onSelect,
}: {
  entries: ViolationEntry[];
  onSelect?: (entry: ViolationEntry) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [region, setRegion] = React.useState<'gd' | 'gx'>('gd');
  const [query, setQuery] = React.useState('');
  const [limit, setLimit] = React.useState(PAGE_SIZE);

  const regionalEntries = React.useMemo<ViolationEntry[]>(() => {
    if (region === 'gd') return entries;
    return violationCodeDatasets.gx.map((item) => ({
      id: item.id,
      code: item.code,
      name: item.behavior,
      reportType: resolvePlatformViolation(item.code, item.behavior) ?? null,
      aliases: violationSearchAliases[item.code],
      region: 'gx' as ViolationCodeRegion,
    }));
  }, [region, entries]);

  const normalized = query.trim().toLowerCase();
  const results = React.useMemo(() => {
    return regionalEntries.filter((entry) => {
      if (!entry.code) return false;
      if (!normalized) return true;
      if (violationLabel(entry).toLowerCase().includes(normalized)) return true;
      const aliases = entry.aliases ?? violationSearchAliases[entry.code];
      return Boolean(
        aliases?.some((alias) => alias.toLowerCase().includes(normalized)),
      );
    });
  }, [regionalEntries, normalized]);

  const visible = results.slice(0, limit);

  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="px-0"
        onClick={() => {
          setQuery('');
          setLimit(PAGE_SIZE);
          setOpen(true);
        }}
      >
        查询违章代码
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>查询违章代码</DialogTitle>
          <DialogDescription>
            广东/深圳全量代码（{violationCodeDatasets.gd.length} 条）及广西代码（
            {violationCodeDatasets.gx.length} 条）。
          </DialogDescription>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-border p-0.5">
              <Button
                type="button"
                size="sm"
                variant={region === 'gd' ? 'secondary' : 'ghost'}
                onClick={() => {
                  setRegion('gd');
                  setLimit(PAGE_SIZE);
                }}
              >
                广东 / 深圳 + 国标
              </Button>
              <Button
                type="button"
                size="sm"
                variant={region === 'gx' ? 'secondary' : 'ghost'}
                onClick={() => {
                  setRegion('gx');
                  setLimit(PAGE_SIZE);
                }}
              >
                广西
              </Button>
            </div>
            <Input
              aria-label="查询代码或违法行为"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(PAGE_SIZE);
              }}
              placeholder="输入代码、行为或俗称，例如：1117 / 压实线 / 打灯"
              className="min-w-48 flex-1"
            />
          </div>
          <div className="max-h-[48dvh] overflow-y-auto rounded-lg border border-border">
            {visible.map((entry) => {
              const detail =
                violationReferenceDetails[entry.id] ??
                violationReferenceDetails[entry.code];
              return (
                <div
                  key={entry.id}
                  className="flex items-start gap-3 border-b border-border p-3 last:border-b-0"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{entry.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {entry.code}
                      {detail ? ` · ${formatPenaltyLine(detail)}` : ''}
                    </p>
                    {detail ? (
                      <details className="mt-1.5 text-xs text-muted-foreground">
                        <summary className="cursor-pointer">
                          查看依据与措施
                        </summary>
                        <p className="mt-1.5 leading-relaxed">{detail.basis}</p>
                        {detail.measures ? (
                          <p className="mt-1 leading-relaxed">
                            强制措施：{detail.measures}
                          </p>
                        ) : null}
                      </details>
                    ) : null}
                  </div>
                  {onSelect ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onSelect(entry);
                        setOpen(false);
                      }}
                    >
                      选用
                    </Button>
                  ) : null}
                </div>
              );
            })}
            {results.length > visible.length ? (
              <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground">
                <span>
                  已显示 {visible.length} / {results.length} 条
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setLimit((n) => n + PAGE_SIZE)}
                >
                  加载更多
                </Button>
              </div>
            ) : null}
            {!results.length ? (
              <p className="p-4 text-sm text-muted-foreground">
                没有匹配项，可切换地区或自定义录入。
              </p>
            ) : null}
          </div>
          <Button
            variant="link"
            render={
              <a
                href={officialViolationSource}
                target="_blank"
                rel="noreferrer"
                aria-label="打开行车取证违法代码查询页"
              />
            }
            className="justify-start px-0"
          >
            <ExternalLink />
            行车取证 · 违法代码查询
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
