'use client';

import {
  Pause,
  Play,
  RotateCcw,
  StepBack,
  StepForward,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as React from 'react';
import { featureUsed } from '../lib/telemetry/client';
import type { ReviewPlayer } from '../lib/review/player';
import { MyGoReviewPlayer } from '../lib/review/mygo-native-player';
import {
  clampReviewVideoPan,
  clampReviewVideoZoom,
  reviewImageLayout,
  shouldResetViewportTransform,
  wheelReviewVideoZoom,
  zoomReviewVideoAt,
  REVIEW_VIDEO_MAX_ZOOM,
  REVIEW_VIDEO_MIN_ZOOM,
  type VideoPan,
  type VideoViewportSize,
} from '../lib/review/video-viewport';
import { Button } from './ui/button';
import { TaskFeedback } from './task-feedback';

const FALLBACK_VIDEO_RATIO = 16 / 9;
const MAX_VIDEO_HEIGHT_RATIO = 0.48;
const FULLSCREEN_CONTROL_BAR_HEIGHT = 52;
const ZOOM_STEP = 0.25;

type SelectedFrame = {src: string; offsetSeconds: number; label: string};

export type ReviewVideoViewportProps = {
  videoRef: React.RefObject<ReviewPlayer | null>;
  src: string | undefined;
  sourceKey: string;
  eventId?: string;
  sourceFingerprint?: string;
  children?: React.ReactNode;
  /** Optional playback/seek controls rendered outside the transformed media. */
  controlSlot?: React.ReactNode;
  actionSlot?: React.ReactNode;
  compact?: boolean;
  playbackPreview?: {src: string; seconds: number; hasPendingSourceSeek?: () => boolean};
  selectedFrame?: SelectedFrame;
  onLeaveSelectedFrame?: (frame: SelectedFrame) => void;
  onFirstFrameReady?: () => void;
};

type FrameSize = VideoViewportSize;

function ratioFromVideo(video: ReviewPlayer) {
  if (video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  return video.videoWidth / video.videoHeight;
}

function sameSize(a: FrameSize | null, b: FrameSize) {
  return (
    !!a &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * A source-ratio-aware review player with shared zoom and pan for playback and evidence.
 * The zoom toolbar stays fixed in the viewport.
 */
export function ReviewVideoViewport({
  videoRef,
  src,
  sourceKey,
  eventId,
  sourceFingerprint,
  children,
  controlSlot,
  actionSlot,
  compact = false,
  playbackPreview,
  selectedFrame,
  onLeaveSelectedFrame,
  onFirstFrameReady,
}: ReviewVideoViewportProps) {
  const caseIdentity = eventId ?? '';
  const mediaIdentity = `${caseIdentity}\u0000${sourceKey}\u0000${src ?? ''}\u0000${sourceFingerprint ?? ''}`;
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const nativeRef = React.useRef<MyGoReviewPlayer | null>(null);
  const desktop = typeof window !== 'undefined' ? window.evidenceDesktop : undefined;
  const nativeBridge = desktop?.shell === 'mygo' ? desktop.nativeReviewPlayer : undefined;
  const playbackSrc = desktop?.shell === 'mygo' && desktop.channel === 'production'
    ? src && sourceKey && sourceFingerprint
      ? `/api/local/media/${encodeURIComponent(sourceKey)}?source=${encodeURIComponent(sourceFingerprint)}`
      : undefined
    : src;
  const nativeLayout = Boolean(nativeBridge && playbackSrc && sourceFingerprint);
  const assignVideo = React.useCallback((video: HTMLVideoElement | null) => {
    nativeRef.current?.close();
    nativeRef.current = video && nativeBridge && playbackSrc && sourceFingerprint
      ? new MyGoReviewPlayer(video, playbackSrc, nativeBridge, sourceKey, sourceFingerprint) : null;
    videoRef.current = nativeRef.current ?? video;
  }, [nativeBridge, playbackSrc, sourceFingerprint, sourceKey, videoRef]);
  const [ratio, setRatio] = React.useState(FALLBACK_VIDEO_RATIO);
  const [frameSize, setFrameSize] = React.useState<FrameSize | null>(null);
  const [zoom, setZoom] = React.useState(REVIEW_VIDEO_MIN_ZOOM);
  const [pan, setPan] = React.useState<VideoPan>({x: 0, y: 0});
  const [isPanning, setIsPanning] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [mediaState, setMediaState] = React.useState<'loading'|'ready'|'seeking'|'failed'>(playbackSrc?'loading':'failed');
  const [previousCase, setPreviousCase] = React.useState(caseIdentity);
  const [previousMedia, setPreviousMedia] = React.useState(mediaIdentity);
  if (previousCase !== caseIdentity) {
    setPreviousCase(caseIdentity);
    setPreviousMedia(mediaIdentity);
    setRatio(FALLBACK_VIDEO_RATIO);
    setMediaState(playbackSrc ? 'loading' : 'failed');
    setIsPlaying(false);
    setIsPanning(false);
    if (shouldResetViewportTransform(previousCase, caseIdentity)) {
      setZoom(REVIEW_VIDEO_MIN_ZOOM);
      setPan({x: 0, y: 0});
    }
  } else if (previousMedia !== mediaIdentity) {
    // Keep zoom, pan, and aspect ratio when advancing across relay segments of the same case.
    setPreviousMedia(mediaIdentity);
    setMediaState(playbackSrc ? 'loading' : 'failed');
    setIsPlaying(false);
    setIsPanning(false);
  }
  const zoomRef = React.useRef(zoom);
  const panRef = React.useRef(pan);
  const dragRef = React.useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    dragging: boolean;
  } | null>(null);

  const setZoomAndPan = React.useCallback(
    (nextZoom: number, nextPan: VideoPan = panRef.current) => {
      const clampedZoom = clampReviewVideoZoom(nextZoom);
      const size = frameSize ?? {width: 0, height: 0};
      const clampedPan = clampReviewVideoPan(nextPan, size, clampedZoom);
      zoomRef.current = clampedZoom;
      panRef.current = clampedPan;
      setZoom(clampedZoom);
      setPan(clampedPan);
    },
    [frameSize],
  );

  const resetTransform = React.useCallback(() => {
    zoomRef.current = REVIEW_VIDEO_MIN_ZOOM;
    panRef.current = {x: 0, y: 0};
    setZoom(REVIEW_VIDEO_MIN_ZOOM);
    setPan({x: 0, y: 0});
  }, []);

  React.useLayoutEffect(() => {
    zoomRef.current = REVIEW_VIDEO_MIN_ZOOM;
    panRef.current = {x: 0, y: 0};
    if (document.fullscreenElement && document.fullscreenElement === viewportRef.current) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [caseIdentity]);

  React.useLayoutEffect(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && stageRef.current?.hasPointerCapture(drag.pointerId)) {
      stageRef.current.releasePointerCapture(drag.pointerId);
    }
  }, [mediaIdentity]);

  React.useLayoutEffect(() => {
    if (children) nativeRef.current?.useWebPlayback();
    else nativeRef.current?.syncLayout();
  }, [children, frameSize, mediaIdentity, pan, selectedFrame, zoom]);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const started = performance.now();
    let reportedReady = false;
    let reportedError = false;
    let notifiedFirstFrame = false;

    const updateMetadata = () => {
      const nextRatio = ratioFromVideo(video);
      if (nextRatio) setRatio(nextRatio);
    };
    const loaded = () => {
      if (videoRef.current !== video) return;
      const ready = video.readyState >= 2;
      const seeking = video.seeking;
      setMediaState(seeking ? 'seeking' : ready ? 'ready' : 'loading');
      if (ready && !seeking && !notifiedFirstFrame) {
        notifiedFirstFrame = true;
        onFirstFrameReady?.();
      }
      if (ready && eventId && playbackSrc && !reportedReady) {
        reportedReady = true;
        featureUsed('source_video','load',eventId,{outcome:'success',durationMs:performance.now()-started});
      }
    };
    const loading = () => setMediaState('loading');
    const seeking = () => setMediaState('seeking');
    const failed = () => {
      setMediaState('failed');
      if (!eventId || !playbackSrc || reportedError) return;
      reportedError = true;
      const code = video.error?.code;
      featureUsed('source_video','load',eventId,{
        outcome:code === 1 ? 'cancelled' : 'failed',
        reason:code === 2 ? 'network' : code === 3 ? 'invalid_result' : code === 4 ? 'unavailable' : undefined,
        durationMs:performance.now()-started,
      });
    };
    const handlers = {loadeddata:loaded, canplay:loaded, playing:loaded, waiting:loading, seeking, seeked:loaded, error:failed};
    for (const [event, handler] of Object.entries(handlers)) video.addEventListener(event, handler);

    video.addEventListener('loadedmetadata', updateMetadata);
    if (video.readyState >= 1) updateMetadata();
    if (video.error) failed();
    else if (video.readyState>=2) loaded();
    return () => {video.removeEventListener('loadedmetadata', updateMetadata);for(const [event,handler] of Object.entries(handlers))video.removeEventListener(event,handler);};
  }, [videoRef, mediaIdentity, playbackSrc, eventId, onFirstFrameReady]);

  const measureFrame = React.useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport || ratio <= 0) return;

    const availableWidth = viewport.clientWidth;
    if (availableWidth <= 0) return;

    const viewportHeight =
      typeof window !== 'undefined'
        ? window.visualViewport?.height || window.innerHeight
        : 0;
    const fitWorkspace = compact && window.matchMedia('(min-width: 1024px)').matches;
    const workspaceHeight = nativeLayout
      ? viewport.clientHeight - (parseFloat(getComputedStyle(viewport).paddingTop) || 0)
      : viewport.clientHeight;
    const maxHeight = Math.max(
      1,
      isFullscreen
        ? viewportHeight - FULLSCREEN_CONTROL_BAR_HEIGHT
        : fitWorkspace ? workspaceHeight : viewportHeight * MAX_VIDEO_HEIGHT_RATIO,
    );
    const width = Math.min(availableWidth, maxHeight * ratio);
    const nextSize = {width, height: width / ratio};
    setFrameSize((previous) => (sameSize(previous, nextSize) ? previous : nextSize));
  }, [isFullscreen, ratio, compact, nativeLayout]);

  React.useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    let frame = 0;
    const scheduleMeasure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureFrame);
    };
    const resizeObserver = new ResizeObserver(scheduleMeasure);
    resizeObserver.observe(viewport);
    window.addEventListener('resize', scheduleMeasure);
    window.visualViewport?.addEventListener('resize', scheduleMeasure);
    scheduleMeasure();

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      window.visualViewport?.removeEventListener('resize', scheduleMeasure);
    };
  }, [measureFrame]);

  React.useEffect(() => {
    const handleFullscreenChange = () => {
      if (document.fullscreenElement === viewportRef.current) nativeRef.current?.useWebPlayback();
      setIsFullscreen(document.fullscreenElement === viewportRef.current);
      measureFrame();
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, [measureFrame]);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const play = () => setIsPlaying(true);
    const pause = () => setIsPlaying(false);
    video.addEventListener('play', play);
    video.addEventListener('pause', pause);
    video.addEventListener('ended', pause);
    video.addEventListener('emptied', pause);
    if (!video.paused) play();
    return () => {
      video.removeEventListener('play', play);
      video.removeEventListener('pause', pause);
      video.removeEventListener('ended', pause);
      video.removeEventListener('emptied', pause);
    };
  }, [videoRef, mediaIdentity]);

  React.useEffect(() => {
    if (!frameSize) return;
    const clamped = clampReviewVideoPan(panRef.current, frameSize, zoomRef.current);
    if (clamped.x === panRef.current.x && clamped.y === panRef.current.y) return;
    panRef.current = clamped;
    setPan(clamped);
  }, [frameSize]);

  const changeZoom = React.useCallback(
    (delta: number) => setZoomAndPan(zoomRef.current + delta),
    [setZoomAndPan],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (zoomRef.current <= REVIEW_VIDEO_MIN_ZOOM || event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      dragging: false,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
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
      setIsPanning(true);
    }
    const deltaX = event.clientX - drag.lastX;
    const deltaY = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    const size = frameSize ?? {width: 0, height: 0};
    const nextPan = clampReviewVideoPan(
      {x: panRef.current.x + deltaX, y: panRef.current.y + deltaY},
      size,
      zoomRef.current,
    );
    panRef.current = nextPan;
    setPan(nextPan);
    event.preventDefault();
  };

  const finishPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.dragging && event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    setIsPanning(false);
  };

  const handleWheel = React.useCallback((event: WheelEvent) => {
    if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage || !frameSize) return;
    const rect = stage.getBoundingClientRect();
    const next = zoomReviewVideoAt(zoomRef.current,
      wheelReviewVideoZoom(zoomRef.current, event.deltaY, event.deltaMode, frameSize.height, event.ctrlKey || event.metaKey),
      panRef.current, frameSize,
      {x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2});
    setZoomAndPan(next.zoom, next.pan);
  }, [frameSize, setZoomAndPan]);

  React.useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const options = {capture: true, passive: false} as const;
    stage.addEventListener('wheel', handleWheel, options);
    return () => stage.removeEventListener('wheel', handleWheel, options);
  }, [handleWheel]);

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    setZoomAndPan(zoomRef.current === REVIEW_VIDEO_MIN_ZOOM ? 2 : REVIEW_VIDEO_MIN_ZOOM);
  };

  const toggleFullscreenPlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => setIsPlaying(false));
    } else {
      video.dispatchEvent(new Event('review-user-pause'));
      video.pause();
    }
  };

  const dispatchFrameStep = (direction: -1 | 1) => {
    const video = videoRef.current;
    if (!video) return;
    video.dispatchEvent(new Event('review-user-pause'));
    video.dispatchEvent(
      new CustomEvent<number>('review-step-frame', {detail: direction}),
    );
  };

  const frameStyle: React.CSSProperties = {
    ...(frameSize
      ? {width: `${frameSize.width}px`, height: `${frameSize.height}px`}
      : {width: '100%', aspectRatio: `${ratio}`}),
    maxWidth: '100%',
  };
  const transform = `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`;
  const zoomPercent = `${Math.round(zoom * 100)}%`;

  return (
    <div
      ref={viewportRef}
      data-review-video-viewport
      tabIndex={-1}
      data-compact={compact ? 'true' : undefined}
      data-native-layout={nativeLayout ? 'true' : undefined}
      data-fullscreen={isFullscreen ? 'true' : undefined}
      className="review-video-viewport relative flex w-full flex-col items-stretch justify-center overflow-hidden rounded-md bg-muted/30"
      style={
        isFullscreen
          ? {minHeight: '100vh', backgroundColor: 'black'}
          : undefined
      }
      aria-label="研判完整原片视口"
    >
      <div
        className="relative shrink-0 self-center overflow-hidden bg-black"
        style={frameStyle}
      >
        <div
          ref={stageRef}
          className={`absolute inset-0 ${zoom > 1 ? `touch-none ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}` : ''}`}
          onPointerDown={(event) => {
            viewportRef.current?.focus({ preventScroll: true });
            handlePointerDown(event);
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          onLostPointerCapture={finishPointer}
          onDoubleClick={handleDoubleClick}
        >
          <div
            className="absolute inset-0 origin-center"
            style={{transform, touchAction: zoom > 1 ? 'none' : 'auto'}}
          >
            {/* eslint-disable-next-line jsx-a11y/media-has-caption -- 研判原片没有可用字幕轨。 */}
            <video
              key={mediaIdentity}
              ref={assignVideo}
              src={nativeLayout ? undefined : playbackSrc}
              data-review-player={nativeLayout ? undefined : 'web'}
              playsInline
              preload={playbackPreview ? 'auto' : 'metadata'}
              onPlay={eventId ? () => featureUsed('source_video','play',eventId) : undefined}
              aria-label="研判完整原片"
              className="block h-full w-full object-contain"
            >
              你的浏览器不支持原始视频播放。
            </video>
            {playbackSrc && playbackPreview ? (
              <InitialPlaybackPreview key={`preview:${mediaIdentity}`} videoRef={videoRef} preview={playbackPreview} suppressed={Boolean(selectedFrame)} />
            ) : null}
          </div>
          {selectedFrame ? <SelectedEvidenceImage key={selectedFrame.src} videoRef={videoRef} frame={selectedFrame}
            zoom={zoom} pan={pan} onLeave={onLeaveSelectedFrame} /> : null}
          {children ? <div className="pointer-events-none absolute inset-0 origin-center" style={{transform}}>
            {children}
          </div> : null}
        </div>
        {mediaState!=='ready'?<div className="pointer-events-none absolute left-3 top-3 rounded-md bg-background/95 p-2 text-foreground">
          <TaskFeedback state={mediaState==='failed'?'error':'working'} label={mediaState==='failed'?'视频读取失败':mediaState==='seeking'?'定位画面':'加载视频画面'} />
        </div>:null}
      </div>
      <div
        className="flex min-h-12 w-full items-center gap-1 border-t border-border bg-background px-3 text-foreground sm:px-4 [&_svg]:size-5"
        role="toolbar"
        aria-label="视频缩放控制"
      >
        {isFullscreen ? (
          <div
            className="mr-2 flex items-center gap-1 border-r border-border pr-2"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label={isPlaying ? '暂停视频' : '播放视频'}
              title={isPlaying ? '暂停视频' : '播放视频'}
              onClick={toggleFullscreenPlayback}
            >
              {isPlaying ? (
                <Pause className="size-5" aria-hidden="true" />
              ) : (
                <Play className="size-5" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label="上一帧"
              title="暂停并查看上一帧"
              onClick={() => dispatchFrameStep(-1)}
            >
              <StepBack className="size-5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label="下一帧"
              title="暂停并查看下一帧"
              onClick={() => dispatchFrameStep(1)}
            >
              <StepForward className="size-5" aria-hidden="true" />
            </Button>
          </div>
        ) : null}
        {!compact || isFullscreen ? <span className="mr-1 text-sm font-medium">画面</span> : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label="缩小画面"
          title="缩小画面"
          disabled={zoom <= REVIEW_VIDEO_MIN_ZOOM}
          onClick={() => changeZoom(-ZOOM_STEP)}
        >
          <ZoomOut className="size-5" aria-hidden="true" />
        </Button>
        <span
          className="min-w-12 px-1 text-center font-mono text-xs tabular-nums"
          aria-live="polite"
          aria-label={`当前缩放比例 ${zoomPercent}`}
        >
          {zoomPercent}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label="放大画面"
          title="放大画面"
          disabled={zoom >= REVIEW_VIDEO_MAX_ZOOM}
          onClick={() => changeZoom(ZOOM_STEP)}
        >
          <ZoomIn className="size-5" aria-hidden="true" />
        </Button>
        <span className="mx-2 h-6 w-px bg-border" aria-hidden="true" />
        <Button
          type="button"
          variant="ghost"
          size="default"
          className="h-9 gap-2 px-2"
          aria-label="复位画面"
          title="复位画面"
          disabled={zoom === REVIEW_VIDEO_MIN_ZOOM && pan.x === 0 && pan.y === 0}
          onClick={resetTransform}
        >
          <RotateCcw className="size-5" aria-hidden="true" />
          <span>复位</span>
        </Button>
        {(!compact || isFullscreen) && actionSlot ? actionSlot : !compact || isFullscreen ? <span className="ml-auto text-xs text-muted-foreground">滚轮缩放 · 拖动查看</span> : null}
      </div>
      {controlSlot ? <div className="w-full">{controlSlot}</div> : null}
    </div>
  );
}

/** Give native video the first chance to present the paused opening frame. */
function InitialPlaybackPreview({videoRef, preview: {src, seconds, hasPendingSourceSeek}, suppressed}: {
  videoRef: React.RefObject<ReviewPlayer | null>;
  preview: NonNullable<ReviewVideoViewportProps['playbackPreview']>;
  suppressed: boolean;
}) {
  const [image, setImage] = React.useState<{src: string; url: string} | null>(null);
  const retired = React.useRef(false);

  React.useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video || retired.current) return;
    const atStart = () => Math.abs(video.currentTime - seconds) <= 0.075;
    if (suppressed || !video.paused || hasPendingSourceSeek?.()) {
      retired.current = true;
      setImage(null);
      return;
    }

    const controller = new AbortController();
    let frame: number | undefined;
    let url: string | undefined;
    const cancel = () => {
      window.clearTimeout(delay);
      controller.abort();
      if (frame !== undefined) video.cancelVideoFrameCallback?.(frame);
      if (url) URL.revokeObjectURL(url);
    };
    const retire = () => {
      retired.current = true;
      cancel();
      setImage(null);
    };
    const seeking = () => { if (!atStart()) retire(); };
    const presented = () => {
      if (!video.seeking && atStart()) retire();
      else frame = video.requestVideoFrameCallback?.(presented);
    };
    const ready = () => {
      if (video.readyState >= 2 && !video.seeking && atStart()) retire();
    };
    const delay = window.setTimeout(async () => {
      try {
        if (retired.current) return;
        const response = await fetch(src, {signal: controller.signal});
        if (!response.ok || retired.current) return;
        const blob = await response.blob();
        if (retired.current || controller.signal.aborted || !video.paused || (video.readyState >= 1 && !atStart())) return;
        url = URL.createObjectURL(blob);
        setImage({src, url});
      } catch {
        // The native video keeps loading independently of the optional image.
      }
    }, video.canSeekBeforeMetadata ? 450 : 100);
    const takeoverEvents = ['play', 'review-step-frame', 'review-browse-source'];
    takeoverEvents.forEach((event) => video.addEventListener(event, retire));
    video.addEventListener('seeking', seeking);
    if (typeof video.requestVideoFrameCallback === 'function') {
      frame = video.requestVideoFrameCallback(presented);
    } else {
      video.addEventListener('loadeddata', ready);
      video.addEventListener('seeked', ready);
      ready();
    }
    return () => {
      cancel();
      takeoverEvents.forEach((event) => video.removeEventListener(event, retire));
      video.removeEventListener('seeking', seeking);
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('seeked', ready);
    };
  }, [videoRef, src, seconds, suppressed, hasPendingSourceSeek]);

  if (suppressed || image?.src !== src) return null;
  return (
    // oxlint-disable-next-line next/no-img-element -- Local playback fallback uses an in-memory JPEG.
    <img src={image.url} alt="原片预览" data-playback-preview-fallback draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
  );
}

