'use client';
/* oxlint-disable next/no-img-element -- Original evidence pixels must not be image-optimized. */
import { useLayoutEffect, useRef, useState } from 'react';
import { ZoomIn } from 'lucide-react';
import type { PlateCandidate } from '@/lib/recognition/event-analyzer';
import {
  plateChoiceCards,
  plateTargetKey,
  type PlateTarget,
} from '@/lib/recognition/plate-target';
import { samePlateText } from '@/lib/review/plate-change';
import type { ReviewVideo } from './evidence-editor';
import { Button } from './ui/button';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { ZoomableImage } from './zoomable-image';
import { useSlidingIndicator } from '@/hooks/use-sliding-indicator';

export function PlateCandidates({
  candidates,
  videos,
  photoUrl,
  onSelect,
  selectedPlate,
  disabled = false,
  target,
  reading = false,
  message = '',
  onRetry,
  allowRead = false,
  unavailable = false,
}: {
  candidates: PlateCandidate[];
  videos: ReviewVideo[];
  photoUrl: string;
  onSelect: (text: string, candidate: PlateCandidate) => void;
  selectedPlate: string;
  disabled?: boolean;
  target?: PlateTarget | null;
  reading?: boolean;
  message?: string;
  onRetry?: () => void;
  allowRead?: boolean;
  unavailable?: boolean;
}) {
  const [visibleCount, setVisibleCount] = useState(3);
  const [preview, setPreview] = useState<{ url: string; text: string } | null>(
    null,
  );
  const root = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const cards = plateChoiceCards(candidates, selectedPlate, target);
  const scoped = cards.some((card) => card.targeted);
  const choiceKey = (p: PlateCandidate) => `${plateTargetKey(p)}:${p.text}`;
  const displayed = cards.flatMap((card) => [
    card.primary.candidate,
    ...card.alternatives.map((choice) => choice.candidate),
  ]);
  const selectedCandidate = displayed.find((p) =>
    samePlateText(p.text, selectedPlate),
  );
  const activeCardKey = cards.find(
    (card) =>
      samePlateText(card.primary.candidate.text, selectedPlate) ||
      card.alternatives.some((alt) => samePlateText(alt.candidate.text, selectedPlate)),
  )?.key ?? null;
  const { containerRef: groupRef, indicatorRef: plateIndicatorRef } =
    useSlidingIndicator<HTMLDivElement>({
      enabled: cards.length > 1,
      activeKey: activeCardKey,
      activeSelector: '[data-plate-card][data-selected="true"]',
    });
  // A chosen alternative moves into the card header. Keep keyboard focus on
  // that same choice rather than dropping it onto the video shortcut surface.
  useLayoutEffect(() => {
    const value = pendingFocus.current;
    if (!value) return;
    pendingFocus.current = null;
    const choice = [
      ...(root.current?.querySelectorAll<HTMLElement>('[data-plate-choice]') ??
        []),
    ].find((element) => element.dataset.plateChoice === value);
    choice?.focus({ preventScroll: true });
  });
  const selectedCandidateCheck = selectedCandidate;
  void selectedCandidateCheck;
  const sourceUrl = (candidate: PlateCandidate) => {
    const video = videos.find((item) => item.id === candidate.sourceVideoId);
    if (
      video &&
      candidate.sourceFingerprint === video.fingerprint &&
      candidate.frameOffsetSeconds !== null &&
      candidate.frameOffsetSeconds >= 0 &&
      candidate.frameOffsetSeconds < video.durationSeconds
    )
      return `/api/local/frame/${encodeURIComponent(video.id)}?offset=${candidate.frameOffsetSeconds}&source=${encodeURIComponent(video.fingerprint)}`;
    return candidate.frameOffsetSeconds === null ? photoUrl : null;
  };
  const renderCard = (card: (typeof cards)[number]) => {
    const { candidate, count } = card.primary;
    const url = sourceUrl(candidate);
    const box =
      candidate.bboxCoordinateSystem === 'source-normalized-top-left'
        ? candidate.bbox
        : null;
    const readings = [card.primary, ...card.alternatives];
    const label = (p: PlateCandidate) => (
      <label
        key={p.text}
        className="flex min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1"
      >
        <RadioGroupItem
          value={choiceKey(p)}
          data-plate-choice={choiceKey(p)}
          disabled={disabled || !sourceUrl(p)}
          aria-label={`选择 ${p.text}`}
        />
        <span className="whitespace-nowrap font-mono text-base font-semibold">
          {p.text}
        </span>
        {p.engine === 'plate-aux' ? (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            补读
          </span>
        ) : null}
      </label>
    );
    const cardSelected =
      samePlateText(candidate.text, selectedPlate) ||
      card.alternatives.some((alt) => samePlateText(alt.candidate.text, selectedPlate));
    return (
      <article
        key={card.key}
        data-plate-card
        data-selected={cardSelected ? 'true' : undefined}
        className={`relative z-1 space-y-2 rounded-md border p-2 ${cardSelected ? 'border-foreground/25 bg-muted/30' : 'border-border bg-card'}`}
      >
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            className="relative h-16 w-[84px] shrink-0 min-[1280px]:w-28 overflow-hidden rounded bg-muted p-0"
            disabled={!url}
            aria-label={`放大 ${candidate.text} 来源画面`}
            onClick={() => url && setPreview({ url, text: candidate.text })}
          >
            {url ? (
              <img
                loading="lazy"
                src={url}
                alt={`${candidate.text} 来源`}
                className="absolute max-w-none"
                style={
                  box && box.width > 0 && box.height > 0
                    ? {
                        width: `${100 / box.width}%`,
                        height: `${100 / box.height}%`,
                        left: `${(-box.x / box.width) * 100}%`,
                        top: `${(-box.y / box.height) * 100}%`,
                      }
                    : { width: '100%', height: '100%', objectFit: 'contain' }
                }
              />
            ) : (
              <ZoomIn className="size-4" />
            )}
          </Button>
          <div className="min-w-0 flex-1 space-y-1">
            {label(candidate)}
            <p className="text-xs text-muted-foreground">
              {card.targeted
                ? '当前核对位置'
                : count
                  ? `扫描 ${count} 个时刻`
                  : candidate.samplingOrigin === 'refinement'
                    ? '局部补读候选'
                    : '事件照片候选'}
            </p>
            {candidate.inferredPrefix ? (
              <p className="text-xs text-amber-800">前缀待核对</p>
            ) : null}
            {!url ? (
              <p className="text-xs text-destructive">来源已变化，请重新分析</p>
            ) : null}
          </div>
        </div>
        {card.alternatives.length ? (
          <details
            open={card.targeted}
            className="text-xs text-muted-foreground"
            data-plate-alternatives
          >
            <summary className="cursor-pointer text-amber-800">
              同位置其他读法（{card.alternatives.length}）
            </summary>
            <div className="space-y-2 pt-2">
              {card.alternatives.map((choice) => label(choice.candidate))}
            </div>
          </details>
        ) : null}
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">识别依据</summary>
          <div className="space-y-1 pt-2">
            {readings.map((choice) => (
              <p key={choice.key}>
                {choice.candidate.rawText} ·{' '}
                {choice.candidates.some((p) => p.engine === 'plate-aux')
                  ? '含本机补读'
                  : '原识别'}
                {' · '}
                {choice.candidate.frameTime}
              </p>
            ))}
          </div>
        </details>
      </article>
    );
  };
  return (
    <div ref={root} className="space-y-2">
      {reading || message ? (
        <output
          className="block text-xs text-muted-foreground"
          aria-live="polite"
        >
          {reading ? '正在补读当前车牌位置…' : message}
        </output>
      ) : null}
      {(message || allowRead) && !unavailable && !reading && target && onRetry ? (
        <Button variant="ghost" size="sm" onClick={onRetry} disabled={disabled}>
          {message ? '重试补读' : '补读所选车牌'}
        </Button>
      ) : null}
      <RadioGroup
        ref={groupRef}
        aria-label="选择目标车牌"
        className="plate-candidate-list relative"
        value={selectedCandidate ? choiceKey(selectedCandidate) : ''}
        disabled={disabled}
        onValueChange={(value) => {
          const candidate = displayed.find((p) => choiceKey(p) === value);
          if (candidate) {
            pendingFocus.current = value;
            onSelect(candidate.text, candidate);
          }
        }}
      >
        <span
          ref={plateIndicatorRef}
          aria-hidden="true"
          hidden
          className="plate-candidate-active-indicator"
        />
        {(scoped
          ? cards.filter((card) => card.targeted)
          : cards.slice(0, visibleCount)
        ).map(renderCard)}
        {scoped && cards.some((card) => !card.targeted) ? (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">
              其他位置候选（{cards.filter((card) => !card.targeted).length}）
            </summary>
            <div className="space-y-2 pt-2">
              {cards
                .filter((card) => !card.targeted)
                .slice(0, visibleCount)
                .map(renderCard)}
            </div>
          </details>
        ) : null}
      </RadioGroup>
      {(scoped ? cards.filter((card) => !card.targeted).length : cards.length) >
      visibleCount ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setVisibleCount((count) => count + 3)}
        >
          更多候选（
          {(scoped
            ? cards.filter((card) => !card.targeted).length
            : cards.length) - visibleCount}
          ）
        </Button>
      ) : null}
      <Dialog
        open={Boolean(preview)}
        onOpenChange={(open) => !open && setPreview(null)}
      >
        <DialogContent className="sm:max-w-5xl">
          <DialogTitle>{preview?.text} · 来源画面</DialogTitle>
          {preview ? (
            <ZoomableImage
              src={preview.url}
              alt="车牌来源完整画面"
              className="h-[65vh] w-full"
              controls
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
