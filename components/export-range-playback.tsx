'use client';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  RotateCcw,
  StepBack,
  StepForward,
  GripVertical,
  LoaderCircle,
} from 'lucide-react';
import * as React from 'react';
import { Slider as RangeSlider } from '@base-ui/react/slider';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { adjacentFrameTime } from '../lib/review/frame-step';
import { getCachedVideoFrameOffsets, loadVideoFrameOffsets } from '../lib/review/frame-timeline-client';
import { parseTrimTime, formatTrimTime } from '../lib/export/trim-time';
import {
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTitle,
  reviewShortcut,
  reviewShortcutContext,
} from '../lib/review/shortcuts';
import type { ReviewPlayer } from '../lib/review/player';
import { KeyHint } from './key-hint';
import {
  ShortcutSettingsPopover,
  useShortcutPreferences,
} from './shortcut-settings-popover';
/* eslint-disable next/no-img-element -- Local evidence frames must bypass remote image optimization. */

type Segment = { id: string; fingerprint?: string; offset: number; durationSeconds: number; name?: string };
/** Display export boundaries against the full source timeline; only explicit preview limits playback. */
export function ExportRangePlayback({
  videoRef,
  muteAudio,
  videoId,
  segments,
  start,
  end,
  onSeek,
  requestedStart,
  requestedEnd,
  estimate,
  onTrim,
  onReset,
  canReset,
  snapStart,
  marks,
  compact = false,
  disabled = false,
  trimDisabled = false,
  trimStatus,
  shortcutsEnabled = false,
  captureAction,
  onCapture,
  onRegion,
  captureReady = false,
}: {
  muteAudio: boolean;
  videoRef: React.RefObject<ReviewPlayer | null>;
  videoId: string;
  segments: Segment[];
  start: number;
  end: number;
  onSeek: (id: string, seconds: number, play?: boolean) => void;
  snapStart: (n: number, forward?: boolean) => number;
  requestedStart: number;
  requestedEnd: number;
  estimate: number;
  marks: { offset: number; url?: string }[];
  onTrim: (field: 'startSeconds' | 'endSeconds', seconds: number) => void;
  onReset: () => void;
  canReset: boolean;
  compact?: boolean;
  disabled?: boolean;
  trimDisabled?: boolean;
  trimStatus?: { state: 'working' | 'error'; text: string };
  shortcutsEnabled?: boolean;
  captureAction?: React.ReactNode;
  onCapture?: () => void;
  onRegion?: () => void;
  captureReady?: boolean;
}) {
  const { preferences: shortcutPreferences } = useShortcutPreferences();
  const [resetMessage, setResetMessage] = React.useState('');
  const [muted, setMuted] = React.useState(false);
  const [position, setPosition] = React.useState(0);
  const [mode, setMode] = React.useState<'full' | 'range'>('full');
  const bounded = React.useRef(false);
  const pending = React.useRef<{ id: string; seconds: number } | null>(null);
  const lastBrowseSeek = React.useRef<{ id: string; local: number } | null>(null);
  const signature = segments
    .map((s) => `${s.id}:${s.offset}:${s.durationSeconds}`)
    .join('|');
  const resolveBrowseTarget = React.useCallback(
    (seconds: number) => {
      const segment =
        segments.findLast((s) => s.offset <= seconds) ?? segments[0];
      const local = Math.max(
        0,
        Math.min(segment.durationSeconds - 0.001, seconds - segment.offset),
      );
      return { segment, local, global: segment.offset + local };
    },
    [segments],
  );
  const move = React.useCallback(
    (seconds: number, play = false) => {
      if (disabled) return;
      const { segment, local, global } = resolveBrowseTarget(seconds);
      bounded.current = play;
      setMode(play ? 'range' : 'full');
      pending.current = { id: segment.id, seconds: local };
      setPosition(global);
      onSeek(segment.id, local, play);
    },
    [resolveBrowseTarget, onSeek, disabled],
  );
    const handleBrowseChange = (next: number) => {
    if (disabled) return;
    videoRef.current?.dispatchEvent(new Event('review-user-pause'));
    const { segment, local } = resolveBrowseTarget(next);
    lastBrowseSeek.current = { id: segment.id, local };
    move(next);
  };
  const handleBrowseCommit = (next: number) => {
    if (disabled) return;
    const { segment, local } = resolveBrowseTarget(next);
    const last = lastBrowseSeek.current;
    lastBrowseSeek.current = null;
    const sameTarget = Boolean(
      last &&
      last.id === segment.id &&
      Math.abs(last.local - local) < 1e-4,
    );
    const video = videoRef.current;
    const playerAligned =
      segment.id !== videoId ||
      (video !== null && Math.abs(video.currentTime - local) < 0.05);
    if (sameTarget && playerAligned) return;
    move(next);
  };
  const [playing, setPlaying] = React.useState(false);
  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const list = signature.split('|').map((item) => {
      const [id, offset, duration] = item.split(':');
      return { id, offset: Number(offset), durationSeconds: Number(duration) };
    });
    const segment = list.find((s) => s.id === videoId);
    if (!segment) return;
    let raf = 0;
    let lastProgress = -Infinity;
    const readPosition = () => {
      const target = pending.current;
      if (video.readyState < 1 || (target && (
        target.id !== videoId || Math.abs(video.currentTime - target.seconds) > 0.5
      ))) return null;
      pending.current = null;
      return segment.offset + video.currentTime;
    };
    const publishProgress = () => {
      const pos = readPosition();
      if (pos !== null) {
        lastProgress = performance.now();
        setPosition(pos);
      }
    };
    const checkRangeEnd = () => {
      if (!bounded.current || video.paused) return;
      const pos = readPosition();
      if (pos === null || pos < end) return;
      video.pause();
      video.currentTime = Math.max(0, end - segment.offset);
      publishProgress();
    };
    const timeupdate = () => {
      checkRangeEnd();
      if (video.paused || performance.now() - lastProgress >= 100) publishProgress();
    };
    const tick = () => {
      checkRangeEnd();
      if (bounded.current && !video.paused) raf = requestAnimationFrame(tick);
    };
    const paused = () => {
      cancelAnimationFrame(raf);
      setPlaying(false);
      publishProgress();
    };
    const play = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      if (bounded.current) raf = requestAnimationFrame(tick);
    };
    const volume = () => setMuted(video.muted);
    const seeking = () => {
      const pos = segment.offset + video.currentTime;
      if (
        !pending.current &&
        bounded.current &&
        (pos < start - 0.05 || pos > end + 0.05)
      ) {
        bounded.current = false;
        setMode('full');
      }
      publishProgress();
    };
    const ended = () => {
      paused();
      const next = list[list.findIndex((s) => s.id === videoId) + 1];
      if (next && (!bounded.current || next.offset < end)) {
        pending.current = { id: next.id, seconds: 0 };
        onSeek(next.id, 0, true);
      } else {
        bounded.current = false;
      }
    };
    const fullscreen = () => {
      video.controls = document.fullscreenElement === video.closest('video');
    };
    const browseSource = () => {
      bounded.current = false;
      pending.current = null;
      lastBrowseSeek.current = null;
      setMode('full');
      video.pause();
    };
    video.addEventListener('review-browse-source', browseSource);
    document.addEventListener('fullscreenchange', fullscreen);
    const handlers = {
      timeupdate, play, pause: paused, volumechange: volume, emptied: paused,
      error: paused, seeking, seeked: publishProgress, loadedmetadata: publishProgress, ended,
    };
    for (const [event, handler] of Object.entries(handlers)) video.addEventListener(event, handler);
    volume();
    if (video.paused) paused();
    else {
      publishProgress();
      play();
    }
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('fullscreenchange', fullscreen);
      for (const [event, handler] of Object.entries(handlers)) video.removeEventListener(event, handler);
      video.removeEventListener('review-browse-source', browseSource);
    };
  }, [videoRef, videoId, signature, start, end, onSeek]);
  const duration = segments.reduce((n, s) => n + s.durationSeconds, 0);
  const clock = (n: number) => formatTrimTime(n);
  const change = (
    field: 'startSeconds' | 'endSeconds',
    seconds: number,
    forward = false,
  ) => {
    if (disabled || trimDisabled) return;
    videoRef.current?.dispatchEvent(new Event('review-user-pause'));
    bounded.current = false;
    pending.current = null;
    setMode('full');
    const n =
      field === 'startSeconds'
        ? Math.max(0, Math.min(requestedEnd - 1 / 30, seconds))
        : Math.min(duration, Math.max(requestedStart + 1 / 30, seconds));
    const actual = field === 'startSeconds' ? snapStart(n, forward) : n;
    if (actual < 0 || (actual >= requestedEnd && field === 'startSeconds'))
      return;
    lastBrowseSeek.current = null;
    onTrim(field, actual);
    move(field === 'endSeconds' ? Math.max(0, actual - 1 / 30) : actual);
  };
  const [dragRange, setDragRange] = React.useState<number[] | null>(null);
  const dragThumb = React.useRef(0);
  const dragSeek = React.useRef(0);
  React.useEffect(() => () => cancelAnimationFrame(dragSeek.current), []);
  const [frameState, setFrameState] = React.useState({
    videoId,
    busy: false,
    error: '',
  });
  const frameBusy = frameState.videoId === videoId && frameState.busy;
  const frameError = frameState.videoId === videoId ? frameState.error : '';
  const frameRequest = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    frameRequest.current?.abort();
    return () => frameRequest.current?.abort();
  }, [videoId]);
  const stepFrame = React.useCallback(
    async (direction: -1 | 1) => {
      const video = videoRef.current;
      const segment = segments.find((s) => s.id === videoId);
      if (!video || !segment || frameBusy || disabled) return;
      lastBrowseSeek.current = null;
      pending.current = null;
      const pausedFrame = video.seeking ? undefined : video.pauseForFrame?.();
      if (!pausedFrame) video.pause();
      video.dispatchEvent(new Event('review-user-pause'));
      const controller = new AbortController();
      frameRequest.current?.abort();
      frameRequest.current = controller;
      const cached = getCachedVideoFrameOffsets(segment);
      if (!cached) setFrameState({ videoId, busy: true, error: '' });
      try {
        const offsets = cached ?? await loadVideoFrameOffsets(segment, controller.signal);
        const seconds = pausedFrame ? await pausedFrame : video.currentTime;
        if (seconds === null || controller.signal.aborted || videoRef.current !== video) return;
        let target = adjacentFrameTime(
          offsets,
          seconds,
          direction,
          segment.durationSeconds,
        );
        let targetSegment = segment;
        if (target === null) {
          const neighbor = segments[segments.findIndex(source=>source.id===videoId) + direction];
          if (neighbor) {
            const neighborOffsets = await loadVideoFrameOffsets(neighbor, controller.signal);
            const index = direction === -1 ? neighborOffsets.length - 1 : 0;
            const start = neighborOffsets[index], end = Math.min(neighbor.durationSeconds, neighborOffsets[index+1] ?? neighbor.durationSeconds);
            target = start + Math.min(0.001, (end-start)/4);
            targetSegment = neighbor;
          }
        }
        if (!controller.signal.aborted && videoRef.current===video && target !== null) move(targetSegment.offset + target);
      } catch (error) {
        if (!controller.signal.aborted)
          setFrameState({
            videoId,
            busy: false,
            error: error instanceof Error ? error.message : '逐帧读取失败',
          });
      } finally {
        if (!controller.signal.aborted && !cached)
          setFrameState((current) => ({ ...current, busy: false }));
      }
    },
    [videoId, videoRef, segments, frameBusy, move, disabled],
  );
  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handle = (event: Event) => {
      const direction = (event as CustomEvent<number>).detail;
      if (direction === -1 || direction === 1) void stepFrame(direction);
    };
    video.addEventListener('review-step-frame', handle);
    return () => video.removeEventListener('review-step-frame', handle);
  }, [videoRef, videoId, stepFrame]);
  const togglePlay = () => {
    if (disabled) return;
    const v = videoRef.current;
    if (!v) return;
    if (!v.paused) {
      v.dispatchEvent(new Event('review-user-pause'));
      v.pause();
      return;
    }
    const now = currentPosition();
    if (mode === 'range' && (now >= end - 1 / 30 || now < start))
      move(start, true);
    else {
      bounded.current = mode === 'range';
      void v.play().catch(() => setPlaying(false));
    }
  };
  const currentPosition = () => {
    const segment = segments.find(source => source.id === videoId);
    return segment && videoRef.current ? segment.offset + videoRef.current.currentTime : position;
  };
  React.useEffect(() => {
    if (!shortcutsEnabled || disabled) return;
    const handle = (event: KeyboardEvent) => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) return;
      const overlay = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],dialog[open],[data-shortcut-settings-popover="true"]')]
        .some(element => element.getClientRects().length > 0);
      const action = reviewShortcut(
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
          ...reviewShortcutContext(event.target),
          overlay,
        },
        shortcutPreferences,
      );
      if (!action || (action === 'capture' && (!captureReady || !onCapture)) || (action === 'region' && (!captureReady || !onRegion))) return;
      event.preventDefault();
      if (action === 'play') togglePlay();
      else if (action === 'previous-frame') void stepFrame(-1);
      else if (action === 'next-frame') void stepFrame(1);
      else if (action === 'capture') onCapture?.();
      else if (action === 'region') onRegion?.();
      else if (!trimDisabled) change(action === 'start' ? 'startSeconds' : 'endSeconds', currentPosition() + (action === 'end' ? 1 / 30 : 0));
    };
    document.addEventListener('keydown', handle);
    return () => document.removeEventListener('keydown', handle);
  });
  return (
    <fieldset
      disabled={disabled}
      data-compact={compact}
      className={`review-playback min-w-0 ${compact ? 'space-y-1' : 'space-y-3'} [&_svg]:size-5`}
      aria-label="原片与导出范围播放控制"
    >
      <fieldset
        className="flex min-w-0 flex-wrap items-center gap-2"
        aria-label="播放与逐帧"
      >
        <Button
          size="icon-lg"
          variant="outline"
          aria-label={playing ? '暂停视频' : '播放视频'}
          title={`${playing ? '暂停视频' : '播放视频'} (Space)`}
          aria-keyshortcuts="Space"
          onClick={togglePlay}
        >
          {playing ? <Pause className="size-5" /> : <Play className="size-5" />}
        </Button>
        <Button
          variant="ghost"
          size="lg"
          aria-label="上一帧"
          title="暂停并查看上一帧 (←)"
          aria-keyshortcuts="ArrowLeft"
          disabled={frameBusy || position <= 0}
          onClick={() => void stepFrame(-1)}
        >
          <StepBack className="size-5" />
          {compact ? null : '上一帧'}
        </Button>
        <Button
          variant="ghost"
          size="lg"
          aria-label="下一帧"
          title="暂停并查看下一帧 (→)"
          aria-keyshortcuts="ArrowRight"
          disabled={frameBusy || position >= duration - 0.04}
          onClick={() => void stepFrame(1)}
        >
          {frameBusy ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <StepForward className="size-5" />
          )}
          {compact ? null : '下一帧'}
        </Button>
        <span className="ml-2 font-mono text-sm tabular-nums">
          {clock(position)}{' '}
          <span className="text-muted-foreground">/ {clock(duration)}</span>
        </span>
        {captureAction}
        <div className="ml-auto flex items-center gap-2">
          <ShortcutSettingsPopover scope="review" />
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={muted ? '开启原片声音' : '静音原片'}
            title={muted ? '开启原片声音' : '静音原片'}
            onClick={() => {
              const v = videoRef.current;
              if (v) {
                v.muted = !v.muted;
                setMuted(v.muted);
              }
            }}
          >
            {muted ? (
              <VolumeX className="size-5" />
            ) : (
              <Volume2 className="size-5" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="全屏"
            title="全屏"
            onClick={() => {
              const host = videoRef.current?.closest(
                '[data-review-video-viewport]',
              );
              if (host) void host.requestFullscreen().catch(() => {});
            }}
          >
            <Maximize className="size-5" />
          </Button>
        </div>
      </fieldset>
      {frameError ? (
        <p role="alert" className="text-sm text-destructive">
          {frameError}
        </p>
      ) : null}
      <RangeSlider.Root
        value={Math.min(position, duration - 0.001)}
        min={0}
        max={duration - 0.001}
        step={1 / 120}
        onValueChange={(v) => handleBrowseChange(Number(v))}
        onValueCommitted={(v) => handleBrowseCommit(Number(v))}
        aria-label="浏览原片"
      >
        <RangeSlider.Control className="relative flex h-8 w-full cursor-pointer items-center touch-none">
          <RangeSlider.Track className="relative h-1.5 w-full rounded-full bg-border">
            <RangeSlider.Indicator className="absolute h-full rounded-full bg-primary" />
            <RangeSlider.Thumb
              aria-label="原片播放进度"
              className="size-4 rounded-full border-2 border-card bg-primary outline-none ring-ring focus-visible:ring-4 after:absolute after:-inset-2"
            />
          </RangeSlider.Track>
        </RangeSlider.Control>
      </RangeSlider.Root>
      {segments.length > 1 ? (
        <div
          aria-label="原片分段"
          className="flex h-7 overflow-hidden rounded-md border border-border"
        >
          {segments.map((segment, index) => (
            <button
              key={segment.id}
              type="button"
              style={{
                width: `${(segment.durationSeconds / duration) * 100}%`,
              }}
              aria-label={`播放第 ${index + 1} 段原片`}
              aria-current={videoId === segment.id ? 'true' : undefined}
              title={`${segment.name ?? `原片 ${index + 1}`} · ${clock(segment.offset)}～${clock(segment.offset + segment.durationSeconds)}`}
              className={`min-w-0 truncate border-r border-border px-2 text-xs last:border-r-0 hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary ${videoId === segment.id ? 'bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}
              onClick={() => {
                lastBrowseSeek.current = null;
                move(segment.offset);
              }}
            >
              原片 {index + 1} · {clock(segment.offset)}
            </button>
          ))}
        </div>
      ) : null}
      <section
        className="space-y-3 border-t border-border pt-3"
        aria-label="导出片段"
      >
        <div
          className={`${compact ? 'flex flex-wrap items-center justify-between gap-2' : 'flex flex-wrap items-center justify-between gap-2'}`}
        >
          <h3 className={compact ? 'sr-only' : 'text-sm font-semibold'}>导出片段</h3>
          {trimStatus ? (
            <span
              role={trimStatus.state === 'error' ? 'alert' : 'status'}
              className={`text-xs ${trimStatus.state === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}
            >
              {trimStatus.text}
            </span>
          ) : null}
          {!compact ? (
            <span className="text-sm text-muted-foreground">
              {(end - start).toFixed(1)} 秒{estimate > 0 && !trimDisabled ? ` · 预计 ${(estimate / 1e6).toFixed(1)} MB` : ''} · {muteAudio ? '静音' : '保留声音'}
            </span>
          ) : null}
        </div>
        <fieldset disabled={disabled || trimDisabled} className="space-y-3">
        <div className="review-trim-fields flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="review-trim-boundary flex items-center gap-2">
            <label htmlFor="trim-start" className="text-sm">
              开始
            </label>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="起点减 1 秒"
              title="起点减 1 秒（按关键帧对齐）"
              onClick={() => change('startSeconds', requestedStart - 1)}
            >
              −
            </Button>
            <TimeField
              id="trim-start"
              label="开始时间"
              value={dragRange?.[0] ?? requestedStart}
              onCommit={(n) => change('startSeconds', n)}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="起点加 1 秒"
              title="起点加 1 秒（按关键帧对齐）"
              onClick={() => change('startSeconds', requestedStart + 1, true)}
            >
              +
            </Button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => change('startSeconds', currentPosition())}
              title={formatShortcutTitle(
                '将当前画面设为起点',
                'start',
                shortcutPreferences,
                '，按关键帧对齐',
              )}
              aria-keyshortcuts={formatAriaKeyShortcuts(
                'start',
                shortcutPreferences,
              )}
            >
              设为起点{' '}
              <KeyHint>
                {formatShortcutHint('start', shortcutPreferences)}
              </KeyHint>
            </Button>
          </div>
          <div className="review-trim-boundary flex items-center gap-2">
            <label htmlFor="trim-end" className="text-sm">
              结束
            </label>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="终点减 1 秒"
              onClick={() => change('endSeconds', requestedEnd - 1)}
            >
              −
            </Button>
            <TimeField
              id="trim-end"
              label="结束时间"
              value={dragRange?.[1] ?? requestedEnd}
              onCommit={(n) => change('endSeconds', n)}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="终点加 1 秒"
              onClick={() => change('endSeconds', requestedEnd + 1)}
            >
              +
            </Button>
            <Button
              variant="outline"
              size="lg"
              onClick={() => change('endSeconds', currentPosition() + 1 / 30)}
              title={formatShortcutTitle(
                '将当前画面设为终点',
                'end',
                shortcutPreferences,
              )}
              aria-keyshortcuts={formatAriaKeyShortcuts(
                'end',
                shortcutPreferences,
              )}
            >
              设为终点{' '}
              <KeyHint>
                {formatShortcutHint('end', shortcutPreferences)}
              </KeyHint>
            </Button>
          </div>
        </div>
        {resetMessage && !canReset ? (
          <output className="text-xs text-muted-foreground">
            {resetMessage}
          </output>
        ) : null}
        <div className="review-trim-timeline-row flex flex-wrap items-center gap-2">
          <div
            className="review-trim-timeline min-w-0 flex-1 px-3"
            aria-label="导出范围时间轴"
          >
            <RangeSlider.Root
              value={dragRange ?? [start, end]}
              min={0}
              max={duration}
              step={1 / 30}
              largeStep={1}
              minStepsBetweenValues={1}
              thumbCollisionBehavior="none"
              thumbAlignment="center"
              onValueChange={(values, details) => {
                dragThumb.current = details.activeThumbIndex;
                setDragRange(values);
                cancelAnimationFrame(dragSeek.current);
                dragSeek.current = requestAnimationFrame(() =>
                  move(values[details.activeThumbIndex]),
                );
              }}
              onValueCommitted={(values, details) => {
                cancelAnimationFrame(dragSeek.current);
                const i = dragThumb.current;
                setDragRange(null);
                change(
                  i === 0 ? 'startSeconds' : 'endSeconds',
                  values[i],
                  details.reason === 'keyboard' &&
                    values[i] > (i === 0 ? start : end),
                );
              }}
            >
              <RangeSlider.Control className="relative flex h-12 w-full items-center touch-none cursor-ew-resize">
                <RangeSlider.Track className="relative h-2 w-full rounded-full bg-border">
                  <RangeSlider.Indicator className="absolute h-full bg-primary/35" />
                  {segments.slice(1).map((segment) => (
                    <span
                      key={segment.id}
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-1 h-4 w-px bg-muted-foreground/50"
                      style={{ left: `${(segment.offset / duration) * 100}%` }}
                    />
                  ))}
                  {marks.map((mark, index) => (
                    <span
                      key={index}
                      aria-hidden="true"
                      title={['事发前', '关键画面', '事发后'][index]}
                      className="pointer-events-none absolute top-3 size-1.5 -translate-x-1/2 rounded-full bg-primary"
                      style={{ left: `${(mark.offset / duration) * 100}%` }}
                    />
                  ))}
                  {[0, 1].map((index) => (
                    <RangeSlider.Thumb
                      key={index}
                      index={index}
                      getAriaLabel={() =>
                        index === 0 ? '导出开始手柄' : '导出结束手柄'
                      }
                      getAriaValueText={(_, v) => clock(v)}
                      className={`flex items-center justify-center rounded-md border border-primary bg-card text-primary shadow-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40 cursor-ew-resize ${compact ? 'h-7 w-6' : 'h-10 w-9'}`}
                    >
                      <GripVertical className="size-5" />
                    </RangeSlider.Thumb>
                  ))}
                </RangeSlider.Track>
              </RangeSlider.Control>
            </RangeSlider.Root>
            <div
              className="flex justify-between font-mono text-xs tabular-nums text-muted-foreground"
              aria-hidden="true"
            >
              {Array.from({ length: 7 }, (_, i) => (
                <span key={i}>{formatTrimTime((duration * i) / 6, 0)}</span>
              ))}
            </div>
          </div>
          <div className="review-trim-actions flex items-center gap-1">
            <Button
              variant="outline"
              size="lg"
              aria-pressed={mode === 'range'}
              onClick={() => {
                if (mode === 'range') {
                  bounded.current = false;
                  pending.current = null;
                  setMode('full');
                  videoRef.current?.pause();
                } else move(start, true);
              }}
            >
              <Play className="size-5" />
              {mode === 'range' ? '退出预览' : '预览片段'}
            </Button>
            <Button
              variant="ghost"
              size="lg"
              disabled={!canReset}
              title="恢复推荐范围"
              aria-label="恢复推荐范围"
              onClick={() => {
                bounded.current = false;
                pending.current = null;
                setMode('full');
                videoRef.current?.pause();
                onReset();
                setResetMessage('已恢复推荐范围');
              }}
            >
              <RotateCcw className="size-5" />
              {compact ? null : '恢复推荐'}
            </Button>
          </div>
        </div>
        </fieldset>
      </section>
    </fieldset>
  );
}

function TimeField({
  id,
  label,
  value,
  onCommit,
}: {
  id: string;
  label: string;
  value: number;
  onCommit: (n: number) => void;
}) {
  const [editing, setEditing] = React.useState<string | null>(null);
  const display = formatTrimTime(value, 2);
  const commit = () => {
    if (editing !== null) {
      const n = parseTrimTime(editing);
      if (n !== null) onCommit(n);
    }
    setEditing(null);
  };
  return (
    <Input
      id={id}
      aria-label={label}
      className="h-9 w-24 border-border bg-card px-2 font-mono text-sm tabular-nums"
      value={editing ?? display}
      onFocus={() => setEditing(display)}
      onChange={(e) => setEditing(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setEditing(null);
        }
      }}
    />
  );
}
