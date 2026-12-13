import {featureUsed,flushUsage,measuredWorkflow} from '../lib/telemetry/client';
import * as React from 'react';

import type { ReviewDraft, ReviewRecord } from '@/lib/review/document';
import {
  parseRecoveryEnvelope,
  reviewDraftsEqual,
  stableJson,
  type ParsedRecoveryDraft,
  type RecoveryConflict,
  type RecoveryDraftEnvelope,
  type RecoveryRestoreOutcome,
} from '@/lib/review/recovery';

export interface ReviewRecoveryCurrent {
  eventId: string;
  draft: ReviewDraft;
}

export interface ReviewRecoveryRestoreInput {
  eventId: string;
  draft: ReviewDraft;
  envelope: ParsedRecoveryDraft;
  latest: ReviewRecord | null;
}

export interface ReviewRecoveryOptions {
  /** The draft currently displayed by the review editor. */
  current: ReviewRecoveryCurrent | null;
  /** Flush the editor's revisioned save queue and report whether it committed. */
  flush: () => Promise<boolean>;
  getSaveError?: () => string | null;
  fetchLatest?: (eventId: string) => Promise<ReviewRecord | null>;
  onRestore: (input: ReviewRecoveryRestoreInput) => void | Promise<void>;
  onCloseAccepted?: (value: { status: 'saved' | 'recovery' | 'discarded'; recoveryId?: string }) => void;
  enabled?: boolean;
}

export type RecoveryCompareResult =
  | { status: 'same'; latest: ReviewRecord | null }
  | { status: 'conflict'; latest: ReviewRecord }
  | { status: 'unavailable'; latest: null };

export interface ReviewRecoveryController {
  isDesktop: boolean;
  drafts: RecoveryDraftEnvelope[];
  loading: boolean;
  busyId: string | null;
  error: string | null;
  conflict: RecoveryConflict | null;
  refresh: () => Promise<void>;
  /** Save the current editor value as a durable recovery draft without quitting. */
  persistCurrent: (reason?: string) => Promise<ParsedRecoveryDraft | null>;
  restore: (id: string) => Promise<RecoveryRestoreOutcome>;
  resolveConflict: (choice: 'local' | 'saved' | 'cancel') => Promise<RecoveryRestoreOutcome | null>;
  deleteDraft: (id: string) => Promise<boolean>;
  compareLatest: (eventId: string, draft: ReviewDraft) => Promise<RecoveryCompareResult>;
}

const CLOSE_FLUSH_FALLBACK_MS = 7_500;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function withDeadline<T>(
  task: () => Promise<T>,
  deadlineAt?: number,
): Promise<{ timedOut: boolean; value?: T; error?: unknown }> {
  const remaining = Number.isFinite(deadlineAt)
    ? Math.max(0, (deadlineAt as number) - Date.now() - 100)
    : CLOSE_FLUSH_FALLBACK_MS;
  return new Promise((resolve) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, remaining);
    Promise.resolve()
      .then(task)
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          globalThis.clearTimeout(timer);
          resolve({ timedOut: false, value });
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          globalThis.clearTimeout(timer);
          resolve({ timedOut: false, error });
        },
      );
  });
}

function recoveryId(value: string): string {
  // The preload performs the strict UUID/path validation. Keeping this
  // boundary opaque lets the hook also work with an injected test adapter.
  return value;
}

function sameCurrent(left: ReviewRecoveryCurrent | null, right: ReviewRecoveryCurrent): boolean {
  return Boolean(
    left &&
      left.eventId === right.eventId &&
      reviewDraftsEqual(left.draft, right.draft),
  );
}

