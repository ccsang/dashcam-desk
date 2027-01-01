'use client';
import { measuredOperation, UsageOperationError, usageIdentity } from '../lib/telemetry/client';
/* oxlint-disable next/no-img-element -- Show the original local frame and local SR preview without image transformation. */
import * as React from 'react';
import {
  Check,
  ChevronDown,
  Columns2,
  Crosshair,
  Hand,
  LoaderCircle,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  ScanLine,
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
import { Slider } from './ui/slider';
import { StatusIndicator } from './ui/status-indicator';
import {
  ShortcutSettingsPopover,
  useShortcutPreferences,
} from './shortcut-settings-popover';
import {
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTitle,
  matchesCharacterShortcutRelease,
  plateCharacterShortcut,
} from '@/lib/review/shortcuts';
import type { PlateCandidate } from '@/lib/recognition/event-analyzer';
import type { NormalizedBox } from '@/lib/recognition/ocr-geometry';
import type { PlateRegionResult, RegionSuperResolutionMode } from '@/lib/recognition/plate-region';
import {
  clampRegionPan,
  clampRegionZoom,
  createDefaultNormalizedBox,
  getVisibleResizeHandles,
  isRegionInteractiveTarget,
  isRegionTypingTarget,
  moveNormalizedBox,
  normalizedBoxFromPoints,
  normalizedBoxToViewportRect,
  nudgeResizeNormalizedBox,
  panRegionByWheel,
  REGION_MAX_ZOOM,
  REGION_MIN_BOX_NORM,
  REGION_MIN_ZOOM,
  REGION_ZOOM_STEP,
  resizeNormalizedBox,
  shouldInterceptRegionSpaceKey,
  stepNormalizedBoxSize,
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

const MIN_BOX_NORM = REGION_MIN_BOX_NORM;
const DRAG_DEADZONE_PX = 4;
const AUTO_RECOGNIZE_DEBOUNCE_MS = 240;
const SIZE_STEP_NORM = 0.02;

type DarkMode = 'auto' | 'on' | 'off';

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
  darkEnhanced: boolean;
  luminance: string;
};

const HANDLE_SPECS: Array<{
  handle: RegionResizeHandle;
  className: string;
  knobClassName: string;
  cursor: string;
  label: string;
}> = [
  { handle: 'nw', className: 'right-full bottom-full items-end justify-end', knobClassName: 'translate-x-1 translate-y-1', cursor: 'nwse-resize', label: '调整左上角' },
  { handle: 'n', className: 'left-1/2 bottom-full -translate-x-1/2 items-end justify-center', knobClassName: 'translate-y-1', cursor: 'ns-resize', label: '调整上边' },
  { handle: 'ne', className: 'left-full bottom-full items-end justify-start', knobClassName: '-translate-x-1 translate-y-1', cursor: 'nesw-resize', label: '调整右上角' },
  { handle: 'e', className: 'left-full top-1/2 -translate-y-1/2 items-center justify-start', knobClassName: '-translate-x-1', cursor: 'ew-resize', label: '调整右边' },
  { handle: 'se', className: 'left-full top-full items-start justify-start', knobClassName: '-translate-x-1 -translate-y-1', cursor: 'nwse-resize', label: '调整右下角' },
  { handle: 's', className: 'left-1/2 top-full -translate-x-1/2 items-start justify-center', knobClassName: '-translate-y-1', cursor: 'ns-resize', label: '调整下边' },
  { handle: 'sw', className: 'right-full top-full items-start justify-end', knobClassName: 'translate-x-1 -translate-y-1', cursor: 'nesw-resize', label: '调整左下角' },
  { handle: 'w', className: 'right-full top-1/2 -translate-y-1/2 items-center justify-end', knobClassName: 'translate-x-1', cursor: 'ew-resize', label: '调整左边' },
];

const SR_MODE_OPTIONS: Array<{ value: RegionSuperResolutionMode; label: string; title: string }> = [
  { value: '4x', label: '4× 超分', title: 'Apple Silicon VideoToolbox 分块 4× 神经超分（速度快）' },
  { value: '4x-hq', label: '4× 精修', title: 'VideoToolbox 高质量 4× 模型精修（细节更锐利，耗时略长）' },
  { value: 'off', label: '原图', title: '跳过超分增强，直接显示并识别原始帧裁剪' },
];

function boxKey(box: NormalizedBox | null): string {
  if (!box) return '';
  return `${box.x.toFixed(4)},${box.y.toFixed(4)},${box.width.toFixed(4)},${box.height.toFixed(4)}`;
}

function backendLabel(backend: string, scale: string): string {
  const s = scale ? `${scale}×` : '4×';
  if (backend === 'videotoolbox-hq-sr') return `HQ ${s} 精修`;
  if (backend === 'videotoolbox-ll-sr') return `${s} 神经超分`;
  if (backend === 'coreimage-lanczos') return `CI ${s} 放大`;
  if (backend === 'ffmpeg-lanczos') return `Lanczos ${s}`;
  return `${s} 超分`;
}

function engineLabel(engine?: string): string {
  if (engine === 'videotoolbox-sr') return 'VT 超分';
  if (engine === 'hyperlpr3') return 'HyperLPR3';
  if (engine === 'plate-aux') return 'ONNX 补读';
  if (engine === 'vision') return 'Apple Vision';
  return engine || '本机识别';
}

function darkModeParam(mode: DarkMode): boolean | 'auto' {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return 'auto';
}

function darkModeQuery(mode: DarkMode): string {
  if (mode === 'on') return '1';
  if (mode === 'off') return '0';
  return 'auto';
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

  const [srMode, setSrMode] = React.useState<RegionSuperResolutionMode>('4x');
  const [darkMode, setDarkMode] = React.useState<DarkMode>('auto');
  const [compareMode, setCompareMode] = React.useState(false);
  const [compareHold, setCompareHold] = React.useState(false);
  const [splitPercent, setSplitPercent] = React.useState(52);
  const [showShortcuts, setShowShortcuts] = React.useState(false);

  const [srPreview, setSrPreview] = React.useState<SrPreviewState | null>(null);
  const [srLoadingKey, setSrLoadingKey] = React.useState<string | null>(null);
  const [srErrorState, setSrErrorState] = React.useState<{ key: string; message: string } | null>(null);
  const [lastResult, setLastResult] = React.useState<{ key: string; value: PlateRegionResult } | null>(null);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const compareBoxRef = React.useRef<HTMLDivElement>(null);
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
  const lastAutoRecognizedKeyRef = React.useRef<string | null>(null);
  const splitDraggingRef = React.useRef<number | null>(null);
  const spacePressedRef = React.useRef(false);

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
      const maxHeight = Math.max(300, window.innerHeight * 0.72);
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
  const activeRunKey = boxIsValid ? `${currentBoxKey}|${srMode}|${darkMode}` : '';
  const freshResult = lastResult && lastResult.key === activeRunKey ? lastResult.value : null;
  const uniqueCandidates = React.useMemo(
    () => (freshResult ? formatUniqueCandidates(freshResult.candidates) : []),
    [freshResult],
  );
  const frameSrc = `/api/local/frame/${encodeURIComponent(source.regionVideoId)}?offset=${source.offsetSeconds}&source=${encodeURIComponent(source.sourceFingerprint)}&snap=previous`;

  const needSrPreview = srMode !== 'off' || darkMode === 'on';
  const srRequestKey =
    loaded && box && boxIsValid && !isDraggingBox && needSrPreview
      ? `${currentBoxKey}|${srMode}|${darkMode}`
      : null;
  const srLoading = Boolean(srRequestKey && srLoadingKey === srRequestKey);
  const srError = srRequestKey && srErrorState?.key === srRequestKey ? srErrorState.message : '';
  const matchedSrPreview = srPreview && srRequestKey && srPreview.key === srRequestKey ? srPreview : null;
  const autoDarkActive =
    darkMode === 'auto' && Boolean(matchedSrPreview?.darkEnhanced || freshResult?.superResolution?.darkEnhanced);

  // Fetch debounced 4x VideoToolbox SR preview whenever selection or mode settles.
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
          const qualityQuery = srMode === '4x-hq' ? '&quality=hq' : '';
          const scaleQuery = srMode === 'off' ? '&scale=2' : '&scale=4';
          const url = `${frameSrc}&crop=${encodeURIComponent(`${box.x.toFixed(5)},${box.y.toFixed(5)},${box.width.toFixed(5)},${box.height.toFixed(5)}`)}&sr=1${scaleQuery}&dark=${darkModeQuery(darkMode)}${qualityQuery}`;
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
            scale: response.headers.get('X-Accidant-Upscale-Scale') ?? '4',
            size: response.headers.get('X-Accidant-Upscale-Size') ?? '',
            darkEnhanced: response.headers.get('X-Accidant-Upscale-Dark') === '1',
            luminance: response.headers.get('X-Accidant-Upscale-Luminance') ?? '',
          });
          if (previousUrl) URL.revokeObjectURL(previousUrl);
        } catch {
          if (!controller.signal.aborted) {
            setSrErrorState({ key: srRequestKey, message: '超分预览暂不可用' });
          }
        } finally {
          if (!controller.signal.aborted) {
            setSrLoadingKey((prev) => (prev === srRequestKey ? null : prev));
          }
        }
      })();
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [box, darkMode, frameSrc, srMode, srPreview?.key, srRequestKey]);

  const recognize = React.useCallback(
    async (override?: { box?: NormalizedBox; srMode?: RegionSuperResolutionMode; darkMode?: DarkMode }) => {
      const activeBox = override?.box ?? boxRef.current;
      const effectiveSr = override?.srMode ?? srMode;
      const effectiveDark = override?.darkMode ?? darkMode;
      if (!activeBox || activeBox.width < MIN_BOX_NORM || activeBox.height < MIN_BOX_NORM) return;
      const targetKey = `${boxKey(activeBox)}|${effectiveSr}|${effectiveDark}`;
      lastAutoRecognizedKeyRef.current = targetKey;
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
              body: JSON.stringify({
                ...source,
                box: activeBox,
                superResolution: effectiveSr,
                enhanceDark: darkModeParam(effectiveDark),
                usage: usageIdentity(source.caseId),
              }),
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
        if (controller.signal.aborted || requestRef.current !== controller) return;
        setLastResult({ key: targetKey, value: result });
        onResult(result);
      } catch (error) {
        if (!controller.signal.aborted && requestRef.current === controller) {
          setErrorMessage(error instanceof Error ? error.message : '局部识别未完成。');
        }
      } finally {
        if (requestRef.current === controller) {
          setBusy(false);
        }
      }
    },
    [darkMode, onResult, source, srMode],
  );

  // Auto-trigger 4x SR + recognition after selection drag/nudge or mode change settles.
  React.useEffect(() => {
    if (!loaded || !box || !boxIsValid || isDraggingBox || !activeRunKey) return;
    if (lastAutoRecognizedKeyRef.current === activeRunKey) return;
    const timer = window.setTimeout(() => {
      void recognize({ box, srMode, darkMode });
    }, AUTO_RECOGNIZE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [activeRunKey, box, boxIsValid, darkMode, isDraggingBox, loaded, recognize, srMode]);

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

  const cycleDarkMode = () => {
    setDarkMode((prev) => (prev === 'auto' ? 'on' : prev === 'on' ? 'off' : 'auto'));
  };

  const clearSelection = React.useCallback(() => {
    requestRef.current?.abort();
    previewAbortRef.current?.abort();
    lastAutoRecognizedKeyRef.current = null;
    setBusy(false);
    setBox(null);
    setLastResult(null);
    setErrorMessage('');
  }, []);

  const insertDefaultBox = React.useCallback(() => {
    if (!loadedRef.current) return;
    requestRef.current?.abort();
    previewAbortRef.current?.abort();
    lastAutoRecognizedKeyRef.current = null;
    setBusy(false);
    setErrorMessage('');
    setLastResult(null);
    setTool('select');
    const size = stageSize.width > 0 && stageSize.height > 0 ? stageSize : { width: 800, height: 450 };
    setBox(createDefaultNormalizedBox(size, zoomRef.current, panRef.current));
  }, [stageSize]);

  const stepBoxSize = React.useCallback((delta: { width?: number; height?: number }) => {
    setBox((current) => (current ? stepNormalizedBoxSize(current, delta, MIN_BOX_NORM) : current));
  }, []);

  const { preferences: shortcutPreferences } = useShortcutPreferences();

  // Dialog-scoped keyboard shortcuts (Space pan safety + hold compare to peek 1x original).
  React.useEffect(() => {
    const isTyping = (el: Element | null) =>
      isRegionTypingTarget(el) || Boolean(el?.closest('[data-shortcut-recorder="true"]'));
    const onKeyDown = (event: KeyboardEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      if (event.isComposing || isTyping(el)) return;
      if (
        event.key === 'Escape' &&
        Boolean(document.querySelector('[data-shortcut-recorder="true"]'))
      ) {
        return;
      }
      if (event.code === 'Space' && !showShortcuts) {
        // When the stage itself is focused with no active selection, let stage onKeyDown insert a default crop.
        if (event.target === stageRef.current && !boxRef.current && loadedRef.current) return;
        if (!shouldInterceptRegionSpaceKey({ target: el, isComposing: event.isComposing, phase: 'keydown' })) {
          return;
        }
        event.preventDefault();
        if (!event.repeat) {
          spacePressedRef.current = true;
          setSpacePressed(true);
        }
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === 'Escape') {
          if (showShortcuts) {
            event.preventDefault();
            event.stopPropagation();
            setShowShortcuts(false);
            return;
          }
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
            clearSelection();
          }
          return;
        }
        if (event.key === 'Enter' && !event.repeat && !showShortcuts) {
          if (isRegionInteractiveTarget(el)) return;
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
      }
      if (!loadedRef.current || showShortcuts) return;

      const charAction = plateCharacterShortcut(
        {
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          isComposing: event.isComposing,
          defaultPrevented: event.defaultPrevented,
          editing: isTyping(el),
        },
        shortcutPreferences,
      );
      if (charAction === 'compare' && boxRef.current) {
        event.preventDefault();
        setCompareHold(true);
      } else if (charAction === 'zoom-in') {
        event.preventDefault();
        applyView(zoomRef.current + REGION_ZOOM_STEP);
      } else if (charAction === 'zoom-out') {
        event.preventDefault();
        applyView(zoomRef.current - REGION_ZOOM_STEP);
      } else if (charAction === 'zoom-reset') {
        event.preventDefault();
        applyView(REGION_MIN_ZOOM, { x: 0, y: 0 });
      } else if (charAction === 'focus-selection' && boxRef.current) {
        event.preventDefault();
        focusSelection();
      } else if (charAction === 'tool-select') {
        event.preventDefault();
        setTool('select');
      } else if (charAction === 'tool-pan' && zoomRef.current > REGION_MIN_ZOOM) {
        event.preventDefault();
        setTool('pan');
      } else if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        boxRef.current &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
      ) {
        // Let focused resize handles and sliders process Arrow keys directly.
        if (el?.closest('[data-resize-handle],[role="slider"]')) return;
        event.preventDefault();
        const step = event.shiftKey ? 0.01 : 0.002;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        setBox((current) => (current ? moveNormalizedBox(current, { x: dx, y: dy }) : current));
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        const el = event.target instanceof Element ? event.target : null;
        const wasSpacePanning = spacePressedRef.current;
        if (
          shouldInterceptRegionSpaceKey({
            target: el,
            isComposing: event.isComposing,
            spacePanActive: wasSpacePanning,
            phase: 'keyup',
          })
        ) {
          event.preventDefault();
        }
        if (wasSpacePanning) {
          spacePressedRef.current = false;
          setSpacePressed(false);
        }
      } else if (
        matchesCharacterShortcutRelease(
          'compare',
          { key: event.key, code: event.code },
          shortcutPreferences,
        )
      ) {
        setCompareHold(false);
      }
    };
    const onBlur = () => {
      spacePressedRef.current = false;
      setSpacePressed(false);
      setCompareHold(false);
      dragRef.current = null;
      splitDraggingRef.current = null;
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
  }, [applyCandidate, applyView, clearSelection, focusSelection, freshResult, onApplyPlate, recognize, shortcutPreferences, showShortcuts, uniqueCandidates]);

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
    if (!loaded) return;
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
    if (!loaded || !box || event.button !== 0 || panModeActive) return;
    event.stopPropagation();
    requestRef.current?.abort();
    setBusy(false);
    const startFrame = pointFromClient(event.clientX, event.clientY);
    dragRef.current = { kind: 'move', pointerId: event.pointerId, startFrame, originBox: box };
    setIsDraggingBox(true);
    setErrorMessage('');
    stageRef.current?.setPointerCapture(event.pointerId);
  };

  const handleResizePointerDown = (handle: RegionResizeHandle) => (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!loaded || !box || event.button !== 0 || panModeActive) return;
    event.stopPropagation();
    event.preventDefault();
    requestRef.current?.abort();
    setBusy(false);
    dragRef.current = { kind: 'resize', pointerId: event.pointerId, handle, originBox: box };
    setIsDraggingBox(true);
    setErrorMessage('');
    stageRef.current?.setPointerCapture(event.pointerId);
  };

  const handleResizeKeyDown = (handle: RegionResizeHandle) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!loaded || !box || panModeActive) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 0.01 : 0.002;
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    setBox((current) => (current ? nudgeResizeNormalizedBox(current, handle, { x: dx, y: dy }, MIN_BOX_NORM) : current));
  };

  const handleStageKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (!loaded || boxRef.current) return;
    if (event.key === 'Enter' || event.code === 'Space') {
      event.preventDefault();
      event.stopPropagation();
      insertDefaultBox();
    }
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
        requestRef.current?.abort();
        lastAutoRecognizedKeyRef.current = null;
        setBusy(false);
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

  const updateSplitFromClientX = (clientX: number) => {
    const el = compareBoxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const raw = ((clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(5, Math.min(95, Math.round(raw * 10) / 10)));
  };

  const effectiveStageSize = React.useMemo<RegionViewportSize>(
    () => (stageSize.width > 0 && stageSize.height > 0 ? stageSize : { width: 0, height: 0 }),
    [stageSize],
  );

  const activeRect =
    box && effectiveStageSize.width > 0
      ? normalizedBoxToViewportRect(box, effectiveStageSize, zoom, pan)
      : null;
  const visibleResizeHandles = activeRect ? new Set(getVisibleResizeHandles(activeRect)) : null;
  const pixelWidth = box && frameDims.width > 0 ? Math.max(1, Math.round(box.width * frameDims.width)) : 0;
  const pixelHeight = box && frameDims.height > 0 ? Math.max(1, Math.round(box.height * frameDims.height)) : 0;
  const showSrOverlay = Boolean(box && boxIsValid && matchedSrPreview && needSrPreview && !compareHold);
  const labelBelow = activeRect ? activeRect.top < 28 : false;

  const cropAspect =
    box && boxIsValid
      ? Math.max(0.4, Math.min(5, (box.width * ratio) / Math.max(0.001, box.height)))
      : 16 / 9;

  const canCompare = Boolean(box && boxIsValid && matchedSrPreview && needSrPreview);
  const showSplit = canCompare && compareMode && !compareHold;
  const primaryCandidate = uniqueCandidates[0] ?? null;
  const secondaryCandidates = uniqueCandidates.slice(1);

  return (
    <Dialog
      open
      onOpenChange={(open, eventDetails) => {
        if (
          !open &&
          eventDetails?.reason === 'escape-key' &&
          (showShortcuts ||
            Boolean(document.querySelector('[data-shortcut-recorder="true"]')))
        ) {
          eventDetails.cancel();
          return;
        }
        if (!open) {
          requestRef.current?.abort();
          previewAbortRef.current?.abort();
          onClose();
        }
      }}
    >
      <DialogContent className="max-h-[96vh] gap-3 overflow-y-auto p-4 sm:max-w-6xl">
        {/* Compact single-row header */}
        <header className="relative flex flex-wrap items-center justify-between gap-2 pr-8">
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="text-base font-semibold tracking-tight">框选画面补识别</DialogTitle>
            <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground tabular-nums">
              {source.offsetSeconds.toFixed(2)}s
            </span>
            <DialogDescription className="sr-only">
              拖动框选车辆或车牌区域，松手后自动进行 4× 超分辨率处理与本机识别，不修改原始证据。
            </DialogDescription>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Segmented SR mode selector */}
            <fieldset
              aria-label="超分辨率模式"
              className="m-0 inline-flex items-center rounded-lg border-0 bg-muted p-0.5"
            >
              {SR_MODE_OPTIONS.map((opt) => {
                const active = srMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    title={opt.title}
                    onClick={() => setSrMode(opt.value)}
                    className={`rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </fieldset>

            {/* 3-state night enhancement toggle */}
            <Button
              type="button"
              size="sm"
              variant={darkMode === 'on' ? 'secondary' : 'ghost'}
              onClick={cycleDarkMode}
              title={
                darkMode === 'auto'
                  ? '夜视增强：自动检测暗光画面（点击切换）'
                  : darkMode === 'on'
                    ? '夜视增强：强制开启（点击关闭）'
                    : '夜视增强：已关闭（点击切回自动）'
              }
              className="h-7 gap-1.5 px-2.5 text-xs"
            >
              <Moon className="size-3.5" />
              <span>{darkMode === 'auto' ? '夜视：自动' : darkMode === 'on' ? '夜视：开' : '夜视：关'}</span>
              {autoDarkActive && (
                <StatusIndicator
                  label="已自动启用夜视提亮"
                  className="size-1.5 bg-amber-400"
                />
              )}
            </Button>

            {/* Keyboard shortcuts popover trigger */}
            <ShortcutSettingsPopover
              scope="plate"
              open={showShortcuts}
              onOpenChange={setShowShortcuts}
              buttonSize="icon-sm"
              className="size-7"
            />
          </div>
        </header>

        {/* Main workspace: Immersive dark canvas + Clean neutral inspector */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_328px]">
          {/* Left Canvas with frosted floating HUD */}
          <div
            ref={assignContainerRef}
            className="relative flex min-w-0 w-full items-center justify-center overflow-hidden rounded-xl bg-zinc-950 p-1"
          >
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Interactive crop canvas accepts pointer drawing and keyboard crop creation. */}
            <div
              ref={stageRef}
              role="application"
              /* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Stage is focusable so keyboard users can insert a default crop with Enter or Space. */
              tabIndex={0}
              className={`relative touch-none select-none overflow-hidden rounded-lg bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 ${
                panModeActive ? (panning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-crosshair'
              }`}
              style={
                stageSize.width > 0
                  ? { width: `${stageSize.width}px`, height: `${stageSize.height}px` }
                  : { width: '100%', aspectRatio: `${ratio}` }
              }
              aria-label="在原帧上拖动框选车牌区域，或按回车、空格插入居中选区"
              onKeyDown={handleStageKeyDown}
              onDoubleClick={(event) => {
                if (!loaded) return;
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
                {showSrOverlay && box && matchedSrPreview && (
                  <img
                    src={matchedSrPreview.url}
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
                    boxShadow:
                      '0 0 0 9999px rgba(0, 0, 0, 0.50), 0 0 0 1.5px rgba(0, 0, 0, 0.88), inset 0 0 0 1px rgba(255, 255, 255, 0.92)',
                  }}
                  onPointerDown={handleBoxMovePointerDown}
                >
                  {busy && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 top-0 h-0.5 animate-pulse bg-sky-300"
                    />
                  )}
                  <div
                    className={`pointer-events-none absolute left-0 flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums shadow-md ${
                      labelBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
                    } ${
                      boxIsValid
                        ? 'bg-zinc-950/90 text-sky-200 ring-1 ring-sky-400/60'
                        : 'bg-amber-950/95 text-amber-200 ring-1 ring-amber-400/70'
                    }`}
                  >
                    {boxIsValid ? (
                      <>
                        <span>{pixelWidth > 0 ? `${pixelWidth}×${pixelHeight} px` : '已选区域'}</span>
                        {matchedSrPreview?.scale && needSrPreview && (
                          <span className="text-emerald-300">· {compareHold ? '原图' : `${matchedSrPreview.scale}×`}</span>
                        )}
                      </>
                    ) : (
                      <span>选区过小</span>
                    )}
                  </div>

                  {!panModeActive &&
                    HANDLE_SPECS.filter((spec) => !visibleResizeHandles || visibleResizeHandles.has(spec.handle)).map(
                      (spec) => (
                        <button
                          key={spec.handle}
                          type="button"
                          aria-label={`${spec.label}（方向键调整，Shift 加快）`}
                          data-resize-handle={spec.handle}
                          className={`group/handle absolute flex min-h-6 min-w-6 size-6 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-1 focus-visible:ring-offset-zinc-950 ${spec.className}`}
                          style={{ cursor: spec.cursor }}
                          onPointerDown={handleResizePointerDown(spec.handle)}
                          onKeyDown={handleResizeKeyDown(spec.handle)}
                        >
                          <span
                            aria-hidden="true"
                            className={`pointer-events-none block size-2.5 rounded-[2px] border border-sky-700 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.7)] transition-transform group-hover/handle:scale-110 group-focus-visible/handle:scale-110 ${spec.knobClassName}`}
                          />
                        </button>
                      ),
                    )}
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
                      <span className="absolute bottom-full left-0 mb-0.5 whitespace-nowrap rounded-md bg-emerald-950/95 px-1.5 py-0.5 font-mono text-xs font-semibold text-emerald-200 ring-1 ring-emerald-400/70">
                        {cand.text}
                      </span>
                    </div>
                  );
                })}
            </div>

            {/* Bottom translucent frosted floating capsule HUD */}
            <div
              role="toolbar"
              tabIndex={-1}
              aria-label="画布工具与缩放"
              data-floating-hud
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              className="absolute bottom-3 left-1/2 z-20 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-2xl bg-zinc-900/80 px-2 py-1 text-zinc-100 shadow-lg ring-1 ring-white/15 backdrop-blur-md"
            >
              <button
                type="button"
                aria-label="框选"
                aria-pressed={!panModeActive}
                title={formatShortcutTitle('框选与微调', 'tool-select', shortcutPreferences)}
                aria-keyshortcuts={formatAriaKeyShortcuts('tool-select', shortcutPreferences)}
                disabled={!loaded}
                onClick={() => setTool('select')}
                className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                  !panModeActive ? 'bg-white/20 text-white' : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <SquareDashedMousePointer className="size-3.5" />
                <span>框选</span>
              </button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="插入居中选区"
                title="在当前视野中心插入默认选区"
                disabled={!loaded}
                onClick={insertDefaultBox}
                className="h-7 rounded-full px-2.5 text-xs font-medium text-zinc-200 hover:bg-white/10 hover:text-white"
              >
                <Plus className="size-3.5" />
                <span>居中选区</span>
              </Button>
              <button
                type="button"
                aria-label="拖动"
                aria-pressed={panModeActive}
                title={
                  formatShortcutHint('tool-pan', shortcutPreferences)
                    ? `拖动画布 (${formatShortcutHint('tool-pan', shortcutPreferences)} 或按住空格)`
                    : '拖动画布 (按住空格)'
                }
                aria-keyshortcuts={formatAriaKeyShortcuts('tool-pan', shortcutPreferences)}
                disabled={!loaded || zoom <= REGION_MIN_ZOOM}
                onClick={() => setTool('pan')}
                className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                  panModeActive ? 'bg-white/20 text-white' : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Hand className="size-3.5" />
                <span>拖动</span>
              </button>

              <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />

              <button
                type="button"
                aria-label="缩小"
                title={formatShortcutTitle('缩小', 'zoom-out', shortcutPreferences)}
                aria-keyshortcuts={formatAriaKeyShortcuts('zoom-out', shortcutPreferences)}
                disabled={!loaded || zoom <= REGION_MIN_ZOOM}
                onClick={() => applyView(zoomRef.current - REGION_ZOOM_STEP)}
                className="inline-flex size-7 items-center justify-center rounded-full text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-35"
              >
                <ZoomOut className="size-3.5" />
              </button>
              <span
                className="min-w-10 text-center font-mono text-xs text-zinc-100 tabular-nums"
                aria-label={`当前缩放 ${Math.round(zoom * 100)}%`}
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                aria-label="放大"
                title={formatShortcutTitle('放大', 'zoom-in', shortcutPreferences)}
                aria-keyshortcuts={formatAriaKeyShortcuts('zoom-in', shortcutPreferences)}
                disabled={!loaded || zoom >= REGION_MAX_ZOOM}
                onClick={() => applyView(zoomRef.current + REGION_ZOOM_STEP)}
                className="inline-flex size-7 items-center justify-center rounded-full text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-35"
              >
                <ZoomIn className="size-3.5" />
              </button>

              <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />

              <button
                type="button"
                aria-label="复位缩放"
                title={formatShortcutTitle('复位视图', 'zoom-reset', shortcutPreferences)}
                aria-keyshortcuts={formatAriaKeyShortcuts('zoom-reset', shortcutPreferences)}
                disabled={!loaded || (zoom === REGION_MIN_ZOOM && pan.x === 0 && pan.y === 0)}
                onClick={() => applyView(REGION_MIN_ZOOM, { x: 0, y: 0 })}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-35"
              >
                <RotateCcw className="size-3.5" />
                <span>复位</span>
              </button>
              <button
                type="button"
                aria-label="聚焦选区"
                title={formatShortcutTitle('聚焦选区', 'focus-selection', shortcutPreferences)}
                aria-keyshortcuts={formatAriaKeyShortcuts('focus-selection', shortcutPreferences)}
                disabled={!loaded || !boxIsValid}
                onClick={focusSelection}
                className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-35"
              >
                <Crosshair className="size-3.5" />
                <span>聚焦选区</span>
              </button>
              {box && (
                <button
                  type="button"
                  aria-label="清除"
                  title="清除选框 (Esc)"
                  onClick={clearSelection}
                  className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs text-zinc-200 transition-colors hover:bg-white/10"
                >
                  <Trash2 className="size-3.5" />
                  <span>清除</span>
                </button>
              )}
            </div>
          </div>

          {/* Right Inspector: Loupe + Auto Recognition (flat neutral surfaces, 4px rhythm) */}
          <aside className="flex min-w-0 flex-col gap-4 rounded-xl bg-muted/30 p-3">
            {/* Section A: 4x Super-Res Loupe with Interactive Split Compare */}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">超分放大预览</h3>
                <div className="flex items-center gap-1.5">
                  {srLoading ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <LoaderCircle className="size-3 animate-spin" />
                      处理中
                    </span>
                  ) : matchedSrPreview && needSrPreview ? (
                    <span className="text-xs font-medium text-muted-foreground">
                      {backendLabel(matchedSrPreview.backend, matchedSrPreview.scale)}
                    </span>
                  ) : srMode === 'off' ? (
                    <span className="text-xs text-muted-foreground">原图 1×</span>
                  ) : null}

                  <button
                    type="button"
                    aria-label="原图与超分对比"
                    aria-pressed={compareMode}
                    disabled={!canCompare}
                    title={
                      formatShortcutHint('compare', shortcutPreferences)
                        ? `开启滑动对比（或按住 ${formatShortcutHint('compare', shortcutPreferences)} 键临时查看原图）`
                        : '开启滑动对比'
                    }
                    aria-keyshortcuts={formatAriaKeyShortcuts('compare', shortcutPreferences)}
                    onClick={() => setCompareMode((prev) => !prev)}
                    className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors disabled:opacity-35 ${
                      compareMode
                        ? 'bg-foreground text-background'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Columns2 className="size-3" />
                    <span>对比</span>
                  </button>
                </div>
              </div>

              <div className="flex min-h-36 items-center justify-center overflow-hidden rounded-lg bg-zinc-950 p-1">
                {!box || !boxIsValid ? (
                  <p className="px-4 py-6 text-center text-xs leading-5 text-zinc-400">
                    在画面拖动框选车牌或车尾，松手自动 4× 超分并识别
                  </p>
                ) : (
                  <div
                    ref={compareBoxRef}
                    data-sr-compare-container
                    className={`relative max-h-52 w-full overflow-hidden rounded-[6px] bg-black ${
                      showSplit ? 'cursor-ew-resize touch-none select-none' : ''
                    }`}
                    style={{ aspectRatio: `${cropAspect}` }}
                    onPointerDown={(event) => {
                      if (!showSplit) return;
                      event.preventDefault();
                      splitDraggingRef.current = event.pointerId;
                      event.currentTarget.setPointerCapture(event.pointerId);
                      updateSplitFromClientX(event.clientX);
                    }}
                    onPointerMove={(event) => {
                      if (splitDraggingRef.current !== event.pointerId) return;
                      updateSplitFromClientX(event.clientX);
                    }}
                    onPointerUp={(event) => {
                      if (splitDraggingRef.current === event.pointerId) {
                        splitDraggingRef.current = null;
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                        }
                      }
                    }}
                    onPointerCancel={() => { splitDraggingRef.current = null; }}
                    onLostPointerCapture={() => { splitDraggingRef.current = null; }}
                  >
                    {/* Base layer: exact 1x original crop */}
                    <img
                      src={frameSrc}
                      alt="当前框选区域原始裁剪"
                      draggable={false}
                      className="pointer-events-none absolute max-w-none"
                      style={{
                        width: `${100 / Math.max(0.001, box.width)}%`,
                        height: `${100 / Math.max(0.001, box.height)}%`,
                        left: `${(-box.x / Math.max(0.001, box.width)) * 100}%`,
                        top: `${(-box.y / Math.max(0.001, box.height)) * 100}%`,
                      }}
                    />

                    {/* Top layer: aligned 4x super-resolved crop (full or split-clipped) */}
                    {canCompare && matchedSrPreview && !compareHold && (
                      <img
                        src={matchedSrPreview.url}
                        alt="当前框选区域超分放大图"
                        draggable={false}
                        className="pointer-events-none absolute inset-0 h-full w-full object-fill"
                        style={showSplit ? { clipPath: `inset(0 ${100 - splitPercent}% 0 0)` } : undefined}
                      />
                    )}

                    {/* Hold-C original badge */}
                    {compareHold && canCompare && (
                      <span className="pointer-events-none absolute left-2 top-2 rounded bg-zinc-950/85 px-1.5 py-0.5 text-[11px] font-medium text-zinc-100 ring-1 ring-white/20">
                        原图 1×
                      </span>
                    )}

                    {/* Interactive split divider & thumb */}
                    {showSplit && (
                      <>
                        <div
                          data-split-divider
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-y-0 w-px bg-white/90 shadow-[0_0_4px_rgba(0,0,0,0.85)]"
                          style={{ left: `${splitPercent}%` }}
                        >
                          <div className="absolute left-1/2 top-1/2 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-zinc-900 shadow-md ring-1 ring-black/20">
                            <Columns2 className="size-3" />
                          </div>
                        </div>
                        <span className="pointer-events-none absolute left-2 top-2 rounded bg-zinc-950/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                          超分 {matchedSrPreview?.scale || '4'}×
                        </span>
                        <span className="pointer-events-none absolute right-2 top-2 rounded bg-zinc-950/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-200">
                          原图 1×
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              {showSplit && (
                <div className="space-y-1.5 rounded-lg bg-muted/40 px-2.5 py-2">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>超分 {matchedSrPreview?.scale || '4'}×</span>
                    <span className="font-mono tabular-nums">{Math.round(splitPercent)}%</span>
                    <span>原图 1×</span>
                  </div>
                  <Slider
                    aria-label="原图与超分对比分割位置"
                    aria-valuetext={`超分区域 ${Math.round(splitPercent)}%`}
                    min={5}
                    max={95}
                    step={1}
                    value={[splitPercent]}
                    onValueChange={(nextValue) => {
                      const next = Array.isArray(nextValue) ? nextValue[0] : nextValue;
                      if (typeof next === 'number' && Number.isFinite(next)) {
                        setSplitPercent(Math.max(5, Math.min(95, next)));
                      }
                    }}
                  />
                </div>
              )}

              {box && boxIsValid && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-xs text-muted-foreground tabular-nums">
                    <span>
                      {matchedSrPreview?.size && needSrPreview
                        ? `${matchedSrPreview.size.replace('->', ' → ')} px`
                        : pixelWidth > 0
                          ? `原图 ${pixelWidth}×${pixelHeight} px`
                          : ''}
                    </span>
                    {srError ? (
                      <span className="text-amber-600 dark:text-amber-400">{srError}</span>
                    ) : autoDarkActive ? (
                      <span className="font-sans text-amber-600 dark:text-amber-400">暗光已提亮</span>
                    ) : null}
                  </div>
                  <fieldset
                    aria-label="选区尺寸步进调整"
                    className="m-0 flex flex-wrap items-center justify-between gap-2 rounded-lg border-0 bg-muted/40 px-2 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-1">
                      <span className="text-muted-foreground">宽</span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        aria-label="减小选区宽度"
                        title="减小选区宽度"
                        disabled={!loaded || box.width <= MIN_BOX_NORM}
                        onClick={() => stepBoxSize({ width: -SIZE_STEP_NORM })}
                        className="min-h-6 min-w-6"
                      >
                        <Minus />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        aria-label="增大选区宽度"
                        title="增大选区宽度"
                        disabled={!loaded || box.width >= 1}
                        onClick={() => stepBoxSize({ width: SIZE_STEP_NORM })}
                        className="min-h-6 min-w-6"
                      >
                        <Plus />
                      </Button>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-muted-foreground">高</span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        aria-label="减小选区高度"
                        title="减小选区高度"
                        disabled={!loaded || box.height <= MIN_BOX_NORM}
                        onClick={() => stepBoxSize({ height: -SIZE_STEP_NORM })}
                        className="min-h-6 min-w-6"
                      >
                        <Minus />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        aria-label="增大选区高度"
                        title="增大选区高度"
                        disabled={!loaded || box.height >= 1}
                        onClick={() => stepBoxSize({ height: SIZE_STEP_NORM })}
                        className="min-h-6 min-w-6"
                      >
                        <Plus />
                      </Button>
                    </div>
                  </fieldset>
                </div>
              )}
            </section>

            <div className="h-px bg-border" aria-hidden="true" />

            {/* Section B: Auto Recognition Status & Results */}
            <section className="flex min-h-0 flex-1 flex-col gap-2.5" aria-live="polite">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">识别结果</h3>
                {busy && (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {(elapsedMs / 1000).toFixed(1)}s
                  </span>
                )}
              </div>

              {busy ? (
                <div className="space-y-2 rounded-lg bg-muted/55 p-3">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
                    <span>
                      {srMode === '4x-hq'
                        ? '正在执行 4× 精修与多引擎识别…'
                        : srMode === '4x'
                          ? '正在执行 4× 超分与多引擎识别…'
                          : '正在识别选区画面…'}
                    </span>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div className="h-full w-1/2 animate-pulse rounded-full bg-foreground/60" />
                  </div>
                </div>
              ) : errorMessage ? (
                <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 p-3 text-xs text-destructive">
                  <p>{errorMessage}</p>
                  {boxIsValid && (
                    <Button type="button" size="sm" variant="outline" onClick={() => void recognize()}>
                      重新识别
                    </Button>
                  )}
                </div>
              ) : freshResult ? (
                <div className="space-y-2.5 overflow-y-auto">
                  {primaryCandidate ? (
                    <div className="space-y-2">
                      {/* Primary result card: clean neutral surface with single strong CTA */}
                      <div className="space-y-2.5 rounded-lg bg-muted/60 p-3">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-mono text-xl font-semibold tracking-wider text-foreground tabular-nums">
                            {primaryCandidate.text}
                          </span>
                          <span className="font-mono text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-400">
                            {Math.round(primaryCandidate.confidence * 100)}%
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">
                            {engineLabel(primaryCandidate.engine)}
                            {primaryCandidate.inferredPrefix ? ' · 前缀待核对' : ''}
                          </span>
                          {onApplyPlate && (() => {
                            const isCurrent =
                              Boolean(currentPlate) &&
                              primaryCandidate.text.replace(/[·•.\s-]/gu, '') ===
                                currentPlate.replace(/[·•.\s-]/gu, '');
                            return (
                              <Button
                                type="button"
                                size="sm"
                                variant={isCurrent ? 'secondary' : 'default'}
                                onClick={() => applyCandidate(primaryCandidate.text, primaryCandidate)}
                              >
                                <Check className="size-3.5" />
                                {isCurrent ? '已采用' : '填入车牌 ↵'}
                              </Button>
                            );
                          })()}
                        </div>
                      </div>

                      {secondaryCandidates.length > 0 && (
                        <ul className="space-y-1">
                          {secondaryCandidates.map((cand) => (
                            <li
                              key={`${cand.text}-${cand.engine}`}
                              className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="font-mono font-medium text-foreground">{cand.text}</span>
                                <span className="text-muted-foreground tabular-nums">
                                  {Math.round(cand.confidence * 100)}%
                                </span>
                              </div>
                              {onApplyPlate && (
                                <button
                                  type="button"
                                  className="shrink-0 font-medium text-foreground/80 hover:text-foreground hover:underline"
                                  onClick={() => applyCandidate(cand.text, cand)}
                                >
                                  采用
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : freshResult.rawObservations && freshResult.rawObservations.length > 0 ? (
                    <div className="space-y-2 rounded-lg bg-muted/55 p-3">
                      <p className="text-xs text-muted-foreground">未匹配完整车牌，点击画面字符可补全：</p>
                      <div className="flex flex-wrap gap-1.5">
                        {freshResult.rawObservations.map((obs) => (
                          <button
                            key={`${obs.engine}-${obs.text}`}
                            type="button"
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-background px-2 py-1 font-mono text-xs text-foreground shadow-xs hover:bg-accent"
                            title={`来源：${engineLabel(obs.engine)}`}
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
                    <div className="space-y-2.5 rounded-lg bg-muted/55 p-3">
                      <p className="text-xs leading-5 text-foreground">未读到有效车牌或字符。</p>
                      <div className="flex flex-wrap gap-1.5">
                        {darkMode !== 'on' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => setDarkMode('on')}
                          >
                            <Moon className="size-3.5" />
                            开启夜视并重试
                          </Button>
                        )}
                        {srMode !== '4x-hq' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setSrMode('4x-hq')}
                          >
                            尝试 4× 精修
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Progressive disclosure: recognition steps & timings */}
                  {freshResult.steps && freshResult.steps.length > 0 && (
                    <details className="group rounded-lg bg-muted/40 px-2.5 py-2 text-xs">
                      <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-muted-foreground hover:text-foreground">
                        <span>查看识别步骤与耗时</span>
                        <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
                      </summary>
                      <ol className="mt-2 space-y-1.5 border-t border-border/60 pt-2">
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
                    </details>
                  )}

                  {freshResult.warnings.length > 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      {freshResult.warnings.join(' ')}
                    </p>
                  )}
                </div>
              ) : (
                <p className="rounded-lg bg-muted/40 px-3 py-4 text-xs leading-5 text-muted-foreground">
                  拖动框选目标后将自动运行 4× 超分与本机识别。
                </p>
              )}
            </section>
          </aside>
        </div>

        {/* Minimal footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="font-mono text-xs text-muted-foreground tabular-nums">
            {box && !boxIsValid ? (
              <span className="font-sans text-amber-700 dark:text-amber-400">
                选区太小（需大于画面 0.8%）
              </span>
            ) : currentPlate ? (
              <span className="font-sans">
                当前车牌：<strong className="font-mono text-foreground">{currentPlate}</strong>
              </span>
            ) : boxIsValid && pixelWidth > 0 ? (
              <span>选区 {pixelWidth}×{pixelHeight} px</span>
            ) : null}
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
              variant="secondary"
              disabled={!loaded || busy || !boxIsValid}
              onClick={() => void recognize()}
            >
              {busy ? <LoaderCircle className="animate-spin" /> : <ScanLine />}
              {busy ? '识别中…' : '重新识别'}
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
