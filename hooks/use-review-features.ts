'use client';
import { useCallback, useEffect, useState } from 'react';
import {
  classicReview,
  readReviewFeatures,
  type ReviewFeature,
} from '../lib/review/rollout';

export function useReviewFeatures() {
  const [features, setFeatures] = useState(classicReview);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/local/review-features', { signal });
      if (!response.ok) throw Error();
      const value = await response.json();
      if (!signal?.aborted) {
        setFeatures(readReviewFeatures(value));
        setReady(true);
        setError('');
      }
    } catch {
      if (!signal?.aborted) setError('无法读取研判设置');
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void load(controller.signal);
    });
    return () => controller.abort();
  }, [load]);
  const update = async (feature: ReviewFeature, enabled: boolean) => {
    setSaving(true);
    try {
      const response = await fetch('/api/local/review-features', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ feature, enabled }),
      });
      if (!response.ok) throw Error();
      setFeatures(readReviewFeatures(await response.json()));
      setError('');
    } catch {
      setError('设置保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };
  return { features, ready, saving, error, update, load };
}
