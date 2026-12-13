'use client';
import {measuredOperation, UsageOperationError, usageIdentity} from '../lib/telemetry/client';
/* oxlint-disable next/no-img-element -- Show the original local frame without an image transformation. */
import * as React from 'react';
import { Hand, LoaderCircle, RotateCcw, ScanLine, SquareDashedMousePointer, ZoomIn, ZoomOut } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from './ui/dialog';
import { Button } from './ui/button';
import type { NormalizedBox } from '@/lib/recognition/ocr-geometry';
import type { PlateRegionResult } from '@/lib/recognition/plate-region';
import {
  clampRegionPan,
  clampRegionZoom,
  normalizedBoxFromPoints,
  REGION_MAX_ZOOM,
  REGION_MIN_ZOOM,
  REGION_ZOOM_STEP,
  viewportPointToNormalizedFrame,
  wheelRegionZoom,
  zoomRegionAt,
  type RegionPan,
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

export function PlateRegionDialog({
  source,
  onClose,
  onResult,
}: {
  source: PlateRegionSource;
  onClose: () => void;
  onResult: (result: PlateRegionResult) => void;
}) {
  const [box, setBox] = React.useState<NormalizedBox | null>(null);
  const [loaded, setLoaded] = React.useState(false),
    [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [ratio, setRatio] = React.useState(16 / 9);
  const [stageSize, setStageSize] = React.useState<RegionViewportSize>({ width: 0, height: 0 });
  const [zoom, setZoom] = React.useState(REGION_MIN_ZOOM);
  const [pan, setPan] = React.useState<RegionPan>({ x: 0, y: 0 });
  const [tool, setTool] = React.useState<'select' | 'pan'>('select');
  const [spacePressed, setSpacePressed] = React.useState(false);
  const [panning, setPanning] = React.useState(false);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const zoomRef = React.useRef(zoom);
  const panRef = React.useRef(pan);
  const anchor = React.useRef<{ x: number; y: number } | null>(null);
  const panDrag = React.useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const request = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => request.current?.abort(), []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !event.repeat) setSpacePressed(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false);
    };
    const onBlur = () => setSpacePressed(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  React.useEffect(() => {
    const host = containerRef.current;
    if (!host || ratio <= 0) return;
    const measure = () => {
      const maxHeight = Math.max(240, window.innerHeight * 0.62);
      const width = Math.min(host.clientWidth, maxHeight * ratio);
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
  }, [ratio]);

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

  React.useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      if (!loaded || !Number.isFinite(event.deltaY) || event.deltaY === 0 || stageSize.width <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = stage.getBoundingClientRect();
      const nextZoom = wheelRegionZoom(
        zoomRef.current,
        event.deltaY,
        event.deltaMode,
        stageSize.height,
        event.ctrlKey || event.metaKey,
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

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return viewportPointToNormalizedFrame(
      { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      { width: bounds.width, height: bounds.height },
      zoomRef.current,
      panRef.current,
    );
  };

  const recognize = async () => {
    if (!box || busy) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const result = await measuredOperation(source.caseId, 'ocr', async () => {
        const response = await fetch('/api/local/plate-region', {
          method:'POST', headers:{'content-type':'application/json'}, signal:controller.signal,
          body:JSON.stringify({...source,box,usage:usageIdentity(source.caseId)}),
        });
        const value = await response.json().catch(() => null) as (PlateRegionResult & {error?:{message?:string}}) | null;
        if (!response.ok)
          throw new UsageOperationError(value?.error?.message ?? '局部识别未完成，请重试。', 'request_error');
        if (!value || value.videoId !== source.regionVideoId || value.sourceFingerprint !== source.sourceFingerprint ||
            !Array.isArray(value.candidates) || !Array.isArray(value.warnings))
          throw new UsageOperationError('画面来源已变化，请重新框选。', 'invalid_result');
        return value;
      }, {action:'region'}, value => ({
        count:value.candidates.length,
        ...(value.candidates.length?{}:{outcome:'skipped',reason:'no_results'}),
      }));
      if (controller.signal.aborted) return;
      onResult(result);
      setMessage(
        result.candidates.length
          ? `找到 ${new Set(result.candidates.map((p) => p.text)).size} 个号码候选，已加入目标车牌区。请对照原帧选择。`
          : '这个区域没有读到完整号码。可以重新框选、换一个清晰时刻，或手动填写。',
      );
      if (result.warnings.length)
        setMessage((current) => current + ' ' + result.warnings.join(' '));
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(error instanceof Error ? error.message : '局部识别未完成。');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const panModeActive = zoom > REGION_MIN_ZOOM && (tool === 'pan' || spacePressed);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          request.current?.abort();
          onClose();
        }
      }}
    >
      <DialogContent className="max-h-[95vh] overflow-y-auto sm:max-w-4xl">
        <DialogTitle>框选当前画面补识别</DialogTitle>
        <DialogDescription>
          拖动框选车辆或车牌所在区域，仅在本机识别。支持放大后精确框选，结果将映射回原片坐标。
        </DialogDescription>
        <div
          className="flex flex-wrap items-center gap-1 rounded-md border bg-muted/40 px-2 py-1"
          role="toolbar"
          aria-label="框选画面缩放控制"
        >
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="缩小"
            title="缩小"
            disabled={!loaded || zoom <= REGION_MIN_ZOOM}
            onClick={() => applyView(zoomRef.current - REGION_ZOOM_STEP)}
          >
            <ZoomOut className="size-4" />
          </Button>
          <span
            className="min-w-12 text-center font-mono text-xs tabular-nums"
            aria-label={`当前缩放 ${Math.round(zoom * 100)}%`}
          >
            {Math.round(zoom * 100)}%
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="放大"
            title="放大"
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
            title="复位缩放"
            disabled={!loaded || (zoom === REGION_MIN_ZOOM && pan.x === 0 && pan.y === 0)}
            onClick={() => applyView(REGION_MIN_ZOOM, { x: 0, y: 0 })}
          >
            <RotateCcw className="size-4" />
            复位
          </Button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          <Button
            type="button"
            size="sm"
            variant={!panModeActive ? 'secondary' : 'ghost'}
            disabled={!loaded}
            aria-pressed={!panModeActive}
            onClick={() => setTool('select')}
          >
            <SquareDashedMousePointer className="size-4" />
            框选
          </Button>
          <Button
            type="button"
            size="sm"
            variant={panModeActive ? 'secondary' : 'ghost'}
            disabled={!loaded || zoom <= REGION_MIN_ZOOM}
            aria-pressed={panModeActive}
            onClick={() => setTool('pan')}
          >
            <Hand className="size-4" />
            拖动画面
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            滚轮缩放{zoom > REGION_MIN_ZOOM ? ' · 按住空格拖动画面' : ''}
          </span>
        </div>
        <div ref={containerRef} className="flex w-full justify-center">
          <div
            ref={stageRef}
            className={`relative touch-none select-none overflow-hidden rounded bg-black ${panModeActive ? (panning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-crosshair'}`}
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
            onPointerDown={(event) => {
              if (!loaded || busy) return;
              if (event.button === 1 || (event.button === 0 && panModeActive)) {
                panDrag.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY };
                setPanning(true);
                event.currentTarget.setPointerCapture(event.pointerId);
                return;
              }
              if (event.button !== 0) return;
              anchor.current = point(event);
              setBox(null);
              setMessage('');
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (panDrag.current && panDrag.current.pointerId === event.pointerId) {
                const dx = event.clientX - panDrag.current.lastX;
                const dy = event.clientY - panDrag.current.lastY;
                panDrag.current.lastX = event.clientX;
                panDrag.current.lastY = event.clientY;
                applyView(zoomRef.current, { x: panRef.current.x + dx, y: panRef.current.y + dy });
                return;
              }
              if (!anchor.current) return;
              const current = point(event);
              setBox(normalizedBoxFromPoints(anchor.current, current));
            }}
            onPointerUp={(event) => {
              if (panDrag.current && panDrag.current.pointerId === event.pointerId) {
                panDrag.current = null;
                setPanning(false);
              }
              anchor.current = null;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerCancel={() => {
              panDrag.current = null;
              setPanning(false);
              anchor.current = null;
              setBox(null);
            }}
          >
            <div
              className="absolute inset-0 origin-center"
              style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
            >
              <img
                className="block h-full w-full object-contain"
                draggable={false}
                alt="当前原片完整画面"
                src={`/api/local/frame/${encodeURIComponent(source.regionVideoId)}?offset=${source.offsetSeconds}&source=${encodeURIComponent(source.sourceFingerprint)}&snap=previous`}
                onLoad={(event) => {
                  const img = event.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setRatio(img.naturalWidth / img.naturalHeight);
                  }
                  setLoaded(true);
                }}
                onError={() => {
                  setLoaded(false);
                  setMessage('原帧读取失败，请返回原片重新定位。');
                }}
              />
              {box && (
                <span
                  className="pointer-events-none absolute border-2 border-primary bg-primary/10"
                  style={{
                    left: `${box.x * 100}%`,
                    top: `${box.y * 100}%`,
                    width: `${box.width * 100}%`,
                    height: `${box.height * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        </div>
        {message && (
          <output className="block text-sm text-muted-foreground">
            {message}
          </output>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              request.current?.abort();
              onClose();
            }}
          >
            返回研判
          </Button>
          <Button
            disabled={
              !loaded || busy || !box || box.width < 0.008 || box.height < 0.008
            }
            onClick={() => void recognize()}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <ScanLine />}
            {busy ? '正在本机识别…' : '识别框选区域'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
