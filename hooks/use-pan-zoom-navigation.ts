'use client';

import * as React from 'react';
import type { ShortcutPreferences } from '../lib/review/shortcuts';
import {
  REVIEW_VIDEO_MAX_ZOOM,
  REVIEW_VIDEO_MIN_ZOOM,
  REVIEW_VIDEO_ZOOM_STEP,
  clampReviewVideoPan,
  clampReviewVideoZoom,
  panReviewVideoBy,
  panReviewVideoDirection,
  resolvePanZoomKeyAction,
  reviewPanCapabilities,
  wheelReviewVideoZoom,
  zoomReviewVideoAt,
  type PanCapabilities,
  type PanDirection,
  type VideoPan,
  type VideoViewportSize,
} from '../lib/review/video-viewport';

export type UsePanZoomNavigationOptions = {
  stageRef: React.RefObject<HTMLElement | null>;
  size: VideoViewportSize;
  /** Whether keyboard shortcuts are enabled on the stage. Defaults to true. */
  keyboardEnabled?: boolean;
  /** Whether wheel listener uses capture phase (matches ReviewVideoViewport). */
  wheelCapture?: boolean;
  /** Whether double-click stops propagation (matches ZoomableImage). */
  stopDoubleClickPropagation?: boolean;
  /** Optional zoom step delta (defaults to 0.25). */
  zoomStep?: number;
  /** Shared shortcut preferences governing character zoom/reset keys. */
  shortcutPreferences?: ShortcutPreferences;
  /** Optional callback invoked on pointer down before starting a drag. */
  onStagePointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
};

const EDGE_LABELS: Record<PanDirection, string> = {
  up: '已到达顶部边缘',
  down: '已到达底部边缘',
  left: '已到达左边缘',
  right: '已到达右边缘',
};

