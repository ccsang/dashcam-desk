'use client';
import * as React from 'react';
import { Combobox as ComboboxPrimitive } from '@base-ui/react';
import { Button } from './ui/button';
import {
  Combobox,
  ComboboxInput,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxEmpty,
} from './ui/combobox';

const DEFAULT_MAX_VISIBLE = 80;

/** Free input remains authoritative; choosing a suggestion is explicit. */
export function EditableChoice({
  id,
  value,
  options,
  searchTerms,
  maxVisible = DEFAULT_MAX_VISIBLE,
  onChange,
  onSearch,
  placeholder,
  clearLabel,
  triggerLabel,
}: {
  id: string;
  value: string;
  options: string[];
  searchTerms?: string[];
  maxVisible?: number;
  onChange: (value: string, method: 'typing' | 'candidate' | 'clear') => void;
  onSearch?: () => void;
  placeholder: string;
  clearLabel?: string;
  triggerLabel?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [searching, setSearching] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const { contains } = ComboboxPrimitive.useFilter();
  const query = value.trim();
  const filteredAll = React.useMemo(() => {
    if (!searching || !query) return options;
    return options.filter((option, index) => {
      if (contains(option, query)) return true;
      const extra = searchTerms?.[index];
      return Boolean(extra && contains(extra, query));
    });
  }, [searching, query, options, searchTerms, contains]);
  const filtered = React.useMemo(
    () =>
      filteredAll.length > maxVisible
        ? filteredAll.slice(0, maxVisible)
        : filteredAll,
    [filteredAll, maxVisible],
  );
  return (
    <Combobox
      items={options}
      filteredItems={filtered}
      inputValue={value}
      value={options.includes(value) ? value : null}
      open={open}
      onOpenChange={(next, details) => {
        setOpen(next);
        if (!next || details.reason === 'trigger-press') setSearching(false);
      }}
      onInputValueChange={(text, details) => {
        if (
          details.reason === 'input-change' ||
          (details.reason === 'input-clear' &&
            ['input', 'change', 'keydown'].includes(details.event.type))
        ) {
          if (!searching) {
            onSearch?.();
            setSearching(true);
          }
          onChange(text, 'typing');
          setOpen(true);
        }
      }}
      onValueChange={(text) => {
        if (text !== null) {
          onChange(text, 'candidate');
          setSearching(false);
          setOpen(false);
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ComboboxInput
          ref={input}
          id={id}
          placeholder={placeholder}
          triggerLabel={triggerLabel}
          className="h-10 min-w-0 flex-1"
        />
        {clearLabel ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-10 shrink-0"
            aria-label={clearLabel}
            onClick={() => {
              onChange('', 'clear');
              setSearching(false);
              setOpen(false);
              input.current?.focus();
            }}
          >
            清除
          </Button>
        ) : null}
      </div>
      <ComboboxContent>
        <ComboboxEmpty>无匹配项，可直接输入</ComboboxEmpty>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
            </ComboboxItem>
          )}
        </ComboboxList>
        {filteredAll.length > maxVisible ? (
          <p className="border-t border-border px-2.5 py-1.5 text-[11px] text-muted-foreground">
            显示前 {maxVisible} / {filteredAll.length} 条，输入代码或关键词精确筛选
          </p>
        ) : null}
      </ComboboxContent>
    </Combobox>
  );
}
