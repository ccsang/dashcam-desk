'use client';
/* oxlint-disable next/no-img-element -- Show the original local evidence bytes. */
import * as React from 'react';
import { usePanZoomNavigation } from '../hooks/use-pan-zoom-navigation';
import { reviewImageLayout } from '../lib/review/video-viewport';
import { PanZoomToolbar } from './pan-zoom-toolbar';

type Props = {
  src: string;
  alt: string;
  className?: string;
  controls?: boolean;
  onLoad?: () => void;
  onError?: () => void;
};

/** Display-only zoom. It never changes extracted frames, crops or exported files. */
export function ZoomableImage(props: Props) {
  return <ImageViewport key={props.src} {...props} />;
}

function ImageViewport({
  src,
  alt,
  className = '',
  controls = true,
  onLoad,
  onError,
}: Props) {
  const root = React.useRef<HTMLDivElement>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = React.useState(16 / 9);
  const [size, setSize] = React.useState({ width: 0, height: 0 });

  React.useEffect(() => {
    const host = root.current;
    if (!host) return;
    const measure = () => {
      const width = Math.min(host.clientWidth, host.clientHeight * ratio);
      setSize({ width, height: width / ratio });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    measure();
    return () => observer.disconnect();
  }, [ratio]);

  const onStagePointerDown = React.useCallback(() => {
    if (controls) stage.current?.focus({ preventScroll: true });
  }, [controls]);

  const nav = usePanZoomNavigation({
    stageRef: stage,
    size,
    keyboardEnabled: controls,
    stopDoubleClickPropagation: true,
    onStagePointerDown,
  });

  return (
    <div
      ref={root}
      className={`relative flex items-center justify-center overflow-hidden bg-muted ${className}`}
      data-zoomable-image
    >
      <div
        ref={stage}
        tabIndex={controls ? 0 : undefined}
        role={controls ? 'application' : undefined}
        aria-roledescription={controls ? '可缩放图片画布' : undefined}
        aria-label={
          controls
            ? `${alt}，可缩放图片画布，按加减号缩放，放大后按方向键平移，按 0 复位`
            : undefined
        }
        className={`relative overflow-hidden ${nav.zoom > 1 ? `${nav.isPanning ? 'cursor-grabbing' : 'cursor-grab'} touch-none` : ''} ${controls ? 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring' : ''}`}
        style={
          size.width
            ? { width: size.width, height: size.height }
            : { width: '100%', height: '100%' }
        }
        {...nav.stageHandlers}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          className="absolute block max-w-none object-contain"
          style={reviewImageLayout(nav.zoom, nav.pan)}
          onLoad={(event) => {
            const image = event.currentTarget;
            if (image.naturalWidth && image.naturalHeight) {
              setRatio(image.naturalWidth / image.naturalHeight);
            }
            onLoad?.();
          }}
          onError={onError}
        />
      </div>
      {nav.zoom > 1 ? (
        <output
          className="pointer-events-none absolute bottom-1 right-1 rounded bg-background/90 px-1 font-mono text-[10px]"
          aria-label={`图片缩放 ${Math.round(nav.zoom * 100)}%`}
        >
          {Math.round(nav.zoom * 100)}%
        </output>
      ) : null}
      {controls ? (
        <PanZoomToolbar
          ariaLabel="图片缩放控制"
          subjectLabel="图片"
          variant="overlay"
          zoom={nav.zoom}
          canZoomIn={nav.canZoomIn}
          canZoomOut={nav.canZoomOut}
          canReset={nav.canReset}
          canPan={nav.canPan}
          announcement={nav.announcement}
          onZoomIn={nav.zoomIn}
          onZoomOut={nav.zoomOut}
          onReset={() => nav.reset({ announce: true })}
          onPan={(direction) => nav.panDirection(direction)}
        />
      ) : null}
    </div>
  );
}