/** Display the exact evidence JPEG until playback or a new seek takes ownership. */
function SelectedEvidenceImage({videoRef, frame, zoom, pan, onLeave}: {
  videoRef: React.RefObject<ReviewPlayer | null>;
  frame: SelectedFrame;
  zoom: number;
  pan: VideoPan;
  onLeave?: (frame: SelectedFrame) => void;
}) {
  React.useEffect(() => {
    const video = videoRef.current;
    if (!video || !onLeave) return;
    const leave = () => onLeave(frame);
    const seek = () => {
      if (Math.abs(video.currentTime - frame.offsetSeconds) > 0.005) leave();
    };
    video.addEventListener('play', leave);
    video.addEventListener('seeking', seek);
    video.addEventListener('review-step-frame', leave);
    video.addEventListener('review-browse-source', leave);
    return () => {
      video.removeEventListener('play', leave);
      video.removeEventListener('seeking', seek);
      video.removeEventListener('review-step-frame', leave);
      video.removeEventListener('review-browse-source', leave);
    };
  }, [videoRef, frame, onLeave]);
  return <>
    {/* oxlint-disable-next-line next/no-img-element -- The same full-resolution JPEG as the selected evidence card and export. */}
    <img src={frame.src} alt={`${frame.label}证据原图`} data-selected-evidence-frame draggable={false}
      className="pointer-events-none absolute max-w-none object-contain"
      style={reviewImageLayout(zoom, pan)}
      onError={() => onLeave?.(frame)} />
    <span className="pointer-events-none absolute left-2 top-2 rounded bg-background/90 px-1.5 py-0.5 text-[10px]">{frame.label} · 原图</span>
  </>;
}
