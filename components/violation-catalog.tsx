'use client';
import * as React from 'react';
import { Plus, Pencil, Trash2, Search } from 'lucide-react';
import type { ViolationCatalogController } from '../hooks/use-violation-catalog';
import {
  isBuiltinViolationId,
  violationLabel,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
import { ViolationCodeLookup } from './violation-code-lookup';
import {
  platformViolationTypes,
} from '../lib/submission/catalog';
import { violationSearchAliases } from '../lib/ui/violation-options';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from './ui/select';
import { TaskFeedback } from './task-feedback';

export function ReportCategorySelect({
  value,
  onChange,
  label,
  disabled,
}: {
  value: ViolationEntry['reportType'];
  onChange: (value: ViolationEntry['reportType']) => void;
  label: string;
  disabled?: boolean;
}) {
  const items = [
    { value: 'unset', label: '提交时选择' },
    ...platformViolationTypes.map((item) => ({
      value: String(item.value),
      label: item.label,
    })),
  ];
  return (
    <Select
      items={items}
      value={value === null ? 'unset' : String(value)}
      disabled={disabled}
      onValueChange={(value) => {
        if (value !== null)
          onChange(
            value === 'unset'
              ? null
              : (Number(value) as ViolationEntry['reportType']),
          );
      }}
    >
      <SelectTrigger aria-label={label} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ViolationCatalogManager({
  catalog,
  initial,
  onSelect,
  compact = false,
}: {
  catalog: ViolationCatalogController;
  initial?: { code: string; name: string };
  onSelect?: (entry: ViolationEntry) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ViolationEntry | null>(null);
  const [error, setError] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [onlyConfigured, setOnlyConfigured] = React.useState(false);
  const [limit, setLimit] = React.useState(80);
  const [saved, setSaved] = React.useState(false);
  const formId = React.useId();
  const current = catalog.entries.find((entry) =>
    initial?.code
      ? entry.code === initial.code
      : initial?.name && entry.name === initial.name,
  );
  const begin = (entry?: ViolationEntry) => {
    setEditing(
      entry
        ? { ...entry }
        : {
            id: crypto.randomUUID(),
            code: initial?.code ?? '',
            name: initial?.name ?? '',
            reportType: null,
          },
    );
    setError('');
    setSaved(false);
  };
  const save = async () => {
    if (!editing || catalog.saving) return;
    setError('');
    try {
      const entry = {
        ...editing,
        code: editing.code.trim().toUpperCase(),
        name: editing.name.trim(),
      };
      const next = catalog.entries.some((item) => item.id === entry.id)
        ? catalog.entries.map((item) => (item.id === entry.id ? entry : item))
        : [...catalog.entries, entry];
      await catalog.save(next);
      setEditing(null);
      setSaved(true);
      onSelect?.(entry);
      if (compact) setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败。');
    }
  };
  const remove = async (entry: ViolationEntry) => {
    setError('');
    try {
      await catalog.save(
        catalog.entries.filter((item) => item.id !== entry.id),
      );
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : '移除失败。');
    }
  };
  const normalizedQuery = query.trim().toLowerCase();
  const rows = React.useMemo(
    () =>
      catalog.entries.filter((entry) => {
        if (onlyConfigured && entry.reportType === null && isBuiltinViolationId(entry.id)) {
          return false;
        }
        if (!normalizedQuery) return true;
        if (violationLabel(entry).toLowerCase().includes(normalizedQuery)) return true;
        const aliases = entry.aliases ?? violationSearchAliases[entry.code];
        return Boolean(
          aliases?.some((alias) => alias.toLowerCase().includes(normalizedQuery)),
        );
      }),
    [catalog.entries, onlyConfigured, normalizedQuery],
  );
  const visibleRows = rows.slice(0, limit);
  return (
    <>
      <Button
        variant={compact ? 'ghost' : 'outline'}
        size="sm"
        disabled={!catalog.ready || catalog.saving}
        onClick={() => {
          setOpen(true);
          setError('');
          setSaved(false);
          setQuery('');
          setLimit(80);
          if (compact) begin(current);
          else setEditing(null);
        }}
      >
        <Plus />
        {compact ? (current ? '编辑违章' : '自定义违章') : '管理违章与举报类别'}
      </Button>
      {catalog.loading && !compact ? (
        <TaskFeedback label="读取违章设置" className="mt-2" />
      ) : null}
      {catalog.error ? (
        <div role="alert" className="mt-2 text-xs text-destructive">
          {catalog.error}
          <Button size="sm" variant="ghost" onClick={() => void catalog.load()}>
            重新读取
          </Button>
        </div>
      ) : null}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!catalog.saving) setOpen(value);
        }}
      >
        <DialogContent
          className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"
          showCloseButton={!catalog.saving}
        >
          <DialogTitle>
            {editing
              ? catalog.entries.some((entry) => entry.id === editing.id)
                ? '编辑违章'
                : '新增违章'
              : '违章与举报类别'}
          </DialogTitle>
          <DialogDescription>
            保存到本机，供之后的案件复用。举报类别用于平台自动提交。
          </DialogDescription>
          {editing ? (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label htmlFor={`${formId}-name`} className="grid gap-2 text-sm">
                违章名称
                <Input
                  id={`${formId}-name`}
                  value={editing.name}
                  maxLength={200}
                  disabled={catalog.saving}
                  onChange={(e) =>
                    setEditing({ ...editing, name: e.target.value })
                  }
                  placeholder="例如：高速公路行车道上违法停车"
                />
              </label>
              <label htmlFor={`${formId}-code`} className="grid gap-2 text-sm">
                违章代码（可选）
                <Input
                  id={`${formId}-code`}
                  value={editing.code}
                  maxLength={80}
                  disabled={catalog.saving}
                  onChange={(e) =>
                    setEditing({ ...editing, code: e.target.value })
                  }
                  placeholder="例如：49010"
                />
              </label>
              <div className="grid gap-2 text-sm">
                <span>平台举报类别</span>
                <ReportCategorySelect
                  label="自定义违章的举报类别"
                  value={editing.reportType}
                  onChange={(value) =>
                    setEditing({ ...editing, reportType: value })
                  }
                  disabled={catalog.saving}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <ViolationCodeLookup entries={catalog.entries} />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={catalog.saving}
                    onClick={() =>
                      compact ? setOpen(false) : setEditing(null)
                    }
                  >
                    取消
                  </Button>
                  <Button
                    type="submit"
                    disabled={catalog.saving || !editing.name.trim()}
                  >
                    {catalog.saving
                      ? '保存中…'
                      : onSelect
                        ? '保存并选用'
                        : '保存'}
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-48 flex-1">
                  <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                  <Input
                    aria-label="搜索违章设置"
                    className="pl-8"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setLimit(80);
                    }}
                    placeholder="搜索代码、行为或俗称"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={onlyConfigured ? 'secondary' : 'outline'}
                  onClick={() => {
                    setOnlyConfigured((v) => !v);
                    setLimit(80);
                  }}
                >
                  {onlyConfigured ? '仅显示已配置类别/自定义' : '全部条目'}
                </Button>
                <Button
                  size="sm"
                  onClick={() => begin()}
                  disabled={catalog.saving}
                >
                  <Plus />
                  新增
                </Button>
              </div>
              <div className="max-h-[48dvh] overflow-y-auto rounded-lg border border-border">
                {visibleRows.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center gap-3 border-b border-border p-3 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm" title={entry.name}>
                        {entry.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {entry.code || '无代码'}
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {platformViolationTypes.find(
                        (item) => item.value === entry.reportType,
                      )?.label ?? '提交时选择'}
                    </span>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`编辑${entry.name}`}
                      disabled={catalog.saving}
                      onClick={() => begin(entry)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`移除${entry.name}`}
                      disabled={catalog.saving}
                      onClick={() => void remove(entry)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                {rows.length > visibleRows.length ? (
                  <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs text-muted-foreground">
                    <span>
                      已显示 {visibleRows.length} / {rows.length} 条
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setLimit((n) => n + 80)}
                    >
                      加载更多
                    </Button>
                  </div>
                ) : null}
                {!rows.length ? (
                  <p className="p-4 text-sm text-muted-foreground">
                    没有匹配的违章
                  </p>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                修改类别只影响新提交任务；已提交记录和历史案件内容保持原样。
              </p>
            </>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
              {error.includes('重新读取') ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void catalog.load()}
                >
                  重新读取
                </Button>
              ) : null}
            </p>
          ) : null}
          {saved && !editing ? (
            <output className="text-xs text-muted-foreground">已保存</output>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
