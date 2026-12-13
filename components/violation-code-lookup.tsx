'use client';
import * as React from 'react';
import { ExternalLink } from 'lucide-react';
import {
  officialViolationSource,
  violationReferenceDetails,
} from '../lib/ui/violation-options';
import {
  violationLabel,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';

export function ViolationCodeLookup({
  entries,
  onSelect,
}: {
  entries: ViolationEntry[];
  onSelect?: (entry: ViolationEntry) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const results = entries.filter(
    (entry) =>
      entry.code &&
      violationLabel(entry).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="px-0"
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        查询违章代码
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogTitle>查询违章代码</DialogTitle>
          <DialogDescription>
            常用代码和自定义条目。全国通用代码与深圳地方代码可能不同。
          </DialogDescription>
          <Input
            aria-label="查询代码或违法行为"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入代码或行为，例如：停车"
          />
          <div className="max-h-[48dvh] overflow-y-auto rounded-lg border border-border">
            {results.map((entry) => (
              <div
                key={entry.id}
                className="flex items-center gap-3 border-b border-border p-3 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{entry.name}</p>
                  <p className="text-xs text-muted-foreground">{entry.code}</p>
                  {violationReferenceDetails[entry.code] ? (
                    <details className="mt-2 text-xs text-muted-foreground">
                      <summary className="cursor-pointer">
                        罚款{violationReferenceDetails[entry.code].fineYuan}元 ·
                        记{violationReferenceDetails[entry.code].points}分 ·
                        查看依据
                      </summary>
                      <p className="mt-2 leading-relaxed">
                        {violationReferenceDetails[entry.code].behavior}
                      </p>
                      <p className="mt-2 leading-relaxed">
                        {violationReferenceDetails[entry.code].basis}
                      </p>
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
            ))}
            {!results.length ? (
              <p className="p-4 text-sm text-muted-foreground">
                没有匹配项，可查询官方代码表或自定义录入。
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
                aria-label="打开官方代码表（2022）"
              />
            }
            className="justify-start px-0"
          >
            <ExternalLink />
            官方代码表（2022）
          </Button>
          <p className="text-xs text-muted-foreground">
            原查询站证书已过期，暂改用应用内查询；处罚金额按当地现行规定核对。
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