export type PanZoomNavigation = {
  zoom: number;
  pan: VideoPan;
  isPanning: boolean;
  announcement: string;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canReset: boolean;
  canPan: PanCapabilities;
  setZoomAndPan: (
    nextZoom: number,
    nextPan?: VideoPan,
    options?: { announce?: boolean },
  ) => void;
  zoomBy: (delta: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  reset: (options?: { announce?: boolean }) => void;
  panBy: (dx: number, dy: number) => void;
  panDirection: (direction: PanDirection, large?: boolean) => void;
  cancelDrag: () => void;
  stageHandlers: {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (event: React.PointerEvent<HTMLElement>) => void;
    onDoubleClick: (event: React.MouseEvent<HTMLElement>) => void;
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  };
};

/**
 * Shared zoom, pan, pointer-drag, wheel-zoom, and keyboard navigation state
 * for both `ZoomableImage` and `ReviewVideoViewport`.
 */
export function usePanZoomNavigation({
  stageRef,
  size,
  keyboardEnabled = true,
  wheelCapture = false,
  stopDoubleClickPropagation = false,
  zoomStep = REVIEW_VIDEO_ZOOM_STEP,
  shortcutPreferences,
  onStagePointerDown,
}: UsePanZoomNavigationOptions): PanZoomNavigation {
  const [zoom, setZoom] = React.useState(REVIEW_VIDEO_MIN_ZOOM);
  const [pan, setPan] = React.useState<VideoPan>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState('');

  const zoomRef = React.useRef(zoom);
  const panRef = React.useRef(pan);
  const sizeRef = React.useRef(size);

  React.useLayoutEffect(() => {
    sizeRef.current = size;
  }, [size]);

  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    dragging: boolean;
  } | null>(null);
  const suppressClickRef = React.useRef(false);

  const announce = React.useCallback((message: string) => {
    setAnnouncement((previous) =>
      previous === message ? `${message}\u200B` : message,
    );
  }, []);

  const setZoomAndPan = React.useCallback(
    (
      nextZoom: number,
      nextPan: VideoPan = panRef.current,
      options?: { announce?: boolean },
    ) => {
      const clampedZoom = clampReviewVideoZoom(nextZoom);
      const clampedPan = clampReviewVideoPan(nextPan, sizeRef.current, clampedZoom);
      const zoomChanged = clampedZoom !== zoomRef.current;
      zoomRef.current = clampedZoom;
      panRef.current = clampedPan;
      setZoom(clampedZoom);
      setPan(clampedPan);
      if (options?.announce && zoomChanged) {
        announce(`已缩放到 ${Math.round(clampedZoom * 100)}%`);
      }
    },
    [announce],
  );

  const reset = React.useCallback(
    (options?: { announce?: boolean }) => {
      const wasChanged =
        zoomRef.current !== REVIEW_VIDEO_MIN_ZOOM ||
        panRef.current.x !== 0 ||
        panRef.current.y !== 0;
      zoomRef.current = REVIEW_VIDEO_MIN_ZOOM;
      panRef.current = { x: 0, y: 0 };
      setZoom(REVIEW_VIDEO_MIN_ZOOM);
      setPan({ x: 0, y: 0 });
      setIsPanning(false);
      if (options?.announce !== false && wasChanged) {
        announce('已复位到 100%');
      }
    },
    [announce],
  );

  const zoomBy = React.useCallback(
    (delta: number) => {
      const nextZoom = clampReviewVideoZoom(zoomRef.current + delta);
      if (nextZoom === zoomRef.current) {
        announce(
          delta > 0
            ? `已达到最大缩放 ${Math.round(REVIEW_VIDEO_MAX_ZOOM * 100)}%`
            : `已达到最小缩放 ${Math.round(REVIEW_VIDEO_MIN_ZOOM * 100)}%`,
        );
        return;
      }
      setZoomAndPan(nextZoom, panRef.current, { announce: true });
    },
    [announce, setZoomAndPan],
  );

  const zoomIn = React.useCallback(() => zoomBy(zoomStep), [zoomBy, zoomStep]);
  const zoomOut = React.useCallback(() => zoomBy(-zoomStep), [zoomBy, zoomStep]);

  const panBy = React.useCallback((dx: number, dy: number) => {
    const nextPan = panReviewVideoBy(
      panRef.current,
      { x: dx, y: dy },
      sizeRef.current,
      zoomRef.current,
    );
    if (nextPan.x === panRef.current.x && nextPan.y === panRef.current.y) {
      return;
    }
    panRef.current = nextPan;
    setPan(nextPan);
  }, []);

  const panDirection = React.useCallback(
    (direction: PanDirection, large = false) => {
      if (zoomRef.current <= REVIEW_VIDEO_MIN_ZOOM) return;
      const result = panReviewVideoDirection(
        panRef.current,
        direction,
        sizeRef.current,
        zoomRef.current,
        large,
      );
      if (result.moved) {
        panRef.current = result.pan;
        setPan(result.pan);
      }
      if (result.atEdge) {
        announce(EDGE_LABELS[direction]);
      }
    },
    [announce],
  );

  const cancelDrag = React.useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && stageRef.current?.hasPointerCapture(drag.pointerId)) {
      stageRef.current.releasePointerCapture(drag.pointerId);
    }
    setIsPanning(false);
  }, [stageRef]);

  // Re-clamp pan whenever stage dimensions change.
  React.useEffect(() => {
    const clamped = clampReviewVideoPan(panRef.current, size, zoomRef.current);
    if (clamped.x === panRef.current.x && clamped.y === panRef.current.y) return;
    panRef.current = clamped;
    setPan(clamped);
  }, [size]);

  // Attach non-passive wheel listener for smooth zoom at cursor.
  React.useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const currentSize = sizeRef.current;
      if (currentSize.width <= 0 || currentSize.height <= 0) return;
      const rect = stage.getBoundingClientRect();
      const nextZoom = wheelReviewVideoZoom(
        zoomRef.current,
        event.deltaY,
        event.deltaMode,
        currentSize.height,
        event.ctrlKey || event.metaKey,
      );
      const next = zoomReviewVideoAt(
        zoomRef.current,
        nextZoom,
        panRef.current,
        currentSize,
        {
          x: event.clientX - rect.left - rect.width / 2,
          y: event.clientY - rect.top - rect.height / 2,
        },
      );
      setZoomAndPan(next.zoom, next.pan);
    };
    const options = wheelCapture
      ? ({ capture: true, passive: false } as const)
      : ({ passive: false } as const);
    stage.addEventListener('wheel', handleWheel, options);
    return () => stage.removeEventListener('wheel', handleWheel, options);
  }, [stageRef, wheelCapture, setZoomAndPan]);

  const onPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      suppressClickRef.current = false;
      onStagePointerDown?.(event);
      if (zoomRef.current <= REVIEW_VIDEO_MIN_ZOOM || event.button !== 0) return;
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        dragging: false,
      };
    },
    [onStagePointerDown],
  );

  const onPointerMove = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;

      const totalDistance = Math.hypot(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
      );
      if (!drag.dragging && totalDistance < 4) return;

      if (!drag.dragging) {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.dragging = true;
        suppressClickRef.current = true;
        setIsPanning(true);
      }
      const deltaX = event.clientX - drag.lastX;
      const deltaY = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      panBy(deltaX, deltaY);
      event.preventDefault();
    },
    [panBy],
  );

  const finishPointer = React.useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (
        drag.dragging &&
        event.currentTarget.hasPointerCapture(event.pointerId)
      ) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      setIsPanning(false);
    },
    [],
  );

  const onDoubleClick = React.useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      if (stopDoubleClickPropagation) event.stopPropagation();
      const targetZoom =
        zoomRef.current === REVIEW_VIDEO_MIN_ZOOM ? 2 : REVIEW_VIDEO_MIN_ZOOM;
      setZoomAndPan(targetZoom, { x: 0, y: 0 }, { announce: true });
    },
    [setZoomAndPan, stopDoubleClickPropagation],
  );

  const onClickCapture = React.useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (suppressClickRef.current) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickRef.current = false;
      }
    },
    [],
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!keyboardEnabled) return;
      const action = resolvePanZoomKeyAction({
        key: event.key,
        code: event.code,
        zoom: zoomRef.current,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        isComposing: event.nativeEvent.isComposing,
        defaultPrevented: event.defaultPrevented,
        zoomStep,
        shortcutPreferences,
      });
      if (!action) return;
      event.preventDefault();
      if (action.type === 'zoom') {
        zoomBy(action.delta);
      } else if (action.type === 'reset') {
        reset({ announce: true });
      } else {
        panDirection(action.direction, action.large);
      }
    },
    [keyboardEnabled, panDirection, reset, shortcutPreferences, zoomBy, zoomStep],
  );

  const canPan = React.useMemo(
    () => reviewPanCapabilities(pan, size, zoom),
    [pan, size, zoom],
  );

  return {
    zoom,
    pan,
    isPanning,
    announcement,
    canZoomIn: zoom < REVIEW_VIDEO_MAX_ZOOM,
    canZoomOut: zoom > REVIEW_VIDEO_MIN_ZOOM,
    canReset: zoom !== REVIEW_VIDEO_MIN_ZOOM || pan.x !== 0 || pan.y !== 0,
    canPan,
    setZoomAndPan,
    zoomBy,
    zoomIn,
    zoomOut,
    reset,
    panBy,
    panDirection,
    cancelDrag,
    stageHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finishPointer,
      onPointerCancel: finishPointer,
      onLostPointerCapture: finishPointer,
      onDoubleClick,
      onClickCapture,
      onKeyDown,
    },
  };
}
