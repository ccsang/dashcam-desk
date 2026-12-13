'use client';
/* oxlint-disable next/no-img-element -- Show the original local evidence bytes. */
import * as React from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from './ui/button';
import { clampReviewVideoPan, clampReviewVideoZoom, reviewImageLayout, wheelReviewVideoZoom, zoomReviewVideoAt } from '../lib/review/video-viewport';

type Props = {src: string; alt: string; className?: string; controls?: boolean; onLoad?: () => void; onError?: () => void};

/** Display-only zoom. It never changes extracted frames, crops or exported files. */
export function ZoomableImage(props: Props) {
  return <ImageViewport key={props.src} {...props} />;
}

function ImageViewport({src, alt, className = '', controls = false, onLoad, onError}: Props) {
  const root = React.useRef<HTMLDivElement>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = React.useState(16 / 9);
  const [size, setSize] = React.useState({width: 0, height: 0});
  const [view, setView] = React.useState({zoom: 1, pan: {x: 0, y: 0}});
  const current = React.useRef(view);
  const drag = React.useRef<{id: number; x: number; y: number; moved: boolean} | null>(null);
  const suppressClick = React.useRef(false);
  const apply = React.useCallback((next: typeof view) => {current.current = next; setView(next);}, []);
  React.useEffect(() => {
    const host = root.current;
    if (!host) return;
    const measure = () => {
      const width = Math.min(host.clientWidth, host.clientHeight * ratio);
      setSize({width, height: width / ratio});
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host); measure();
    return () => observer.disconnect();
  }, [ratio]);
  React.useEffect(() => {
    apply({...current.current, pan: clampReviewVideoPan(current.current.pan, size, current.current.zoom)});
  }, [size, apply]);
  React.useEffect(() => {
    const host = stage.current;
    if (!host) return;
    const wheel = (event: WheelEvent) => {
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault(); event.stopPropagation();
      const rect = host.getBoundingClientRect();
      const next = wheelReviewVideoZoom(current.current.zoom, event.deltaY, event.deltaMode, size.height, event.ctrlKey || event.metaKey);
      apply(zoomReviewVideoAt(current.current.zoom, next, current.current.pan, size, {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      }));
    };
    host.addEventListener('wheel', wheel, {passive: false});
    return () => host.removeEventListener('wheel', wheel);
  }, [size, apply]);
  const change = (amount: number) => {
    const zoom = clampReviewVideoZoom(current.current.zoom + amount);
    apply({zoom, pan: clampReviewVideoPan(current.current.pan, size, zoom)});
  };
  return <div ref={root} className={`relative flex items-center justify-center overflow-hidden bg-muted ${className}`} data-zoomable-image>
    <div ref={stage} className={`relative overflow-hidden ${view.zoom > 1 ? 'cursor-grab touch-none' : ''}`}
      style={size.width ? {width: size.width, height: size.height} : {width: '100%', height: '100%'}}
      onDoubleClick={event => {event.preventDefault(); event.stopPropagation(); apply({zoom: current.current.zoom === 1 ? 2 : 1, pan: {x: 0, y: 0}});}}
      onPointerDown={event => {
        suppressClick.current = false;
        if (event.button !== 0 || current.current.zoom <= 1) return;
        drag.current = {id: event.pointerId, x: event.clientX, y: event.clientY, moved: false};
      }}
      onPointerMove={event => {
        const pointer = drag.current;
        if (!pointer || pointer.id !== event.pointerId) return;
        const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
        if (!pointer.moved && Math.hypot(dx, dy) < 4) return;
        pointer.moved = true; suppressClick.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.x = event.clientX; pointer.y = event.clientY;
        apply({...current.current, pan: clampReviewVideoPan({x: current.current.pan.x + dx, y: current.current.pan.y + dy}, size, current.current.zoom)});
        event.preventDefault();
      }}
      onPointerUp={event => {if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); drag.current = null;}}
      onPointerCancel={() => {drag.current = null;}}
      onLostPointerCapture={() => {drag.current = null;}}
      onClickCapture={event => {if (suppressClick.current) {event.preventDefault(); event.stopPropagation(); suppressClick.current = false;}}}
    >
      <img src={src} alt={alt} draggable={false} className="absolute block max-w-none object-contain"
        style={reviewImageLayout(view.zoom, view.pan)}
        onLoad={event => {const image = event.currentTarget; if (image.naturalWidth && image.naturalHeight) setRatio(image.naturalWidth / image.naturalHeight); onLoad?.();}}
        onError={onError} />
    </div>
    {view.zoom > 1 ? <output className="pointer-events-none absolute bottom-1 right-1 rounded bg-background/90 px-1 font-mono text-[10px]" aria-label={`图片缩放 ${Math.round(view.zoom * 100)}%`}>{Math.round(view.zoom * 100)}%</output> : null}
    {controls ? <div className="absolute right-2 top-2 flex items-center gap-1 rounded bg-background/95 p-1" role="toolbar" aria-label="图片缩放控制">
      <Button size="icon-sm" variant="ghost" disabled={view.zoom <= 1} onClick={() => change(-0.25)} aria-label="缩小图片"><ZoomOut /></Button>
      <Button size="icon-sm" variant="ghost" disabled={view.zoom >= 4} onClick={() => change(0.25)} aria-label="放大图片"><ZoomIn /></Button>
      <Button size="icon-sm" variant="ghost" disabled={view.zoom === 1} onClick={() => apply({zoom: 1, pan: {x: 0, y: 0}})} aria-label="复位图片"><RotateCcw /></Button>
    </div> : null}
  </div>;
}
