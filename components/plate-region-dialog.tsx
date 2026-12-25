'use client';
import { measuredOperation, UsageOperationError, usageIdentity } from '../lib/telemetry/client';
/* oxlint-disable next/no-img-element -- Show the original local frame and local SR preview without image transformation. */
import * as React from 'react';
import {
  Check,
  Crosshair,
  Hand,
  LoaderCircle,
  Moon,
  RotateCcw,
  ScanLine,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { Button } from './ui/button';
import type { PlateCandidate } from '@/lib/recognition/event-analyzer';
import type { NormalizedBox } from '@/lib/recognition/ocr-geometry';
import type { PlateRegionResult } from '@/lib/recognition/plate-region';
import {
  clampRegionPan,
  clampRegionZoom,
  moveNormalizedBox,
  normalizedBoxFromPoints,
  normalizedBoxToViewportRect,
  panRegionByWheel,
  REGION_MAX_ZOOM,
  REGION_MIN_ZOOM,
  REGION_ZOOM_STEP,
  resizeNormalizedBox,
  viewportPointToNormalizedFrame,
  wheelRegionZoom,
  zoomRegionAt,
  zoomToNormalizedBox,
  type RegionPan,
  type RegionResizeHandle,
  type RegionViewportSize,
} from '@/lib/recognition/region-viewport';

export interface PlateRegionSource {
  caseId: string;
  generation: number;
  photoId: string;
  videoId: string;
  regionVideoId: string;
  sourceFingerprint: string;
  offsetSeconds: number;
  eventTime: string;
}

const MIN_BOX_NORM = 0.008;
const DRAG_DEADZONE_PX = 4;

type DragState =
  | { kind: 'pan'; pointerId: number; lastX: number; lastY: number }
  | {
      kind: 'draw';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      anchorFrame: { x: number; y: number };
      activated: boolean;
    }
  | {
      kind: 'move';
      pointerId: number;
      startFrame: { x: number; y: number };
      originBox: NormalizedBox;
    }
  | {
      kind: 'resize';
      pointerId: number;
      handle: RegionResizeHandle;
      originBox: NormalizedBox;
    };

type SrPreviewState = {
  key: string;
  url: string;
  backend: string;
  scale: string;
  size: string;
};

const HANDLE_SPECS: Array<{ handle: RegionResizeHandle; className: string; cursor: string; label: string }> = [
  { handle: 'nw', className: '-left-[5px] -top-[5px]', cursor: 'nwse-resize', label: '调整左上角' },
  { handle: 'n', className: 'left-1/2 -top-[5px] -translate-x-1/2', cursor: 'ns-resize', label: '调整上边' },
  { handle: 'ne', className: '-right-[5px] -top-[5px]', cursor: 'nesw-resize', label: '调整右上角' },
  { handle: 'e', className: '-right-[5px] top-1/2 -translate-y-1/2', cursor: 'ew-resize', label: '调整右边' },
  { handle: 'se', className: '-bottom-[5px] -right-[5px]', cursor: 'nwse-resize', label: '调整右下角' },
  { handle: 's', className: '-bottom-[5px] left-1/2 -translate-x-1/2', cursor: 'ns-resize', label: '调整下边' },
  { handle: 'sw', className: '-bottom-[5px] -left-[5px]', cursor: 'nesw-resize', label: '调整左下角' },
  { handle: 'w', className: '-left-[5px] top-1/2 -translate-y-1/2', cursor: 'ew-resize', label: '调整左边' },
];

function boxKey(box: NormalizedBox | null): string {
  if (!box) return '';
  return `${box.x.toFixed(4)},${box.y.toFixed(4)},${box.width.toFixed(4)},${box.height.toFixed(4)}`;
}

function backendLabel(backend: string, scale: string): string {
  const s = scale ? ` ${scale}×` : '';
  if (backend === 'videotoolbox-hq-sr') return `VideoToolbox HQ${s} 超分`;
  if (backend === 'videotoolbox-ll-sr') return `VideoToolbox${s} 神经超分`;
  if (backend === 'coreimage-lanczos') return `CoreImage${s} 锐化放大`;
  if (backend === 'ffmpeg-lanczos') return `Lanczos${s} 锐化放大`;
  return `超分增强${s}`;
}

function engineLabel(engine?: string): string {
  if (engine === 'videotoolbox-sr') return 'VideoToolbox 超分';
  if (engine === 'hyperlpr3') return 'HyperLPR3';
  if (engine === 'plate-aux') return 'ONNX 补读';
  if (engine === 'vision') return 'Apple Vision';
  return engine || '本机识别';
}

function formatUniqueCandidates(candidates: readonly PlateCandidate[]) {
  const bestByText = new Map<string, PlateCandidate>();
  for (const candidate of candidates) {
    const key = candidate.text.normalize('NFKC').toUpperCase().replace(/[·•.。\s:_-]/gu, '');
    const existing = bestByText.get(key);
    if (!existing || candidate.confidence > existing.confidence) {
      bestByText.set(key, candidate);
    }
  }
  return [...bestByText.values()].sort((a, b) => b.confidence - a.confidence);
}

export function PlateRegionDialog({
  source,
  currentPlate = '',
  onClose,
  onResult,
  onApplyPlate,
}: {
  source: PlateRegionSource;
  currentPlate?: string;
  onClose: () => void;
  onResult: (result: PlateRegionResult) => void;
  onApplyPlate?: (plateText: string, candidate?: PlateCandidate) => void;
}) {
  const [box, setBox] = React.useState<NormalizedBox | null>(null);
  const [isDraggingBox, setIsDraggingBox] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [frameDims, setFrameDims] = React.useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [busy, setBusy] = React.useState(false);
  const [elapsedMs, setElapsedMs] = React.useState(0);
  const [errorMessage, setErrorMessage] = React.useState('');
  const [ratio, setRatio] = React.useState(16 / 9);
  const [stageSize, setStageSize] = React.useState<RegionViewportSize>({ width: 0, height: 0 });
  const [zoom, setZoom] = React.useState(REGION_MIN_ZOOM);
  const [pan, setPan] = React.useState<RegionPan>({ x: 0, y: 0 });
  const [tool, setTool] = React.useState<'select' | 'pan'>('select');
  const [spacePressed, setSpacePressed] = React.useState(false);
  const [panning, setPanning] = React.useState(false);
  const [srEnabled, setSrEnabled] = React.useState(true);
  const [darkEnhance, setDarkEnhance] = React.useState(false);
  const [srPreview, setSrPreview] = React.useState<SrPreviewState | null>(null);
  const [srLoadingKey, setSrLoadingKey] = React.useState<string | null>(null);
  const [srErrorState, setSrErrorState] = React.useState<{ key: string; message: string } | null>(null);
  const [lastResult, setLastResult] = React.useState<{ boxKey: string; value: PlateRegionResult } | null>(null);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const [hostNode, setHostNode] = React.useState<HTMLDivElement | null>(null);
  const assignContainerRef = React.useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    setHostNode(node);
  }, []);
  const zoomRef = React.useRef(zoom);
  const panRef = React.useRef(pan);
  const boxRef = React.useRef<NormalizedBox | null>(box);
  const busyRef = React.useRef(busy);
  const loadedRef = React.useRef(loaded);
  const dragRef = React.useRef<DragState | null>(null);
  const requestRef = React.useRef<AbortController | null>(null);
  const previewAbortRef = React.useRef<AbortController | null>(null);
  const previewUrlRef = React.useRef<string | null>(null);

  React.useEffect(() => { boxRef.current = box; }, [box]);
  React.useEffect(() => { busyRef.current = busy; }, [busy]);
  React.useEffect(() => { loadedRef.current = loaded; }, [loaded]);

  React.useEffect(
    () => () => {
      requestRef.current?.abort();
      previewAbortRef.current?.abort();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  React.useEffect(() => {
    if (!busy) return;
    const started = performance.now();
    const timer = window.setInterval(() => {
      setElapsedMs(Math.round(performance.now() - started));
    }, 100);
    return () => window.clearInterval(timer);
  }, [busy]);

  React.useEffect(() => {
    const host = hostNode;
    if (!host || ratio <= 0) return;
    const measure = () => {
      const style = getComputedStyle(host);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const availableWidth = Math.max(0, host.clientWidth - padX);
      const maxHeight = Math.max(260, window.innerHeight * 0.62);
      const width = Math.min(availableWidth, maxHeight * ratio);
      if (width > 0) setStageSize({ width, height: width / ratio });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [hostNode, ratio]);

  const applyView = React.useCallback(
    (nextZoom: number, nextPan: RegionPan = panRef.current) => {
      const clampedZoom = clampRegionZoom(nextZoom);
      const clampedPan = clampRegionPan(nextPan, stageSize, clampedZoom);
      zoomRef.current = clampedZoom;
      panRef.current = clampedPan;
      setZoom(clampedZoom);
      setPan(clampedPan);
      if (clampedZoom <= REGION_MIN_ZOOM) setTool('select');
    },
    [stageSize],
  );

  React.useEffect(() => {
    applyView(zoomRef.current, panRef.current);
  }, [stageSize, applyView]);

  const boxIsValid = Boolean(box && box.width >= MIN_BOX_NORM && box.height >= MIN_BOX_NORM);
  const currentBoxKey = boxKey(box);
  const freshResult = lastResult && lastResult.boxKey === currentBoxKey ? lastResult.value : null;
  const uniqueCandidates = React.useMemo(
    () => (freshResult ? formatUniqueCandidates(freshResult.candidates) : []),
    [freshResult],
  );
  const frameSrc = `/api/local/frame/${encodeURIComponent(source.regionVideoId)}?offset=${source.offsetSeconds}&source=${encodeURIComponent(source.sourceFingerprint)}&snap=previous`;

  const srRequestKey =
    loaded && box && boxIsValid && !isDraggingBox && (srEnabled || darkEnhance)
      ? `${currentBoxKey}|${darkEnhance ? 1 : 0}|${srEnabled ? 1 : 0}`
      : null;
  const srLoading = Boolean(srRequestKey && srLoadingKey === srRequestKey);
  const srError = srRequestKey && srErrorState?.key === srRequestKey ? srErrorState.message : '';

  // Fetch debounced Mac VideoToolbox super-resolution preview whenever selection settles.
  React.useEffect(() => {
    if (!srRequestKey || !box) {
      previewAbortRef.current?.abort();
      if (!box && previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      return;
    }
    if (srPreview?.key === srRequestKey) return;

    const controller = new AbortController();
    previewAbortRef.current?.abort();
    previewAbortRef.current = controller;

    const timer = window.setTimeout(() => {
      setSrLoadingKey(srRequestKey);
      setSrErrorState(null);
      void (async () => {
        try {
          const url = `${frameSrc}&crop=${encodeURIComponent(`${box.x.toFixed(5)},${box.y.toFixed(5)},${box.width.toFixed(5)},${box.height.toFixed(5)}`)}&sr=1${darkEnhance ? '&dark=1' : ''}`;
          const response = await fetch(url, { signal: controller.signal });
          if (!response.ok) throw new Error('预览增强失败');
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          const nextUrl = URL.createObjectURL(blob);
          const previousUrl = previewUrlRef.current;
          previewUrlRef.current = nextUrl;
          setSrPreview({
            key: srRequestKey,
            url: nextUrl,
            backend: response.headers.get('X-Accidant-Upscale-Backend') ?? 'videotoolbox-ll-sr',
            scale: response.headers.get('X-Accidant-Upscale-Scale') ?? '',
            size: response.headers.get('X-Accidant-Upscale-Size') ?? '',
          });
          if (previousUrl) URL.revokeObjectURL(previousUrl);
        } catch {
          if (!controller.signal.aborted) {
            setSrErrorState({ key: srRequestKey, message: '超分预览暂不可用，已保留原图显示。' });
          }
        } finally {
          if (!controller.signal.aborted) {
            setSrLoadingKey((prev) => (prev === srRequestKey ? null : prev));
          }
        }
      })();
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [box, darkEnhance, frameSrc, srPreview?.key, srRequestKey]);

  // Separate trackpad two-finger pan vs pinch / wheel cursor-centered zoom.
  React.useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      if (!loaded || stageSize.width <= 0) return;
      if (!Number.isFinite(event.deltaY) && !Number.isFinite(event.deltaX)) return;
      event.preventDefault();
      event.stopPropagation();
      const pinch = event.ctrlKey || event.metaKey;
      const shouldPan =
        zoomRef.current > REGION_MIN_ZOOM &&
        !pinch &&
        (event.shiftKey || (Math.abs(event.deltaX) > 0 && Math.abs(event.deltaY) <= Math.abs(event.deltaX) * 2.5));
      if (shouldPan) {
        const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
        const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
        const nextPan = panRegionByWheel(panRef.current, dx, dy, event.deltaMode, stageSize, zoomRef.current);
        applyView(zoomRef.current, nextPan);
        return;
      }
      if (event.deltaY === 0) return;
      const rect = stage.getBoundingClientRect();
      const nextZoom = wheelRegionZoom(
        zoomRef.current,
        event.deltaY,
        event.deltaMode,
        stageSize.height,
        pinch,
      );
      const next = zoomRegionAt(zoomRef.current, nextZoom, panRef.current, stageSize, {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      });
      applyView(next.zoom, next.pan);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [loaded, stageSize, applyView]);

  const pointFromClient = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return { x: 0.5, y: 0.5 };
    const bounds = stage.getBoundingClientRect();
    return viewportPointToNormalizedFrame(
      { x: clientX - bounds.left, y: clientY - bounds.top },
      { width: bounds.width, height: bounds.height },
      zoomRef.current,
      panRef.current,
    );
  };

  const recognize = React.useCallback(async () => {
    const activeBox = boxRef.current;
    if (!activeBox || activeBox.width < MIN_BOX_NORM || activeBox.height < MIN_BOX_NORM || busyRef.current) return;
    const targetKey = boxKey(activeBox);
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    setElapsedMs(0);
    setBusy(true);
    setErrorMessage('');
    try {
      const result = await measuredOperation(
        source.caseId,
        'ocr',
        async () => {
          const response = await fetch('/api/local/plate-region', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({ ...source, box: activeBox, usage: usageIdentity(source.caseId) }),
          });
          const value = (await response.json().catch(() => null)) as
            | (PlateRegionResult & { error?: { message?: string } })
            | null;
          if (!response.ok) {
            throw new UsageOperationError(value?.error?.message ?? '局部识别未完成，请重试。', 'request_error');
          }
          if (
            !value ||
            value.videoId !== source.regionVideoId ||
            value.sourceFingerprint !== source.sourceFingerprint ||
            !Array.isArray(value.candidates) ||
            !Array.isArray(value.warnings)
          ) {
            throw new UsageOperationError('画面来源已变化，请重新框选。', 'invalid_result');
          }
          return value;
        },
        { action: 'region' },
        (value) => ({
          count: value.candidates.length,
          ...(value.candidates.length ? {} : { outcome: 'skipped', reason: 'no_results' }),
        }),
      );
      if (controller.signal.aborted) return;
      setLastResult({ boxKey: targetKey, value: result });
      onResult(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        setErrorMessage(error instanceof Error ? error.message : '局部识别未完成。');
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [onResult, source]);

  const focusSelection = React.useCallback(() => {
    const activeBox = boxRef.current;
    if (!activeBox || stageSize.width <= 0) return;
    const next = zoomToNormalizedBox(activeBox, stageSize, 1.8);
    applyView(next.zoom, next.pan);
  }, [applyView, stageSize]);

  const applyCandidate = React.useCallback(
    (plateText: string, candidate?: PlateCandidate) => {
      if (onApplyPlate) {
        onApplyPlate(plateText, candidate);
      } else {
        onClose();
      }
    },
    [onApplyPlate, onClose],
  );

  // Dialog-scoped keyboard shortcuts (prevent Space from firing focused buttons!).
  React.useEffect(() => {
    const isTyping = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null;
      return Boolean(el?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || isTyping(event.target)) return;
      if (event.code === 'Space') {
        event.preventDefault();
        if (!event.repeat) setSpacePressed(true);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (busyRef.current) {
          event.preventDefault();
          event.stopPropagation();
          requestRef.current?.abort();
          setBusy(false);
          setErrorMessage('已取消本次识别。');
          return;
        }
        if (boxRef.current) {
          event.preventDefault();
          event.stopPropagation();
          setBox(null);
          setLastResult(null);
          setErrorMessage('');
        }
        return;
      }
      if (event.key === 'Enter' && !event.repeat) {
        const el = event.target instanceof Element ? event.target : null;
        if (el?.closest('button,a[href]')) return;
        const activeBox = boxRef.current;
        if (!loadedRef.current || busyRef.current || !activeBox || activeBox.width < MIN_BOX_NORM || activeBox.height < MIN_BOX_NORM) {
          return;
        }
        event.preventDefault();
        if (freshResult && uniqueCandidates.length > 0 && onApplyPlate) {
          applyCandidate(uniqueCandidates[0].text, uniqueCandidates[0]);
        } else {
          void recognize();
        }
        return;
      }
      if (!loadedRef.current) return;
      const key = event.key.toLowerCase();
      if (key === '=' || key === '+') {
        event.preventDefault();
        applyView(zoomRef.current + REGION_ZOOM_STEP);
      } else if (key === '-') {
        event.preventDefault();
        applyView(zoomRef.current - REGION_ZOOM_STEP);
      } else if (key === '0') {
        event.preventDefault();
        applyView(REGION_MIN_ZOOM, { x: 0, y: 0 });
      } else if (key === 'f' && boxRef.current) {
        event.preventDefault();
        focusSelection();
      } else if (key === 'v') {
        event.preventDefault();
        setTool('select');
      } else if (key === 'h' && zoomRef.current > REGION_MIN_ZOOM) {
        event.preventDefault();
        setTool('pan');
      } else if (boxRef.current && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const step = event.shiftKey ? 0.01 : 0.002;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        setBox((current) => (current ? moveNormalizedBox(current, { x: dx, y: dy }) : current));
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        event.preventDefault();
        setSpacePressed(false);
      }
    };
    const onBlur = () => {
      setSpacePressed(false);
      dragRef.current = null;
      setPanning(false);
      setIsDraggingBox(false);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
      window.removeEventListener('blur', onBlur);
    };
  }, [applyCandidate, applyView, focusSelection, freshResult, onApplyPlate, recognize, uniqueCandidates]);

  const finishDrag = (event?: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event && event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (drag?.kind === 'pan') setPanning(false);
    if (drag?.kind === 'draw' || drag?.kind === 'move' || drag?.kind === 'resize') {
      setIsDraggingBox(false);
    }
  };

  const panModeActive = zoom > REGION_MIN_ZOOM && (tool === 'pan' || spacePressed);

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!loaded || busy) return;
    if (event.button === 1 || (event.button === 0 && panModeActive)) {
      dragRef.current = { kind: 'pan', pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
      setPanning(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) return;
    const anchorFrame = pointFromClient(event.clientX, event.clientY);
    dragRef.current = {
      kind: 'draw',
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      anchorFrame,
      activated: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleBoxMovePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!loaded || busy || !box || event.button !== 0 || panModeActive) return;
    event.stopPropagation();
    const startFrame = pointFromClient(event.clientX, event.clientY);
    dragRef.current = { kind: 'move', pointerId: event.pointerId, startFrame, originBox: box };
    setIsDraggingBox(true);
    setErrorMessage('');
    stageRef.current?.setPointerCapture(event.pointerId);
  };

  const handleResizePointerDown = (handle: RegionResizeHandle) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!loaded || busy || !box || event.button !== 0 || panModeActive) return;
    event.stopPropagation();
    event.preventDefault();
    dragRef.current = { kind: 'resize', pointerId: event.pointerId, handle, originBox: box };
    setIsDraggingBox(true);
    setErrorMessage('');
    stageRef.current?.setPointerCapture(event.pointerId);
  };

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.kind === 'pan') {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      applyView(zoomRef.current, { x: panRef.current.x + dx, y: panRef.current.y + dy });
      return;
    }
    if (drag.kind === 'draw') {
      if (!drag.activated) {
        if (Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < DRAG_DEADZONE_PX) {
          return;
        }
        drag.activated = true;
        setIsDraggingBox(true);
        setErrorMessage('');
        setLastResult(null);
      }
      const current = pointFromClient(event.clientX, event.clientY);
      setBox(normalizedBoxFromPoints(drag.anchorFrame, current));
      return;
    }
    if (drag.kind === 'move') {
      const current = pointFromClient(event.clientX, event.clientY);
      setBox(
        moveNormalizedBox(drag.originBox, {
          x: current.x - drag.startFrame.x,
          y: current.y - drag.startFrame.y,
        }),
      );
      return;
    }
    if (drag.kind === 'resize') {
      const current = pointFromClient(event.clientX, event.clientY);
      setBox(resizeNormalizedBox(drag.originBox, drag.handle, current));
    }
  };

  const effectiveStageSize = React.useMemo<RegionViewportSize>(
    () => (stageSize.width > 0 && stageSize.height > 0 ? stageSize : { width: 0, height: 0 }),
    [stageSize],
  );

  const activeRect =
    box && effectiveStageSize.width > 0
      ? normalizedBoxToViewportRect(box, effectiveStageSize, zoom, pan)
      : null;
  const pixelWidth = box && frameDims.width > 0 ? Math.max(1, Math.round(box.width * frameDims.width)) : 0;
  const pixelHeight = box && frameDims.height > 0 ? Math.max(1, Math.round(box.height * frameDims.height)) : 0;
  const showSrOverlay = Boolean(
    box &&
      boxIsValid &&
      srPreview &&
      (srEnabled || darkEnhance) &&
      srPreview.key === `${currentBoxKey}|${darkEnhance ? 1 : 0}|${srEnabled ? 1 : 0}`,
  );
  const labelBelow = activeRect ? activeRect.top < 28 : false;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          requestRef.current?.abort();
          previewAbortRef.current?.abort();
          onClose();
        }
      }}
    >
      <DialogContent className="max-h-[95vh] gap-3 overflow-y-auto p-4 sm:max-w-6xl">
        <div className="space-y-1 pr-8">
          <DialogTitle>框选当前画面补识别</DialogTitle>
          <DialogDescription>
            拖动框选车辆或车牌区域，仅在本机识别与超分增强，不修改原始证据。支持手柄微调、聚焦选区与一键填入。
          </DialogDescription>
        </div>

        {/* Grouped toolbar following 4px spacing rhythm */}
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-2 py-1.5"
          role="toolbar"
          aria-label="框选画面缩放与超分控制"
        >
          {/* Group 1: Zoom & Focus */}
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="缩小"
              title="缩小 (-)"
              disabled={!loaded || zoom <= REGION_MIN_ZOOM}
              onClick={() => applyView(zoomRef.current - REGION_ZOOM_STEP)}
            >
              <ZoomOut className="size-4" />
            </Button>
            <span
              className="min-w-11 text-center font-mono text-xs tabular-nums"
              aria-label={`当前缩放 ${Math.round(zoom * 100)}%`}
            >
              {Math.round(zoom * 100)}%
            </span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="放大"
              title="放大 (+)"
              disabled={!loaded || zoom >= REGION_MAX_ZOOM}
              onClick={() => applyView(zoomRef.current + REGION_ZOOM_STEP)}
            >
              <ZoomIn className="size-4" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="复位缩放"
              title="复位视图 (0)"
              disabled={!loaded || (zoom === REGION_MIN_ZOOM && pan.x === 0 && pan.y === 0)}
              onClick={() => applyView(REGION_MIN_ZOOM, { x: 0, y: 0 })}
            >
              <RotateCcw className="size-3.5" />
              复位
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="聚焦选区"
              title="放大并居中选区 (F)"
              disabled={!loaded || !boxIsValid}
              onClick={focusSelection}
            >
              <Crosshair className="size-3.5" />
              聚焦选区
            </Button>
          </div>

          <span className="h-4 w-px bg-border" aria-hidden="true" />

          {/* Group 2: Interaction Mode */}
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={!panModeActive ? 'secondary' : 'ghost'}
              disabled={!loaded}
              aria-pressed={!panModeActive}
              title="框选与微调模式 (V)"
              onClick={() => setTool('select')}
            >
              <SquareDashedMousePointer className="size-3.5" />
              框选
            </Button>
            <Button
              type="button"
              size="sm"
              variant={panModeActive ? 'secondary' : 'ghost'}
              disabled={!loaded || zoom <= REGION_MIN_ZOOM}
              aria-pressed={panModeActive}
              title="拖动画布 (H 或按住空格)"
              onClick={() => setTool('pan')}
            >
              <Hand className="size-3.5" />
              拖动
            </Button>
            {box && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                title="清除选框 (Esc)"
                onClick={() => {
                  setBox(null);
                  setLastResult(null);
                  setErrorMessage('');
                }}
              >
                <Trash2 className="size-3.5" />
                清除
              </Button>
            )}
          </div>

          <span className="h-4 w-px bg-border" aria-hidden="true" />

          {/* Group 3: Mac Super-Resolution & Night Enhancement */}
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={srEnabled ? 'secondary' : 'ghost'}
              aria-pressed={srEnabled}
              title="使用 Apple Silicon VideoToolbox 神经超分增强选区清晰度"
              onClick={() => setSrEnabled((prev) => !prev)}
            >
              <Sparkles className="size-3.5" />
              Mac 超分
            </Button>
            <Button
              type="button"
              size="sm"
              variant={darkEnhance ? 'secondary' : 'ghost'}
              aria-pressed={darkEnhance}
              title="提亮夜间暗部与车牌对比度（仅本机预览增强）"
              onClick={() => setDarkEnhance((prev) => !prev)}
            >
              <Moon className="size-3.5" />
              夜视提亮
            </Button>
          </div>

          <span className="ml-auto hidden text-xs text-muted-foreground xl:inline">
            捏合/滚轮缩放 · 空格拖动 · Enter 识别
          </span>
        </div>

        {/* Main workspace: Canvas left + Loupe & Recognition Feedback right */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_316px]">
          <div ref={assignContainerRef} className="flex min-w-0 w-full items-center justify-center rounded-lg bg-zinc-950 p-1">
            <div
              ref={stageRef}
              className={`relative touch-none select-none overflow-hidden rounded-md bg-black ${
                panModeActive ? (panning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-crosshair'
              }`}
              style={
                stageSize.width > 0
                  ? { width: `${stageSize.width}px`, height: `${stageSize.height}px` }
                  : { width: '100%', aspectRatio: `${ratio}` }
              }
              aria-label="在原帧上拖动框选车牌区域"
              onDoubleClick={(event) => {
                if (!loaded || busy) return;
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                const nextZoom = zoomRef.current > REGION_MIN_ZOOM ? REGION_MIN_ZOOM : 2.5;
                const next = zoomRegionAt(zoomRef.current, nextZoom, panRef.current, stageSize, {
                  x: event.clientX - rect.left - rect.width / 2,
                  y: event.clientY - rect.top - rect.height / 2,
                });
                applyView(next.zoom, next.pan);
              }}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={finishDrag}
              onPointerCancel={finishDrag}
              onLostPointerCapture={finishDrag}
            >
              {/* Transformed media layer */}
              <div
                className="pointer-events-none absolute inset-0 origin-center"
                style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
              >
                <img
                  className="block h-full w-full object-contain"
                  draggable={false}
                  alt="当前原片完整画面"
                  src={frameSrc}
                  onLoad={(event) => {
                    const img = event.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setRatio(img.naturalWidth / img.naturalHeight);
                      setFrameDims({ width: img.naturalWidth, height: img.naturalHeight });
                    }
                    setLoaded(true);
                  }}
                  onError={() => {
                    setLoaded(false);
                    setErrorMessage('原帧读取失败，请返回原片重新定位。');
                  }}
                />
                {showSrOverlay && box && srPreview && (
                  <img
                    src={srPreview.url}
                    alt="超分增强选区"
                    draggable={false}
                    className="pointer-events-none absolute object-fill"
                    style={{
                      left: `${box.x * 100}%`,
                      top: `${box.y * 100}%`,
                      width: `${box.width * 100}%`,
                      height: `${box.height * 100}%`,
                    }}
                  />
                )}
              </div>

              {/* Screen-space high-contrast selection box (constant border thickness at any zoom) */}
              {activeRect && box && (
                <div
                  data-region-selection
                  className={`absolute ${panModeActive ? 'pointer-events-none' : 'cursor-move'}`}
                  style={{
                    left: `${activeRect.left}px`,
                    top: `${activeRect.top}px`,
                    width: `${activeRect.width}px`,
                    height: `${activeRect.height}px`,
                    border: boxIsValid ? '2px solid #38bdf8' : '2px solid #f59e0b',
                    boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.50), 0 0 0 1.5px rgba(0, 0, 0, 0.88), inset 0 0 0 1px rgba(255, 255, 255, 0.92)',
                  }}
                  onPointerDown={handleBoxMovePointerDown}
                >
                  {busy && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 top-0 h-0.5 animate-pulse bg-sky-300"
                    />
                  )}
                  {/* Pixel & SR dimension badge */}
                  <div
                    className={`pointer-events-none absolute left-0 flex items-center gap-1.5 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums shadow-md ${
                      labelBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
                    } ${boxIsValid ? 'bg-zinc-950/90 text-sky-200 ring-1 ring-sky-400/60' : 'bg-amber-950/95 text-amber-200 ring-1 ring-amber-400/70'}`}
                  >
                    {boxIsValid ? (
                      <>
                        <span>
                          {pixelWidth > 0 ? `${pixelWidth} × ${pixelHeight} px` : '已选区域'}
                        </span>
                        {showSrOverlay && srPreview?.scale && (
                          <span className="text-emerald-300">· {srPreview.scale}×</span>
                        )}
                      </>
                    ) : (
                      <span>选区过小，请扩大框选范围</span>
                    )}
                  </div>

                  {/* 8 resize handles */}
                  {!panModeActive &&
                    HANDLE_SPECS.map((spec) => (
                      <button
                        key={spec.handle}
                        type="button"
                        aria-label={spec.label}
                        data-resize-handle={spec.handle}
                        className={`absolute size-2.5 rounded-[2px] border border-sky-700 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.7)] ${spec.className}`}
                        style={{ cursor: spec.cursor }}
                        onPointerDown={handleResizePointerDown(spec.handle)}
                      />
                    ))}
                </div>
              )}

              {/* Recognized plate bounding boxes in screen space */}
              {effectiveStageSize.width > 0 &&
                uniqueCandidates.map((cand) => {
                  if (cand.bboxCoordinateSystem !== 'source-normalized-top-left') return null;
                  const rect = normalizedBoxToViewportRect(cand.bbox, effectiveStageSize, zoom, pan);
                  return (
                    <div
                      key={`${cand.text}-${cand.engine}`}
                      className="pointer-events-none absolute border-2 border-emerald-400 shadow-[0_0_0_1px_rgba(0,0,0,0.85)]"
                      style={{
                        left: `${rect.left}px`,
                        top: `${rect.top}px`,
                        width: `${Math.max(4, rect.width)}px`,
                        height: `${Math.max(4, rect.height)}px`,
                      }}
                    >
                      <span className="absolute bottom-full left-0 mb-0.5 whitespace-nowrap rounded bg-emerald-950/95 px-1 py-0.5 font-mono text-xs font-semibold text-emerald-200 ring-1 ring-emerald-400/70">
                        {cand.text}
                      </span>
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Right Inspector: Super-Res Loupe + Process & Actual Recognition Results */}
          <aside className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3">
            {/* Section A: Super-Res Loupe */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">框选放大预览</h3>
                {srLoading ? (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <LoaderCircle className="size-3 animate-spin" />
                    超分增强中
                  </span>
                ) : srPreview && (srEnabled || darkEnhance) ? (
                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {backendLabel(srPreview.backend, srPreview.scale)}
                    {darkEnhance ? ' · 夜视提亮' : ''}
                  </span>
                ) : null}
              </div>

              <div className="relative flex min-h-28 items-center justify-center overflow-hidden rounded-md border border-border bg-zinc-950">
                {!box || !boxIsValid ? (
                  <p className="px-3 py-4 text-center text-xs leading-5 text-zinc-400">
                    在左侧画面拖动框选目标车辆或车牌，即可查看 Mac 超分放大预览与识别结果。
                  </p>
                ) : srPreview && (srEnabled || darkEnhance) ? (
                  <img
                    src={srPreview.url}
                    alt="当前框选区域超分放大图"
                    className="max-h-40 w-full object-contain"
                  />
                ) : (
                  <div className="relative aspect-[16/9] max-h-40 w-full overflow-hidden">
                    <img
                      src={frameSrc}
                      alt="当前框选区域原始裁剪"
                      className="absolute max-w-none"
                      style={{
                        width: `${100 / Math.max(0.001, box.width)}%`,
                        height: `${100 / Math.max(0.001, box.height)}%`,
                        left: `${(-box.x / Math.max(0.001, box.width)) * 100}%`,
                        top: `${(-box.y / Math.max(0.001, box.height)) * 100}%`,
                      }}
                    />
                  </div>
                )}
              </div>

              {box && boxIsValid && (
                <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-xs text-muted-foreground tabular-nums">
                  <span>
                    {srPreview?.size && (srEnabled || darkEnhance)
                      ? srPreview.size.replace('->', ' → ') + ' px'
                      : pixelWidth > 0
                        ? `原图 ${pixelWidth} × ${pixelHeight} px`
                        : ''}
                  </span>
                  {srError && <span className="text-amber-700 dark:text-amber-400">{srError}</span>}
                </div>
              )}
            </section>

            <div className="h-px bg-border" aria-hidden="true" />

            {/* Section B: Process & Actual Results */}
            <section className="flex min-h-0 flex-1 flex-col gap-2" aria-live="polite">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">识别过程与结果</h3>
                {busy && (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {(elapsedMs / 1000).toFixed(1)}s
                  </span>
                )}
              </div>

              {busy ? (
                <ol className="space-y-2 rounded-md border border-border bg-muted/30 p-2.5 text-xs">
                  <li className="flex items-center gap-2 text-foreground">
                    <Check className="size-3.5 shrink-0 text-emerald-600" />
                    提取原片高保真局部（q=1）
                  </li>
                  <li className="flex items-center gap-2 text-foreground">
                    <LoaderCircle className="size-3.5 shrink-0 animate-spin text-sky-600" />
                    运行 Apple Silicon 超分与夜视双通道
                  </li>
                  <li className="flex items-center gap-2 text-muted-foreground">
                    <ScanLine className="size-3.5 shrink-0" />
                    多引擎车牌与字符融合匹配
                  </li>
                </ol>
              ) : errorMessage ? (
                <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive">
                  {errorMessage}
                </div>
              ) : freshResult ? (
                <div className="space-y-2.5 overflow-y-auto">
                  {/* Matched plate candidates */}
                  {uniqueCandidates.length > 0 ? (
                    <div className="space-y-2">
                      {uniqueCandidates.map((candidate) => {
                        const isCurrent =
                          currentPlate &&
                          candidate.text.replace(/[·•.\s-]/gu, '') ===
                            currentPlate.replace(/[·•.\s-]/gu, '');
                        return (
                          <div
                            key={`${candidate.text}-${candidate.engine}`}
                            className="space-y-2 rounded-md border border-emerald-500/40 bg-emerald-500/5 p-2.5"
                          >
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="font-mono text-base font-semibold tracking-wide text-foreground">
                                {candidate.text}
                              </span>
                              <span className="font-mono text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-300">
                                {Math.round(candidate.confidence * 100)}%
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs text-muted-foreground">
                                {engineLabel(candidate.engine)}
                                {candidate.inferredPrefix ? ' · 前缀待核对' : ''}
                              </span>
                              {onApplyPlate && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isCurrent ? 'secondary' : 'default'}
                                  onClick={() => applyCandidate(candidate.text, candidate)}
                                >
                                  <Check className="size-3.5" />
                                  {isCurrent ? '已采用' : '填入目标车牌'}
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      <p className="text-xs text-muted-foreground">
                        已同步加入右侧“目标车牌”候选区，可直接点击填入或对照原帧核对。
                      </p>
                    </div>
                  ) : freshResult.rawObservations && freshResult.rawObservations.length > 0 ? (
                    <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5">
                      <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                        未匹配完整车牌格式，识别到以下画面字符（点击可填入目标车牌手动补全）：
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {freshResult.rawObservations.map((obs) => (
                          <button
                            key={`${obs.engine}-${obs.text}`}
                            type="button"
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-card px-2 py-1 font-mono text-xs text-foreground hover:border-sky-500 hover:bg-sky-500/5"
                            title={`来源：${engineLabel(obs.engine)}，置信度 ${Math.round(obs.confidence * 100)}%`}
                            onClick={() => applyCandidate(obs.text.replace(/\s+/gu, ''))}
                          >
                            <span>{obs.text}</span>
                            <span className="text-muted-foreground tabular-nums">
                              {Math.round(obs.confidence * 100)}%
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2 rounded-md border border-border bg-muted/40 p-2.5">
                      <p className="text-xs leading-5 text-foreground">
                        这个区域未读到有效车牌或字符。
                      </p>
                      <p className="text-xs leading-5 text-muted-foreground">
                        建议缩小框选至单辆车尾部车牌、开启“夜视提亮”，或返回原片用 ← / → 切换更清晰的帧。
                      </p>
                      {!darkEnhance && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setDarkEnhance(true)}
                        >
                          <Moon className="size-3.5" />
                          开启夜视提亮
                        </Button>
                      )}
                    </div>
                  )}

                  {/* Diagnostic steps */}
                  {freshResult.steps && freshResult.steps.length > 0 && (
                    <div className="space-y-1.5 border-t border-border pt-2">
                      <p className="text-xs font-medium text-muted-foreground">识别步骤</p>
                      <ol className="space-y-1 text-xs">
                        {freshResult.steps.map((step) => (
                          <li key={step.id} className="flex items-start justify-between gap-2">
                            <span className="min-w-0 text-muted-foreground">
                              <strong className="font-medium text-foreground">{step.label}：</strong>
                              {step.detail}
                            </span>
                            <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                              {step.durationMs}ms
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {freshResult.warnings.length > 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      {freshResult.warnings.join(' ')}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5 rounded-md border border-dashed border-border p-3 text-xs leading-5 text-muted-foreground">
                  <p>1. 拖动框选目标车牌或车辆尾部</p>
                  <p>2. 可拖动 8 个手柄微调边界或按 F 聚焦选区</p>
                  <p>3. 按 Enter 或点击“识别框选区域”查看结果</p>
                </div>
              )}
            </section>
          </aside>
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="text-xs text-muted-foreground">
            {box && !boxIsValid ? (
              <span className="text-amber-700 dark:text-amber-400">
                选区太小（需大于原图 0.8%），请扩大框选区域或放大后重框。
              </span>
            ) : currentPlate ? (
              <span>
                当前目标车牌：<strong className="font-mono text-foreground">{currentPlate}</strong>
              </span>
            ) : (
              <span>快捷键：R 打开框选 · F 聚焦选区 · 方向键微调选框</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => {
                requestRef.current?.abort();
                previewAbortRef.current?.abort();
                onClose();
              }}
            >
              返回研判
            </Button>
            <Button
              className="min-w-32"
              disabled={!loaded || busy || !boxIsValid}
              onClick={() => void recognize()}
            >
              {busy ? <LoaderCircle className="animate-spin" /> : <ScanLine />}
              {busy ? '正在识别…' : freshResult ? '重新识别' : '识别框选区域'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
