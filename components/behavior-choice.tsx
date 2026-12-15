'use client';
import * as React from 'react';
import type { ViolationCatalogController } from '../hooks/use-violation-catalog';
import {
  violationLabel,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
import {
  officialViolationSource,
  violationChoiceLabel,
  violationReferenceDetails,
  violationSearchAliases,
  violationShortName,
} from '../lib/ui/violation-options';
import { Button } from './ui/button';
import { EditableChoice } from './editable-choice';
import { ViolationCatalogManager } from './violation-catalog';
import { ViolationCodeLookup } from './violation-code-lookup';

function formatPenaltySummary(
  basis: (typeof violationReferenceDetails)[string],
): string {
  const parts: string[] = [];
  if (basis.fineYuan !== null) parts.push(`罚款 ${basis.fineYuan} 元`);
  else if (basis.standardText) parts.push(basis.standardText);
  if (basis.points !== null) parts.push(`记 ${basis.points} 分`);
  if (basis.measures) parts.push(basis.measures);
  return parts.join(' · ');
}

export function BehaviorChoice({
  catalog,
  name,
  code,
  compact,
  onType,
  onClear,
  onSelect,
  onSearch,
}: {
  catalog: ViolationCatalogController;
  name: string;
  code: string;
  compact: boolean;
  onType: (text: string) => void;
  onClear: () => void;
  onSelect: (
    entry: ViolationEntry,
    method: 'select' | 'popular' | 'catalog',
  ) => void;
  onSearch: () => void;
}) {
  const entries = React.useMemo(
    () => catalog.ranked.map(({ entry }) => entry),
    [catalog.ranked],
  );
  const options = React.useMemo(
    () => entries.map(violationChoiceLabel),
    [entries],
  );
  const searchTerms = React.useMemo(
    () =>
      entries.map((entry) => {
        const extra =
          entry.aliases ??
          (entry.code ? violationSearchAliases[entry.code] : undefined) ??
          [];
        return extra.join(' ');
      }),
    [entries],
  );
  const common = catalog.ranked.filter(({ count }) => count > 0).slice(0, 5);
  const basis = violationReferenceDetails[code];
  const penaltySummary = basis ? formatPenaltySummary(basis) : '';
  return (
    <div className="min-w-0 space-y-3 pt-1">
      <label className="block text-sm font-medium" htmlFor="case-violationType">
        举报行为
      </label>
      <EditableChoice
        id="case-violationType"
        value={name}
        options={options}
        searchTerms={searchTerms}
        placeholder="搜索代码、行为或俗称（如：压实线、打灯、加塞）"
        triggerLabel="展开举报行为选项"
        clearLabel={name || code ? '清除举报行为' : undefined}
        onSearch={onSearch}
        onChange={(value, method) => {
          if (method === 'clear') {
            onClear();
            return;
          }
          const entry =
            method === 'candidate' &&
            entries.find((item) => violationChoiceLabel(item) === value);
          if (entry) onSelect(entry, 'select');
          else onType(value);
        }}
      />
      {compact && common.length > 0 && (
        <fieldset className="flex min-w-0 max-w-full flex-wrap gap-1.5 pt-0.5">
          <legend className="sr-only">常用举报行为</legend>
          {common.map(({ entry }) => {
            const selected = (code && entry.code === code) || entry.name === name;
            return (
              <Button
                type="button"
                size="sm"
                variant={selected ? 'default' : 'outline'}
                key={entry.id}
                title={entry.code ? `${entry.code} · ${entry.name}` : entry.name}
                className="h-auto max-w-full shrink whitespace-normal py-1 text-left leading-snug"
                onClick={() => onSelect(entry, 'popular')}
              >
                {violationShortName(entry)}
              </Button>
            );
          })}
        </fieldset>
      )}
      {compact ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">
            {code ? `代码 ${code} · 查看依据` : '查询代码依据'}
          </summary>
          {basis && (
            <p className="py-1 leading-relaxed">
              {basis.behavior}
              {basis.basis ? ` · ${basis.basis}` : ''}
              {penaltySummary ? ` · ${penaltySummary}` : ''}
            </p>
          )}
          {code.includes('或') && <p>具体分支由审核确定</p>}
          <a
            className="text-primary underline"
            href={officialViolationSource}
            target="_blank"
            rel="noreferrer"
          >
            行车取证违法代码库
          </a>
        </details>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {code && (
            <span>
              候选代码 {code}
              {code.includes('或') && ' · 具体分支由审核确定'}
            </span>
          )}
          <ViolationCodeLookup
            entries={entries}
            onSelect={(entry) => onSelect(entry, 'catalog')}
          />
        </div>
      )}
      <ViolationCatalogManager
        catalog={catalog}
        compact
        initial={{ code, name }}
        onSelect={(entry) => onSelect(entry, 'catalog')}
      />
    </div>
  );
}
