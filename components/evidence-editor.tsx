'use client';

import * as React from 'react';
import { featureUsed } from '../lib/telemetry/client';
import {
  Camera,
  ChevronDown,
  MoreHorizontal,
  ImageOff,
  RefreshCw,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { NativeSelect } from './ui/native-select';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './ui/dropdown-menu';
import { Popover, PopoverTrigger, PopoverContent } from './ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './ui/tooltip';
import { Skeleton } from './ui/skeleton';
import { TaskFeedback } from './task-feedback';
import { videoTimeAt } from '@/lib/media/video-timeline';
import { displayedFrameTime } from '@/lib/review/frame-step';
import { loadVideoFrameOffsets } from '@/lib/review/frame-timeline-client';
import { KeyHint } from './key-hint';
import { useShortcutPreferences } from './shortcut-settings-popover';
import {
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTitle,
} from '@/lib/review/shortcuts';
import { ZoomableImage } from './zoomable-image';
import { useSlidingIndicator } from '@/hooks/use-sliding-indicator';
import {
  evidenceRoles,
  evidenceSpacing,
  replaceEvidenceFrame,
  selectReadableEvidenceFrame,
  type EvidenceRole,
  type EvidenceSelection,
  type EvidenceVideo,
} from '@/lib/review/evidence';

export type ReviewVideo = EvidenceVideo & {
  name: string;
  streamUrl: string;
  relativePath?: string;
};
const labels = { before: '事发前', during: '关键画面', after: '事发后' };

export function FrameCaptureAction({
  ready,
  role,
  onRoleChange,
  onCapture,
}: {
  ready: boolean;
  role: EvidenceRole;
  onRoleChange: (role: EvidenceRole) => void;
  onCapture: (role: EvidenceRole) => void;
}) {
  const { preferences } = useShortcutPreferences();
  const captureHint = formatShortcutHint('capture', preferences);
  const captureAria = formatAriaKeyShortcuts('capture', preferences);
  return (
    <fieldset
      className="ml-auto flex shrink-0 items-center gap-1"
      aria-label="截取视频当前帧"
    >
      <Button
        size="sm"
        variant="outline"
        disabled={!ready}
        onClick={() => onCapture(role)}
        title={formatShortcutTitle(
          `截取完整原帧，替换${labels[role]}`,
          'capture',
          preferences,
        )}
        aria-keyshortcuts={captureAria}
      >
        <Camera />
        截图 <KeyHint>{captureHint}</KeyHint>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="sm" variant="outline" aria-label="选择截图用途" />
          }
        >
          {labels[role]}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {evidenceRoles.map((item) => (
            <DropdownMenuItem key={item} onClick={() => onRoleChange(item)}>
              {labels[item]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </fieldset>
  );
}

export function EvidenceEditor({
  eventId,
  videos,
  frames,
  onChange,
  onSeek,
  capture,
  captureReady = true,
  targetPlate,
  onReady,
  compact = false,
  wideRail = false,
  deferImages = false,
  activeRole = 'during',
  onActiveRoleChange,
  animateSelection = false,
}: {
  eventId?: string;
  videos: ReviewVideo[];
  frames: EvidenceSelection[];
  onChange: (frames: EvidenceSelection[], action:'replace'|'adjust'|'clear_frame', role:EvidenceRole) => void;
  onSeek: (videoId: string, offset: number) => void;
  capture: () => Promise<{ videoId: string; offset: number } | null>;
  captureReady?: boolean;
  targetPlate?: string;
  onReady?: (ready: boolean) => void;
  compact?: boolean;
  wideRail?: boolean;
  deferImages?: boolean;
  activeRole?: EvidenceRole;
  onActiveRoleChange?: (role: EvidenceRole) => void;
  animateSelection?: boolean;
}) {
  const animatedSelection = Boolean(animateSelection && compact);
  const { containerRef, indicatorRef } = useSlidingIndicator<HTMLDivElement>({
    enabled: animatedSelection,
    activeKey: activeRole,
    activeSelector: '.review-evidence-card[data-active="true"]',
  });
  const [loaded, setLoaded] = React.useState<Record<string, boolean>>({});
  const [failed, setFailed] = React.useState<Record<string, boolean>>({});
  const [retry, setRetry] = React.useState<Record<string, number>>({});
  const spacing = evidenceSpacing(frames, videos);
  const frameUrl = (frame: EvidenceSelection) =>
    `/api/local/frame/${encodeURIComponent(frame.videoId)}?offset=${frame.offsetSeconds}&source=${encodeURIComponent(frame.sourceFingerprint)}`;
  React.useEffect(() => {
    onReady?.(
      !deferImages && frames.length === 3 &&
        frames.every(
          (frame) =>
            videos.find((v) => v.id === frame.videoId)?.fingerprint ===
              frame.sourceFingerprint &&
            loaded[frameUrl(frame)] &&
            !failed[frameUrl(frame)],
        ),
    );
  }, [deferImages, frames, videos, loaded, failed, onReady]);
  const cards = evidenceRoles.map((role) => {
          const frame = frames.find((item) => item.role === role);
          const video = videos.find((item) => item.id === frame?.videoId);
          const valid =
            frame &&
            video &&
            frame.sourceFingerprint === video.fingerprint &&
            frame.offsetSeconds >= 0 &&
            frame.offsetSeconds < video.durationSeconds;
          const url = valid ? frameUrl(frame) : null;
          const time = frame && video ? new Date(videoTimeAt(video, frame.offsetSeconds)).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:2}) : '—';
          const set = (videoId: string, offset: number) => {
            const next = replaceEvidenceFrame(
              frames,
              videos,
              role,
              videoId,
              offset,
            );
            if (next) onChange(next, 'adjust', role);
          };
          const replaceAction = (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    className="review-evidence-replace size-6 shrink-0"
                    disabled={!captureReady}
                    aria-label={`用当前帧替换${labels[role]}`}
                    title="用当前帧替换"
                    onClick={async () => {
                      onActiveRoleChange?.(role);
                      const current = await capture();
                      if (current) set(current.videoId, current.offset);
                    }}
                  />
                }
              >
                <Camera className="size-3.5" aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent side="top">用当前帧替换</TooltipContent>
            </Tooltip>
          );
          const caption = (
              <div className="review-evidence-caption flex items-center justify-between gap-1 text-xs">
                <span className="font-medium">{labels[role]}</span>
                {compact ? <span className="font-mono text-xs tabular-nums text-muted-foreground" title={video && frame ? `${video.name} · ${frame.offsetSeconds.toFixed(3)} 秒` : undefined}>{time}</span> : null}
                {wideRail ? <RadioGroupItem
                  value={role}
                  disabled={!url || !loaded[url] || failed[url]}
                  aria-label={`${labels[role]}：车牌${targetPlate || ''}最清楚`}
                  title="选为车牌最清楚的一张"
                /> : null}
                {wideRail ? replaceAction : null}
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button
                        variant="ghost"
                        size={compact ? 'icon-xs' : 'icon-sm'}
                        className="review-evidence-more"
                        aria-label={`精细调整${labels[role]}`}
                        title="精细调整"
                      />
                    }
                  >
                    <MoreHorizontal />
                  </PopoverTrigger>
                  <PopoverContent side={wideRail ? 'left' : 'bottom'} align={wideRail ? 'start' : 'end'} sideOffset={8} className="grid w-72 gap-3 rounded-lg border border-border bg-card p-3 text-foreground shadow-lg">
                    <label
                      htmlFor={`evidence-source-${role}`}
                      className="grid gap-1 text-xs"
                    >
                      源视频
                      <NativeSelect
                        id={`evidence-source-${role}`}
                        className="w-full"
                        value={frame?.videoId ?? ''}
                        onChange={(event) => set(event.target.value, 0)}
                      >
                        <option value="" disabled>
                          选择视频
                        </option>
                        {videos.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                    <label
                      htmlFor={`evidence-offset-${role}`}
                      className="grid gap-1 text-xs"
                    >
                      视频秒数
                      <Input
                        id={`evidence-offset-${role}`}
                        aria-label={`${labels[role]}视频秒数`}
                        type="number"
                        min={0}
                        max={video ? video.durationSeconds - 0.001 : undefined}
                        step={1 / 30}
                        value={frame?.offsetSeconds ?? ''}
                        onChange={(event) => {
                          if (frame && event.target.value !== '')
                            set(frame.videoId, Number(event.target.value));
                        }}
                      />
                    </label>
                    <div className="grid grid-cols-4 gap-1">
                      {[-1, -1 / 30, 1 / 30, 1].map((delta) => (
                        <Button
                          key={delta}
                          size="sm"
                          variant="outline"
                          disabled={
                            !frame ||
                            !video ||
                            frame.offsetSeconds + delta < 0 ||
                            frame.offsetSeconds + delta >= video.durationSeconds
                          }
                          onClick={async () => {
                            if (!frame || !video) return;
                            let nextOffset = frame.offsetSeconds + delta;
                            if (Math.abs(delta) < 0.1) {
                              try {
                                const offsets = await loadVideoFrameOffsets({ id: video.id, fingerprint: video.fingerprint });
                                const currentExact = displayedFrameTime(offsets, frame.offsetSeconds);
                                const currentIndex = currentExact === null ? -1 : offsets.indexOf(currentExact);
                                if (currentIndex >= 0) {
                                  const targetIndex = currentIndex + (delta < 0 ? -1 : 1);
                                  if (targetIndex >= 0 && targetIndex < offsets.length) nextOffset = offsets[targetIndex];
                                }
                              } catch {
                                // Keep the nominal frame step when the frame timeline is unavailable.
                              }
                            }
                            set(frame.videoId, nextOffset);
                          }}
                        >
                          {delta === -1
                            ? '-1秒'
                            : delta === 1
                              ? '+1秒'
                              : delta < 0
                                ? '前一帧'
                                : '后一帧'}
                        </Button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
          );
          return (
            <div
              key={role}
              className={`review-evidence-card min-w-0 ${compact ? 'space-y-1 p-1' : 'space-y-2 p-2'} rounded-md border ${compact ? activeRole === role ? 'border-primary' : 'border-border' : frame?.plateReadable ? 'border-primary/50' : 'border-border'}`}
              data-active={activeRole === role ? 'true' : undefined}
              data-readable={frame?.plateReadable ? 'true' : undefined}
            >
              {!wideRail ? caption : null}
              <div className={`review-evidence-image relative ${compact && !wideRail ? 'h-[clamp(52px,9dvh,86px)]' : 'aspect-video'} overflow-hidden rounded bg-muted`}>
                {url ? (
                  <>
                    <Button
                      variant="ghost"
                      aria-label={`在播放器查看${labels[role]}`}
                      title="点击定位原片 · 滚轮缩放 · 放大后拖动查看"
                      onClick={() => {
                        onActiveRoleChange?.(role);
                        if (frame) onSeek(frame.videoId, frame.offsetSeconds);
                      }}
                      disabled={deferImages || !loaded[url] || failed[url]}
                      className="h-full w-full rounded-none p-0"
                    >
                      {!deferImages ? (
                        <ZoomableImage
                          key={`${url}:${retry[url] ?? 0}`}
                          src={`${url}&retry=${retry[url] ?? 0}`}
                          alt={`${labels[role]}候选证据图`}
                          className="h-full w-full"
                          controls={false}
                          onLoad={() => {
                            setLoaded((current) => ({ ...current, [url]: true }));
                            setFailed((current) => ({
                              ...current,
                              [url]: false,
                            }));
                          }}
                          onError={() => {
                            setFailed((current) => ({ ...current, [url]: true }));
                            if (eventId) featureUsed('evidence','load',eventId,{role,outcome:'failed',reason:'unavailable'});
                          }}
                        />
                      ) : null}
                    </Button>
                    {deferImages || (!loaded[url] && !failed[url]) ? (
                      <div className="absolute inset-0 grid place-items-center">
                        <Skeleton className="absolute inset-0 h-full w-full rounded-none" />
                        <TaskFeedback
                          label="正在截取"
                          className="relative px-2"
                        />
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="grid h-full place-items-center text-xs text-muted-foreground">
                    <span className="flex items-center gap-2">
                      <ImageOff className="size-4" />
                      尚未选图
                    </span>
                  </div>
                )}
                {url && failed[url] ? (
                  <div className="absolute inset-0 grid place-content-center gap-1 bg-muted text-center text-xs">
                    <span role="alert">截图读取失败</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (eventId) featureUsed('evidence','retry',eventId,{role});
                        setLoaded((c) => ({ ...c, [url]: false }));
                        setFailed((c) => ({ ...c, [url]: false }));
                        setRetry((c) => ({ ...c, [url]: (c[url] ?? 0) + 1 }));
                      }}
                    >
                      <RefreshCw />
                      重试
                    </Button>
                  </div>
                ) : null}
              </div>
              {wideRail ? caption : null}
              {!wideRail ? (
              <div className="flex flex-wrap items-center justify-between gap-1">
                {!compact ? <span title={video && frame ? `${video.name} · ${frame.offsetSeconds.toFixed(2)} 秒` : undefined} className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {time}
                  {frame && videos.length>1 ? ` · 原片 ${videos.findIndex(source=>source.id===frame.videoId)+1}` : ''}
                </span> : null}
                {replaceAction}
              <label className={`flex cursor-pointer items-center gap-1 text-xs ${compact ? '' : 'w-full'}`}>
                <RadioGroupItem
                  value={role}
                  disabled={!url || !loaded[url] || failed[url]}
                  aria-label={`${labels[role]}：车牌${targetPlate || ''}最清楚`}
                />
                {frame?.plateReadable ? '已选清晰帧' : '选为清晰帧'}
              </label>
              </div>
              ) : null}
            </div>
          );
        });
  return (
    <TooltipProvider delay={200}>
    <div className="space-y-1">
      {spacing && !wideRail ? (
        <p
          className="text-xs tabular-nums text-muted-foreground"
          aria-label="证据截图间隔"
        >
          {compact ? `间隔 ${spacing.beforeDuringSeconds.toFixed(2)} / ${spacing.duringAfterSeconds.toFixed(2)} 秒` : <>前 → 中 {spacing.beforeDuringSeconds.toFixed(3)} 秒 · 中 → 后 {spacing.duringAfterSeconds.toFixed(3)} 秒</>}
        </p>
      ) : null}
      <RadioGroup
        ref={containerRef}
        aria-label="车牌最清楚的证据图"
        data-animated-selection={animatedSelection ? 'true' : undefined}
        value={frames.find((f) => f.plateReadable)?.role ?? ''}
        onValueChange={(value) => {
          const frame = frames.find((item) => item.role === value);
          if (!frame) return;
          onChange(selectReadableEvidenceFrame(frames, frame.role), 'clear_frame', frame.role);
          onActiveRoleChange?.(frame.role);
          onSeek(frame.videoId, frame.offsetSeconds);
        }}
        className={`review-evidence-frames grid grid-cols-3 ${compact ? 'gap-2' : 'gap-3'}`}
      >
        {cards}
        {animatedSelection ? (
          <span
            ref={indicatorRef}
            aria-hidden="true"
            data-slot="evidence-active-indicator"
            hidden
            className="review-evidence-active-indicator"
          />
        ) : null}
      </RadioGroup>
    </div>
    </TooltipProvider>
  );
}