export function useReviewRecovery(options: ReviewRecoveryOptions): ReviewRecoveryController {
  const enabled = options.enabled ?? true;
  const desktop = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
  const [drafts, setDrafts] = React.useState<RecoveryDraftEnvelope[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState<RecoveryConflict | null>(null);

  const currentRef = React.useRef(options.current);
  const flushRef = React.useRef(options.flush);
  const saveErrorRef = React.useRef(options.getSaveError);
  const fetchLatestRef = React.useRef(options.fetchLatest);
  const onRestoreRef = React.useRef(options.onRestore);
  const onCloseAcceptedRef = React.useRef(options.onCloseAccepted);
  const mountedRef = React.useRef(true);
  const conflictRef = React.useRef<RecoveryConflict | null>(null);
  const operationRef = React.useRef(0);

  // Layout effects run before browser/Electron events can be delivered after
  // a commit, so the close handler sees the latest editor callbacks without
  // reading mutable refs during render.
  React.useLayoutEffect(() => {
    currentRef.current = options.current;
    flushRef.current = options.flush;
    saveErrorRef.current = options.getSaveError;
    fetchLatestRef.current = options.fetchLatest;
    onRestoreRef.current = options.onRestore;
    onCloseAcceptedRef.current = options.onCloseAccepted;
  }, [options]);

  const refresh = React.useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
    if (!api || !enabled) {
      if (mountedRef.current) setDrafts([]);
      return;
    }
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const values = await api.listRecoveryDrafts();
      const parsed: RecoveryDraftEnvelope[] = [];
      for (const value of Array.isArray(values) ? values : []) {
        try {
          // Validate the complete draft before exposing even its metadata.
          parseRecoveryEnvelope(value);
          parsed.push(value);
        } catch {
          // A malformed file is ignored rather than rendered as trusted data.
        }
      }
      if (mountedRef.current) setDrafts(parsed);
    } catch (failure) {
      if (mountedRef.current) setError(errorMessage(failure, '无法读取恢复草稿。'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [enabled]);

  React.useEffect(() => {
    mountedRef.current = true;
    if (!enabled || !desktop) return () => { mountedRef.current = false; };

    void Promise.resolve().then(refresh);
    const unsubscribeClose = desktop.onCloseRequested(async (request) => {
      const flushBeforeClose = () => flushUsage(request.deadlineAt === undefined
        ? 200
        : Math.min(200, Math.max(0, request.deadlineAt - Date.now() - 250)));
      const current = currentRef.current;
      if (!current) {
        void desktop.cacheRecoveryDraft(null).catch(() => undefined);
        await flushBeforeClose();
        return { status: 'saved' as const };
      }

      // Fire this independently. A stalled IPC call must not prevent the
      // flush from starting, and the native process also has this snapshot as
      // a fallback if the renderer stops responding altogether.
      void desktop
        .cacheRecoveryDraft({ eventId: current.eventId, draft: current.draft })
        .catch(() => undefined);
      const result = await withDeadline(() => flushRef.current(), request.deadlineAt);
      const latest = currentRef.current;
      const changedDuringFlush = latest ? !sameCurrent(latest, current) : false;
      if (!result.timedOut && result.value === true && !changedDuringFlush) {
        void desktop.cacheRecoveryDraft(null).catch(() => undefined);
        await flushBeforeClose();
        return { status: 'saved' as const };
      }

      const failedCurrent = latest ?? current;
      featureUsed('review_save','close',failedCurrent.eventId,{outcome:'failed',reason:result.timedOut?'unavailable':'conflict'});
      return {
        status: 'failed' as const,
        eventId: failedCurrent.eventId,
        draft: failedCurrent.draft,
        timedOut: result.timedOut,
        message: result.timedOut
          ? '保存请求超时，已保留当前编辑内容。'
          : errorMessage(result.error, saveErrorRef.current?.() ?? '复核内容尚未保存。'),
      };
    });
    const unsubscribeAccepted = desktop.onCloseAccepted((value) => {
      onCloseAcceptedRef.current?.(value);
    });
    return () => {
      mountedRef.current = false;
      unsubscribeClose();
      unsubscribeAccepted();
    };
  }, [desktop, enabled, refresh]);

  const currentJson = options.current
    ? `${options.current.eventId}:${stableJson(options.current.draft)}`
    : '';
  React.useEffect(() => {
    if (!enabled || !desktop) return;
    const current = currentRef.current;
    const operation = current
      ? desktop.cacheRecoveryDraft({ eventId: current.eventId, draft: current.draft })
      : desktop.cacheRecoveryDraft(null);
    void operation.catch(() => undefined);
  }, [currentJson, desktop, enabled]);

  React.useEffect(() => () => {
    mountedRef.current = false;
  }, []);

  async function persistCurrent(reason = 'manual-recovery'): Promise<ParsedRecoveryDraft | null> {
    const api = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
    const current = currentRef.current;
    if (!api || !current) return null;
    setError(null);
    try {
      const {raw,envelope} = await measuredWorkflow('recovery','save',current.eventId,async () => {
        const raw = await api.persistRecoveryDraft({eventId:current.eventId,draft:current.draft,reason});
        return {raw,envelope:parseRecoveryEnvelope(raw)};
      });
      if (mountedRef.current) {
        setDrafts((existing) => [
          raw,
          ...existing.filter((item) => item.id !== raw.id),
        ]);
      }
      return envelope;
    } catch (failure) {
      if (mountedRef.current) setError(errorMessage(failure, '无法保存恢复草稿。'));
      return null;
    }
  }

  async function conflictAfterFailedRestore(
    envelope: ParsedRecoveryDraft,
    operation: number,
  ): Promise<RecoveryRestoreOutcome | null> {
    if (operationRef.current !== operation) return { status: 'failed', message: '恢复操作已取消。' };
    const loader = fetchLatestRef.current;
    if (!loader) return null;
    const latest = await loader(envelope.eventId).catch(() => null);
    if (
      operationRef.current !== operation ||
      !latest ||
      reviewDraftsEqual(latest.draft, envelope.draft)
    ) {
      return null;
    }
    const nextConflict = { envelope, latest } satisfies RecoveryConflict;
    conflictRef.current = nextConflict;
    if (mountedRef.current) setConflict(nextConflict);
    return { status: 'conflict', conflict: nextConflict };
  }

  const deleteDraft = React.useCallback(async (id: string) => {
    const api = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
    if (!api) return false;
    setBusyId(id);
    setError(null);
    try {
      const removed = await measuredWorkflow('recovery','delete','desktop',()=>api.deleteRecoveryDraft(recoveryId(id)),
        {source:'library'},ok=>ok?{}:{outcome:'failed',reason:'missing'});
      if (removed && mountedRef.current) {
        setDrafts((current) => current.filter((item) => item.id !== id));
      }
      return removed;
    } catch (failure) {
      if (mountedRef.current) setError(errorMessage(failure, '无法删除恢复草稿。'));
      return false;
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  }, []);

  async function restore(id: string): Promise<RecoveryRestoreOutcome> {
    const api = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
    if (!api) return { status: 'failed', message: '当前运行环境不支持恢复草稿。' };
    const operation = ++operationRef.current;
    setBusyId(id);
    setError(null);
    try {
      const envelope = parseRecoveryEnvelope(await api.readRecoveryDraft(recoveryId(id)));
      featureUsed('recovery','restore',envelope.eventId,{source:'library'});
      const latest = fetchLatestRef.current ? await fetchLatestRef.current(envelope.eventId) : null;
      if (operationRef.current !== operation) return { status: 'failed', message: '恢复操作已取消。' };
      if (latest && !reviewDraftsEqual(latest.draft, envelope.draft)) {
        const nextConflict = { envelope, latest } satisfies RecoveryConflict;
        conflictRef.current = nextConflict;
        if (mountedRef.current) setConflict(nextConflict);
        featureUsed('recovery','restore',envelope.eventId,{source:'library',outcome:'blocked',reason:'conflict'});
        return { status: 'conflict', conflict: nextConflict };
      }
      try {
        await onRestoreRef.current({ eventId: envelope.eventId, draft: envelope.draft, envelope, latest });
      } catch (failure) {
        const conflictOutcome = await conflictAfterFailedRestore(envelope, operation);
        if (conflictOutcome) return conflictOutcome;
        throw failure;
      }
      if (operationRef.current !== operation) return { status: 'failed', message: '恢复操作已取消。' };
      await api.deleteRecoveryDraft(envelope.id);
      if (mountedRef.current) {
        setDrafts((current) => current.filter((item) => item.id !== envelope.id));
        setConflict(null);
      }
      conflictRef.current = null;
      featureUsed('recovery','restore',envelope.eventId,{source:'library',outcome:'success'});
      return { status: 'restored', envelope, latest };
    } catch (failure) {
      featureUsed('recovery','restore','desktop',{source:'library',outcome:'failed',reason:'request_error'});
      const message = errorMessage(failure, '无法恢复本地复核草稿。');
      if (mountedRef.current) setError(message);
      return { status: 'failed', message };
    } finally {
      if (mountedRef.current && operationRef.current === operation) setBusyId(null);
    }
  }

  async function resolveConflict(
    choice: 'local' | 'saved' | 'cancel',
  ): Promise<RecoveryRestoreOutcome | null> {
    const pending = conflictRef.current;
    if (!pending) return null;
    const action = choice === 'local' ? 'resolve_local' : choice === 'saved' ? 'resolve_saved' : 'cancel';
    featureUsed('recovery',action,pending.envelope.eventId,{source:'library',...(choice==='cancel'?{outcome:'cancelled'}:{})});
    if (choice === 'cancel') {
      operationRef.current += 1;
      conflictRef.current = null;
      if (mountedRef.current) {
        setConflict(null);
        setBusyId(null);
      }
      return null;
    }
    const api = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
    if (!api) return { status: 'failed', message: '当前运行环境不支持恢复草稿。' };
    const operation = ++operationRef.current;
    setBusyId(pending.envelope.id);
    setError(null);
    try {
      if (choice === 'local') {
        try {
          await onRestoreRef.current({
            eventId: pending.envelope.eventId,
            draft: pending.envelope.draft,
            envelope: pending.envelope,
            latest: pending.latest,
          });
        } catch (failure) {
          const conflictOutcome = await conflictAfterFailedRestore(pending.envelope, operation);
          if (conflictOutcome) return conflictOutcome;
          throw failure;
        }
      }
      if (operationRef.current !== operation) return { status: 'failed', message: '恢复操作已取消。' };
      await api.deleteRecoveryDraft(pending.envelope.id);
      if (mountedRef.current) {
        setDrafts((current) => current.filter((item) => item.id !== pending.envelope.id));
        setConflict(null);
      }
      conflictRef.current = null;
      featureUsed('recovery',action,pending.envelope.eventId,{source:'library',outcome:'success'});
      return choice === 'local'
        ? { status: 'restored', envelope: pending.envelope, latest: pending.latest }
        : { status: 'discarded', envelope: pending.envelope, latest: pending.latest };
    } catch (failure) {
      featureUsed('recovery',action,pending.envelope.eventId,{source:'library',outcome:'failed',reason:'request_error'});
      const message = errorMessage(failure, '无法处理恢复冲突。');
      if (mountedRef.current) setError(message);
      return { status: 'failed', message };
    } finally {
      if (mountedRef.current && operationRef.current === operation) setBusyId(null);
    }
  }

  async function compareLatest(
    eventId: string,
    draft: ReviewDraft,
  ): Promise<RecoveryCompareResult> {
    const loader = fetchLatestRef.current;
    if (!loader) return { status: 'unavailable', latest: null };
    try {
      const latest = await loader(eventId);
      if (!latest || reviewDraftsEqual(latest.draft, draft)) return { status: 'same', latest };
      return { status: 'conflict', latest };
    } catch {
      return { status: 'unavailable', latest: null };
    }
  }

  return {
    isDesktop: Boolean(desktop && enabled),
    drafts,
    loading,
    busyId,
    error,
    conflict,
    refresh,
    persistCurrent,
    restore,
    resolveConflict,
    deleteDraft,
    compareLatest,
  };
}
