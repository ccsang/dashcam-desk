'use client';

import * as React from 'react';
import {
  measureIndicatorGeometry,
  shouldAnimateIndicator,
  type IndicatorGeometry,
  type IndicatorSyncKind,
} from '@/lib/ui/sliding-indicator';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Synchronizes a shared sliding indicator directly via CSS custom properties and data attributes
 * so initial mount, window resize, and reduced-motion changes never trigger spurious motion.
 */
export function useSlidingIndicator<T extends HTMLElement>({
  enabled,
  activeKey,
  activeSelector,
}: {
  enabled: boolean;
  activeKey: string | null;
  activeSelector: string;
}) {
  const containerRef = React.useRef<T | null>(null);
  const indicatorRef = React.useRef<HTMLSpanElement | null>(null);
  const lastKeyRef = React.useRef<string | null>(null);
  const lastGeometryRef = React.useRef<IndicatorGeometry | null>(null);
  const lastSelectionAtRef = React.useRef<number>(0);

  const sync = React.useCallback(
    (kindOverride?: IndicatorSyncKind, preserveActiveAnimation = false) => {
      const container = containerRef.current;
      const indicator = indicatorRef.current;
      if (!container || !indicator) return;

      const reducedMotion = prefersReducedMotion();
      if (!enabled || reducedMotion) {
        delete container.dataset.indicatorReady;
        delete container.dataset.indicatorAnimate;
        indicator.hidden = true;
        lastGeometryRef.current = null;
        if (!enabled) lastKeyRef.current = null;
        return;
      }

      const target = container.querySelector<HTMLElement>(activeSelector);
      const containerRect = container.getBoundingClientRect();
      const geometry = target
        ? measureIndicatorGeometry(target.getBoundingClientRect(), {
            left: containerRect.left,
            top: containerRect.top,
            clientLeft: container.clientLeft,
            clientTop: container.clientTop,
            scrollLeft: container.scrollLeft,
            scrollTop: container.scrollTop,
          })
        : null;

      if (!geometry) {
        delete container.dataset.indicatorReady;
        delete container.dataset.indicatorAnimate;
        indicator.hidden = true;
        lastGeometryRef.current = null;
        return;
      }

      const kind: IndicatorSyncKind =
        kindOverride ??
        (lastKeyRef.current === null || lastGeometryRef.current === null
          ? 'initial'
          : lastKeyRef.current !== activeKey
            ? 'selection-change'
            : 'layout-sync');

      const animate = shouldAnimateIndicator(
        kind,
        reducedMotion,
        lastGeometryRef.current,
        geometry,
      );

      indicator.style.setProperty('--indicator-x', `${geometry.x}px`);
      indicator.style.setProperty('--indicator-y', `${geometry.y}px`);
      indicator.style.setProperty('--indicator-w', `${geometry.width}px`);
      indicator.style.setProperty('--indicator-h', `${geometry.height}px`);
      indicator.hidden = false;
      container.dataset.indicatorReady = 'true';

      if (animate) {
        container.dataset.indicatorAnimate = 'true';
        lastSelectionAtRef.current = performance.now();
      } else if (!preserveActiveAnimation) {
        delete container.dataset.indicatorAnimate;
      }

      lastKeyRef.current = activeKey;
      lastGeometryRef.current = geometry;
    },
    [enabled, activeKey, activeSelector],
  );

  const syncRef = React.useRef(sync);

  React.useLayoutEffect(() => {
    syncRef.current = sync;
    sync();
  }, [sync]);

  React.useEffect(() => {
    const container = containerRef.current;
    const indicator = indicatorRef.current;
    if (!enabled || !container) return;

    let readyToObserve = false;
    const frameId = requestAnimationFrame(() => {
      readyToObserve = true;
    });

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        if (!readyToObserve) return;
        const containerResized = entries.some((entry) => entry.target === container);
        const withinSelectionWindow =
          !containerResized && performance.now() - lastSelectionAtRef.current < 80;
        syncRef.current('layout-sync', withinSelectionWindow);
      });
      observer.observe(container);
      for (const child of container.children) {
        if (child !== indicator) observer.observe(child);
      }
    }

    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionChange = () => syncRef.current('layout-sync');
    media?.addEventListener('change', onMotionChange);

    return () => {
      cancelAnimationFrame(frameId);
      observer?.disconnect();
      media?.removeEventListener('change', onMotionChange);
    };
  }, [enabled]);

  return { containerRef, indicatorRef };
}
