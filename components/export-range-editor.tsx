'use client';
import * as React from 'react';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { TaskFeedback } from './task-feedback';
import { ExportRangePlayback } from './export-range-playback';
import { videoTimeAt, type VideoClockSegment } from '../lib/media/video-timeline';
import type { ReviewPlayer } from '../lib/review/player';
import {
  alignExportRange,
  defaultExportRange,
  rebaseExportRange,
  type ExportRange,
} from '../lib/export/selected-range';
import {
  estimateRangeBytes,
  formatVideoLimitMb,
  suggestBudgetAwareRange,
  UPLOAD_TARGET_BYTES,
} from '../lib/export/upload-budget';
type Video = {
  clockSegments?: VideoClockSegment[];
  id: string;
  name?: string;
  sizeBytes?: number;
  fingerprint?: string;
  startTime: string;
  durationSeconds: number;
  streamUrl?: string;
};
type Source = Video & { name: string; sizeBytes: number; keyframes: number[] };
const rangeInfoCache = new Map<string, Source[]>();
function cacheRangeInfo(key: string, sources: Source[]) {
  rangeInfoCache.delete(key);
  if (rangeInfoCache.size >= 32) rangeInfoCache.delete(rangeInfoCache.keys().next().value!);
  rangeInfoCache.set(key, sources);
}
export function ExportRangeEditor({
  videos,
  muteAudio,
  onMuteAudioChange,
  mainId,
  frames,
  value,
  onChange,
  videoRef,
  videoId,
  onSeek,
  compact = false,
  disabled = false,
  shortcutsEnabled = false,
  captureAction,
  onCapture,
  onRegion,
  captureReady = false,
  maxVideoBytes = UPLOAD_TARGET_BYTES,
  platformName,
}: {
  videos: Video[];
  muteAudio: boolean;
  onMuteAudioChange?: (muted: boolean) => void;
  mainId: string;
  frames: {
    role?: 'before' | 'during' | 'after';
    videoId: string;
    offsetSeconds: number;
    sourceFingerprint?: string;
  }[];
  value: ExportRange | null;
  onChange: (range: ExportRange, options?: {preserveReview?: boolean}) => void;
  videoRef: React.RefObject<ReviewPlayer | null>;
  videoId: string;
  onSeek: (id: string, seconds: number, play?: boolean) => void;
  compact?: boolean;
  disabled?: boolean;
  shortcutsEnabled?: boolean;
  captureAction?: React.ReactNode;
  onCapture?: () => void;
  onRegion?: () => void;
  captureReady?: boolean;
  /** Platform video byte budget; pass `null` when the current platform imposes no size limit. */
  maxVideoBytes?: number | null;
  platformName?: string;
}) {
  const ordered = videos
    .slice()
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  const key = ordered.map((v) => v.id).join('|');
  const sourceKey = ordered.map((v) => `${v.id}:${v.fingerprint ?? ''}`).join('|');
  const [info, setInfo] = React.useState<{
    key: string;
    sources: Source[];
  } | null>(null);
  const [error, setError] = React.useState<{ key: string; message: string } | null>(null);
  const cachedInfo = rangeInfoCache.get(sourceKey);
  const activeSources = info?.key === sourceKey ? info.sources : cachedInfo ?? null;
  const activeError = error?.key === sourceKey ? error.message : '';
  React.useEffect(() => {
    if (!key || rangeInfoCache.has(sourceKey)) return;
    const controller = new AbortController();
    void fetch('/api/local/export-range-info', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ videoIds: key.split('|') }),
      signal: controller.signal,
    })
      .then(async (r) => {
        const body = (await r.json()) as {
          error?: { message?: string };
          sources: Source[];
        };
        if (!r.ok) throw Error(body.error?.message ?? '无法读取视频范围');
        if (controller.signal.aborted) return;
        cacheRangeInfo(sourceKey, body.sources);
        setError(null);
        setInfo({ key: sourceKey, sources: body.sources });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError({ key: sourceKey, message: e.message });
      });
    return () => controller.abort();
  }, [key, sourceKey]);
  const infoReady = activeSources !== null;
  const provisionalSources: Source[] =
    ordered.length > 0 && ordered.every((v) => Number.isFinite(v.durationSeconds) && v.durationSeconds > 0)
      ? ordered.map((v) => ({ ...v, name: v.name ?? '', sizeBytes: v.sizeBytes ?? 0, keyframes: [] }))
      : [];
  const sources = activeSources ?? provisionalSources;
  const duration = sources.reduce((n, s) => n + s.durationSeconds, 0);
  const segments = sources.map((s, i) => ({
    ...s,
    offset: sources.slice(0, i).reduce((n, v) => n + v.durationSeconds, 0),
  }));
  const offsets = frames.flatMap((f) => {
    const s = segments.find((v) => v.id === f.videoId);
    return s ? [s.offset + f.offsetSeconds] : [];
  });
  const validOffsets = offsets.filter(
    (offset) => Number.isFinite(offset) && offset >= 0 && offset < duration,
  );
  const mainSegment = segments.find((source) => source.id === mainId);
  const fallbackFocus = [(mainSegment?.offset ?? 0) + (mainSegment?.durationSeconds ?? duration) / 2];
  const effectiveLimitBytes =
    typeof maxVideoBytes === 'number' && Number.isFinite(maxVideoBytes) && maxVideoBytes > 0
      ? maxVideoBytes
      : null;
  const limitLabel = effectiveLimitBytes !== null ? formatVideoLimitMb(effectiveLimitBytes) : null;
  const suggestion =
    infoReady && duration
      ? suggestBudgetAwareRange(
          duration,
          validOffsets.length ? validOffsets : fallbackFocus,
          segments,
          effectiveLimitBytes,
        )
      : null;
  const suggested = suggestion
    ? { ...suggestion.range, sourceVideoIds: key.split('|') }
    : null;
  const compatible =
    value?.sourceVideoIds.join('|') === key &&
    value.startSeconds >= 0 &&
    value.endSeconds > value.startSeconds &&
    value.endSeconds <= duration;
  const restored = infoReady && sources.length ? rebaseExportRange(value, sources) : null;
  const provisional =
    !infoReady && duration
      ? {
          ...defaultExportRange(duration, validOffsets.length ? validOffsets : fallbackFocus),
          sourceVideoIds: key.split('|'),
        }
      : null;
  const current = compatible ? value : restored ?? suggested ?? provisional;
  const suggestedStart = current?.startSeconds,
    suggestedEnd = current?.endSeconds;
  const preserveReview = Boolean(restored);
  React.useEffect(() => {
    if (
      infoReady &&
      suggestedStart !== undefined &&
      suggestedEnd !== undefined &&
      !compatible
    )
      onChange({
        startSeconds: suggestedStart,
        endSeconds: suggestedEnd,
        sourceVideoIds: key.split('|'),
      }, {preserveReview});
  }, [infoReady, suggestedStart, suggestedEnd, compatible, onChange, key, preserveReview]);
  if (!current || !duration)
    return (
      <section className="space-y-2" aria-label="导出视频范围">
        <h3 className="text-sm font-medium">导出视频范围</h3>
        <TaskFeedback state={activeError?'error':'working'} label={activeError||'读取剪辑时间轴'} detail={activeError?undefined:'检查原片长度与关键帧'} />
      </section>
    );
  const keys = segments.flatMap((s) => s.keyframes.map((k) => s.offset + k));
  const effective = keys.length
    ? alignExportRange(current.startSeconds, current.endSeconds, keys, duration)
    : { startSeconds: current.startSeconds, endSeconds: Math.min(duration, Math.ceil(current.endSeconds * 30) / 30) };
  const usingSuggestion = Boolean(
    suggested &&
    current.startSeconds === suggested.startSeconds &&
    current.endSeconds === suggested.endSeconds,
  );
  const estimate = infoReady
    ? estimateRangeBytes(effective.startSeconds, effective.endSeconds, segments)
    : 0;
  const overBudget = infoReady && effectiveLimitBytes !== null && estimate > effectiveLimitBytes;
  const outsideFrames = frames.flatMap((frame) => {
    const segment = segments.find((source) => source.id === frame.videoId);
    if (!segment) return [];
    const position = segment.offset + frame.offsetSeconds;
    return position < effective.startSeconds || position >= effective.endSeconds
      ? [{role: frame.role, position}]
      : [];
  });
  const outside = infoReady && outsideFrames.length > 0;
  const time = (t: number) => {
    const s = segments.findLast((v) => v.offset <= t) ?? segments[0];
    return new Date(videoTimeAt(s, t - s.offset)).toLocaleTimeString('zh-CN', { hour12: false });
  };
  const update = (field: 'startSeconds' | 'endSeconds', n: number) => {
    const next = {
      ...current,
      [field]: Math.min(duration, Math.max(0, Math.round(n * 30) / 30)),
    };
    if (next.endSeconds - next.startSeconds >= 1 / 30) onChange(next);
  };
  const marks = frames.flatMap((f) => {
    const seg = segments.find((s) => s.id === f.videoId);
    return seg
      ? [
          {
            offset: seg.offset + f.offsetSeconds,
            url: f.sourceFingerprint
              ? `/api/local/frame/${encodeURIComponent(f.videoId)}?offset=${f.offsetSeconds}&source=${encodeURIComponent(f.sourceFingerprint)}`
              : undefined,
          },
        ]
      : [];
  });
  return (
    <section id="export-range" className={`review-range shrink-0 ${compact ? 'space-y-1' : 'space-y-2'}`} aria-label="导出视频范围">
      <ExportRangePlayback
        compact={compact}
        disabled={disabled}
        trimDisabled={!infoReady}
        trimStatus={activeError ? { state: 'error', text: activeError } : !infoReady ? { state: 'working', text: '定位关键帧中…' } : undefined}
        shortcutsEnabled={shortcutsEnabled}
        captureAction={captureAction}
        onCapture={onCapture}
        onRegion={onRegion}
        captureReady={captureReady}
        muteAudio={muteAudio}
        key={sourceKey}
        videoRef={videoRef}
        videoId={videoId}
        segments={segments}
        start={effective.startSeconds}
        end={effective.endSeconds}
        snapStart={(n, forward) =>
          !keys.length
            ? n
            : forward
              ? (keys.find((k) => k >= n) ?? keys.at(-1) ?? 0)
              : (keys.filter((k) => k <= n + 0.00001).at(-1) ?? 0)
        }
        requestedStart={effective.startSeconds}
        requestedEnd={current.endSeconds}
        estimate={estimate}
        marks={marks}
        onTrim={update}
        canReset={Boolean(
          suggested &&
          (Math.abs(current.startSeconds - suggested.startSeconds) > 0.01 ||
            Math.abs(current.endSeconds - suggested.endSeconds) > 0.01),
        )}
        onReset={() => suggested && onChange(suggested)}
        onSeek={onSeek}
      />
      <div className="flex flex-wrap items-start justify-between gap-2 px-1">
        {outside ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
            <span>
              {outsideFrames.length
                ? outsideFrames.map((frame) => `${({before:'事发前',during:'关键画面',after:'事发后'} as const)[frame.role ?? 'during']} ${Math.floor(frame.position / 60)}:${String(Math.floor(frame.position % 60)).padStart(2, '0')}`).join('、') + ' 在导出范围外。'
                : ''}
            </span>
            {suggested ? (
              <Button size="sm" variant="outline" onClick={() => onChange(suggested)}>
                包含全部证据
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => document.getElementById('review-evidence')?.scrollIntoView({behavior:'smooth',block:'start'})}>
              调整截图
            </Button>
          </div>
        ) : null}
        <p
          data-video-limit-bytes={effectiveLimitBytes ?? 'unbounded'}
          className={
            overBudget
              ? 'text-xs text-amber-800'
              : 'text-xs text-muted-foreground'
          }
        >
          {overBudget && limitLabel
            ? `原片估算超 ${platformName ? `${platformName} ` : ''}${limitLabel} · 导出时自动压缩核验`
            : compact
              ? infoReady
                ? `${(effective.endSeconds - effective.startSeconds).toFixed(1)} 秒 · 预计 ${(estimate / 1e6).toFixed(1)} MB${limitLabel ? ` / ${limitLabel}` : ''} · ${muteAudio ? '静音' : '保留声音'}`
                : `${(effective.endSeconds - effective.startSeconds).toFixed(1)} 秒 · ${muteAudio ? '静音' : '保留声音'}`
              : limitLabel
                ? `${platformName ? `${platformName}上限 ` : '导出上限 '}${limitLabel}`
                : `${platformName ? `${platformName} · ` : ''}无平台大小限制`}
        </p>
        <details className="text-xs text-muted-foreground">
          <summary className="inline-flex min-h-8 cursor-pointer items-center">
            导出设置
          </summary>
          {onMuteAudioChange ? <label htmlFor="mute-export-audio" className="my-2 flex items-center gap-2 text-sm"><Checkbox id="mute-export-audio" checked={muteAudio} onCheckedChange={onMuteAudioChange} disabled={disabled} />导出视频静音</label> : null}
          <p className="text-xs text-muted-foreground">
            {infoReady ? (
              <>
                实际导出 {time(effective.startSeconds)} ～{' '}
                {time(effective.endSeconds)} · 关键帧起点{' '}
                {effective.startSeconds.toFixed(2)} 秒 · 预计{' '}
                {(estimate / 1e6).toFixed(1)} MB
                {limitLabel ? `（${platformName ?? '当前平台'}上限 ${limitLabel}）` : '（当前规则无视频大小限制）'}
              </>
            ) : (
              <>
                导出范围 {time(effective.startSeconds)} ～{' '}
                {time(effective.endSeconds)} · 正在核对原片关键帧与大小估算
              </>
            )}
          </p>
          {overBudget && limitLabel ? (
            <p className="pt-2 text-amber-800">
              超过 {limitLabel} 预算时会执行画质检查编码；若无法同时满足清晰度和 {limitLabel} 限制，导出会明确失败。
            </p>
          ) : suggestion?.status === 'evidence-too-large' && limitLabel ? (
            <p className="pt-2 text-amber-800">
              证据跨度本身已超过 {limitLabel}；导出会尝试画质检查编码，若仍无法满足清晰度和大小限制会明确失败。
            </p>
          ) : usingSuggestion && suggestion ? (
            <p className="pt-2 text-primary">
              建议范围已包含全部证据时刻，可继续调整。
            </p>
          ) : null}
        </details>
      </div>
    </section>
  );
}
