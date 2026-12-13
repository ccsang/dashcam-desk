'use client';
import * as React from 'react';
import type { ViolationCatalogController } from '../hooks/use-violation-catalog';
import {
  violationLabel,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
import {
  officialViolationSource,
  violationReferenceDetails,
} from '../lib/ui/violation-options';
import { Button } from './ui/button';
import { EditableChoice } from './editable-choice';
import { ViolationCatalogManager } from './violation-catalog';
import { ViolationCodeLookup } from './violation-code-lookup';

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
  onSelect: (entry: ViolationEntry, method: 'select' | 'popular' | 'catalog') => void;
  onSearch: () => void;
}) {
  const entries = catalog.ranked.map(({ entry }) => entry);
  const common = catalog.ranked.filter(({ count }) => count > 0).slice(0, 5);
  const basis = violationReferenceDetails[code];
  return (
    <div className="space-y-3 pt-1">
      <label className="block text-sm font-medium" htmlFor="case-violationType">
        举报行为
      </label>
      <EditableChoice
        id="case-violationType"
        value={name}
        options={entries.map(violationLabel)}
        placeholder="搜索代码、行为，或自行填写"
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
            entries.find((item) => violationLabel(item) === value);
          if (entry) onSelect(entry, 'select');
          else onType(value);
        }}
      />
      {compact && common.length > 0 && (
        <fieldset className="flex flex-wrap gap-1.5 pt-0.5">
          <legend className="sr-only">常用举报行为</legend>
          {common.map(({ entry }) => (
            <Button
              type="button"
              size="sm"
              variant="outline"
              key={entry.id}
              onClick={() => onSelect(entry, 'popular')}
            >
              {entry.name}
            </Button>
          ))}
        </fieldset>
      )}
      {compact ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer py-1">
            {code ? '候选代码 ' + code + ' · 查看依据' : '查询代码依据'}
          </summary>
          {basis && (
            <p className="py-1">
              {basis.behavior} · {basis.basis} · 罚款 {basis.fineYuan} 元，记{' '}
              {basis.points} 分
            </p>
          )}
          {code.includes('或') && <p>具体分支由审核确定</p>}
          <a
            className="text-primary underline"
            href={officialViolationSource}
            target="_blank"
            rel="noreferrer"
          >
            官方代码表（2022）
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
          <ViolationCodeLookup entries={entries} onSelect={entry=>onSelect(entry,'catalog')} />
        </div>
      )}
      <ViolationCatalogManager
        catalog={catalog}
        compact
        initial={{ code, name }}
        onSelect={entry=>onSelect(entry,'catalog')}
      />
    </div>
  );
}
