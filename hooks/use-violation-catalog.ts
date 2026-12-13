'use client';
import * as React from 'react';
import {
  defaultViolationCatalog,
  parseViolationCatalog,
  rankViolationEntries,
  type SubmittedBehaviorCount,
  type ViolationEntry,
} from '../lib/review/violation-catalog';
type CatalogResponse = {
  entries: unknown;
  submitted?: SubmittedBehaviorCount[];
  revision: string;
  error?: { message?: string };
};

async function readCatalog(signal?: AbortSignal) {
  const response = await fetch('/api/local/violation-catalog', {
    signal: AbortSignal.any([
      AbortSignal.timeout(15000),
      ...(signal ? [signal] : []),
    ]),
  });
  const data = (await response.json()) as CatalogResponse;
  if (!response.ok) throw Error(data.error?.message ?? '无法读取违章设置。');
  return data;
}

export function useViolationCatalog() {
  const [entries, setEntries] = React.useState(defaultViolationCatalog);
  const [submitted, setSubmitted] = React.useState<SubmittedBehaviorCount[]>(
    [],
  );
  const ranked = React.useMemo(
    () => rankViolationEntries(entries, submitted),
    [entries, submitted],
  );
  const [revision, setRevision] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const load = React.useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const data = await readCatalog(signal);
      if (signal?.aborted) return;
      if (typeof data.revision !== 'string') throw Error('违章设置响应无效。');
      setEntries(parseViolationCatalog(data.entries));
      setSubmitted(Array.isArray(data.submitted) ? data.submitted : []);
      setRevision(data.revision);
    } catch (e) {
      if (!signal?.aborted)
        setError(e instanceof Error ? e.message : '无法读取违章设置。');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  React.useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal);
    });
    return () => controller.abort();
  }, [load]);
  const refreshUsage = React.useCallback(async (signal: AbortSignal) => {
    try {
      const data = await readCatalog(signal);
      if (!signal.aborted && Array.isArray(data.submitted))
        setSubmitted(data.submitted);
    } catch {
      /* Keep the last ranking through a temporary local service disconnect. */
    }
  }, []);
  const save = async (next: ViolationEntry[]) => {
    if (revision === null || loading || saving)
      throw Error('请等待违章设置读取完成，或重新读取。');
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/local/violation-catalog', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          entries: parseViolationCatalog(next),
          revision,
        }),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await response.json()) as CatalogResponse;
      if (!response.ok)
        throw Error(data.error?.message ?? '无法保存违章设置。');
      if (typeof data.revision !== 'string') throw Error('违章设置响应无效。');
      setEntries(parseViolationCatalog(data.entries));
      setSubmitted(Array.isArray(data.submitted) ? data.submitted : []);
      setRevision(data.revision);
    } finally {
      setSaving(false);
    }
  };
  return {
    entries,
    ranked,
    loading,
    saving,
    error,
    ready: revision !== null && !loading,
    load,
    refreshUsage,
    save,
  };
}
export type ViolationCatalogController = ReturnType<typeof useViolationCatalog>;
