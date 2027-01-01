'use client';

import {
  Pause,
  Play,
  StepBack,
  StepForward,
} from 'lucide-react';
import * as React from 'react';
import { usePanZoomNavigation } from '../hooks/use-pan-zoom-navigation';
import { formatShortcutHint } from '../lib/review/shortcuts';
import { featureUsed } from '../lib/telemetry/client';
import type { ReviewPlayer } from '../lib/review/player';
import { MyGoReviewPlayer } from '../lib/review/mygo-native-player';
import {
  reviewImageLayout,
  shouldResetViewportTransform,
  type VideoPan,
  type VideoViewportSize,
} from '../lib/review/video-viewport';
import { PanZoomToolbar } from './pan-zoom-toolbar';
import { useShortcutPreferences } from './shortcut-settings-popover';
import { Button } from './ui/button';
import { TaskFeedback } from './task-feedback';

const FALLBACK_VIDEO_RATIO = 16 / 9;
const MAX_VIDEO_HEIGHT_RATIO = 0.48;
const FULLSCREEN_CONTROL_BAR_HEIGHT = 52;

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
  const stageRef = React.useRef<HTMLElement | null>(null);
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
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [mediaState, setMediaState] = React.useState<'loading'|'ready'|'seeking'|'failed'>(playbackSrc?'loading':'failed');
  const [previousCase, setPreviousCase] = React.useState(caseIdentity);
  const [previousMedia, setPreviousMedia] = React.useState(mediaIdentity);

  const { preferences: shortcutPreferences } = useShortcutPreferences();
  const stageSize = React.useMemo(
    () => frameSize ?? { width: 0, height: 0 },
    [frameSize],
  );
  const onStagePointerDown = React.useCallback(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);
  const nav = usePanZoomNavigation({
    stageRef,
    size: stageSize,
    wheelCapture: true,
    shortcutPreferences,
    onStagePointerDown,
  });
  const { zoom, pan, isPanning, reset: resetNav, cancelDrag } = nav;

  if (previousCase !== caseIdentity) {
    setPreviousCase(caseIdentity);
    setPreviousMedia(mediaIdentity);
    setRatio(FALLBACK_VIDEO_RATIO);
    setMediaState(playbackSrc ? 'loading' : 'failed');
    setIsPlaying(false);
  } else if (previousMedia !== mediaIdentity) {
    // Keep zoom, pan, and aspect ratio when advancing across relay segments of the same case.
    setPreviousMedia(mediaIdentity);
    setMediaState(playbackSrc ? 'loading' : 'failed');
    setIsPlaying(false);
  }

  const previousCaseRef = React.useRef(caseIdentity);
  React.useLayoutEffect(() => {
    const previous = previousCaseRef.current;
    previousCaseRef.current = caseIdentity;
    if (shouldResetViewportTransform(previous, caseIdentity)) {
      resetNav({ announce: false });
    }
  }, [caseIdentity, resetNav]);

  React.useLayoutEffect(() => {
    if (document.fullscreenElement && document.fullscreenElement === viewportRef.current) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [caseIdentity]);

  React.useLayoutEffect(() => {
    cancelDrag();
  }, [mediaIdentity, cancelDrag]);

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
  const zoomInHint = formatShortcutHint('zoom-in', shortcutPreferences);
  const zoomOutHint = formatShortcutHint('zoom-out', shortcutPreferences);
  const zoomResetHint = formatShortcutHint('zoom-reset', shortcutPreferences);
  const stageAriaLabel =
    zoomInHint && zoomOutHint && zoomResetHint
      ? `可缩放视频画布，按 ${zoomInHint}/${zoomOutHint} 缩放，放大后按方向键平移，按 ${zoomResetHint} 复位`
      : '可缩放视频画布，可使用滚轮或工具栏缩放，放大后按方向键平移';
  const defaultHintText =
    zoomInHint && zoomOutHint && zoomResetHint
      ? `滚轮/${zoomInHint}${zoomOutHint} 缩放 · 拖动或方向键平移 · ${zoomResetHint} 复位`
      : '滚轮缩放 · 拖动或方向键平移';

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
        <section
          ref={stageRef}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard-operable pan/zoom stage (WCAG 2.2 SC 2.1.1).
          tabIndex={0}
          aria-roledescription="可缩放视频画布"
          aria-label={stageAriaLabel}
          className={`absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${zoom > 1 ? `touch-none ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}` : ''}`}
          {...nav.stageHandlers}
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
        </section>
        {mediaState!=='ready'?<div className="pointer-events-none absolute left-3 top-3 rounded-md bg-background/95 p-2 text-foreground">
          <TaskFeedback state={mediaState==='failed'?'error':'working'} label={mediaState==='failed'?'视频读取失败':mediaState==='seeking'?'定位画面':'加载视频画面'} />
        </div>:null}
      </div>
      <PanZoomToolbar
        ariaLabel="视频缩放控制"
        subjectLabel="画面"
        variant="bar"
        prefixLabel={!compact || isFullscreen ? '画面' : undefined}
        zoom={zoom}
        canZoomIn={nav.canZoomIn}
        canZoomOut={nav.canZoomOut}
        canReset={nav.canReset}
        canPan={nav.canPan}
        announcement={nav.announcement}
        onZoomIn={nav.zoomIn}
        onZoomOut={nav.zoomOut}
        onReset={() => resetNav({ announce: true })}
        onPan={(direction) => nav.panDirection(direction)}
        leadingSlot={
          isFullscreen ? (
            <div className="mr-2 flex items-center gap-1 border-r border-border pr-2">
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
          ) : null
        }
        trailingSlot={
          (!compact || isFullscreen) && actionSlot ? (
            actionSlot
          ) : !compact || isFullscreen ? (
            <span className="ml-auto text-xs text-muted-foreground">
              {defaultHintText}
            </span>
          ) : null
        }
      />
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
