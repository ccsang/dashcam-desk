'use client';

import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as React from 'react';
import {
  formatAriaKeyShortcuts,
  formatShortcutTitle,
} from '../lib/review/shortcuts';
import {
  REVIEW_VIDEO_MIN_ZOOM,
  type PanCapabilities,
  type PanDirection,
} from '../lib/review/video-viewport';
import { useShortcutPreferences } from './shortcut-settings-popover';
import { Button } from './ui/button';

export type PanZoomToolbarProps = {
  /** Toolbar accessible name (e.g. "视频缩放控制" or "图片缩放控制"). */
  ariaLabel: string;
  /** Subject name used in button labels (e.g. "画面" or "图片"). */
  subjectLabel: string;
  zoom: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canReset: boolean;
  canPan: PanCapabilities;
  announcement: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  onPan: (direction: PanDirection) => void;
  /** Visual density: "bar" for ReviewVideoViewport, "overlay" for ZoomableImage. */
  variant?: 'bar' | 'overlay';
  /** Show visible percentage readout next to zoom buttons. */
  showZoomPercent?: boolean;
  /** Show text next to the reset icon. */
  showResetLabel?: boolean;
  /** Optional heading label shown before zoom buttons (e.g. "画面"). */
  prefixLabel?: string;
  /** Optional leading controls (e.g. fullscreen playback controls). */
  leadingSlot?: React.ReactNode;
  /** Optional trailing content (e.g. actionSlot or helper hint). */
  trailingSlot?: React.ReactNode;
  className?: string;
};

/**
 * Reusable accessible toolbar providing single-pointer zoom, four-way pan,
 * and reset buttons with polite live-region announcements (WCAG 2.2 SC 2.1.1 & 2.5.7).
 */
export function PanZoomToolbar({
  ariaLabel,
  subjectLabel,
  zoom,
  canZoomIn,
  canZoomOut,
  canReset,
  canPan,
  announcement,
  onZoomIn,
  onZoomOut,
  onReset,
  onPan,
  variant = 'bar',
  showZoomPercent = variant === 'bar',
  showResetLabel = variant === 'bar',
  prefixLabel,
  leadingSlot,
  trailingSlot,
  className,
}: PanZoomToolbarProps) {
  const { preferences: shortcutPreferences } = useShortcutPreferences();
  const buttonSize = 'icon-sm';
  const iconClass = 'size-4';
  const zoomPercent = `${Math.round(zoom * 100)}%`;
  const showPanControls = zoom > REVIEW_VIDEO_MIN_ZOOM;

  const containerClass =
    className ??
    (variant === 'overlay'
      ? 'absolute right-2 top-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-end gap-0.5 rounded bg-background/95 p-1 shadow-xs'
      : 'flex min-h-11 w-full flex-wrap items-center gap-1 border-t border-border bg-background px-3 text-foreground sm:px-4');

  return (
    <div className={containerClass} role="toolbar" aria-label={ariaLabel}>
      {leadingSlot}
      {prefixLabel ? (
        <span className="mr-1 text-sm font-medium">{prefixLabel}</span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size={buttonSize}
        aria-label={`缩小${subjectLabel}`}
        title={formatShortcutTitle(`缩小${subjectLabel}`, 'zoom-out', shortcutPreferences)}
        aria-keyshortcuts={formatAriaKeyShortcuts('zoom-out', shortcutPreferences)}
        disabled={!canZoomOut}
        onClick={onZoomOut}
      >
        <ZoomOut className={iconClass} aria-hidden="true" />
      </Button>
      {showZoomPercent ? (
        <span
          className="min-w-11 px-1 text-center font-mono text-xs tabular-nums"
          aria-label={`当前缩放比例 ${zoomPercent}`}
        >
          {zoomPercent}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size={buttonSize}
        aria-label={`放大${subjectLabel}`}
        title={formatShortcutTitle(`放大${subjectLabel}`, 'zoom-in', shortcutPreferences)}
        aria-keyshortcuts={formatAriaKeyShortcuts('zoom-in', shortcutPreferences)}
        disabled={!canZoomIn}
        onClick={onZoomIn}
      >
        <ZoomIn className={iconClass} aria-hidden="true" />
      </Button>
      {showPanControls ? (
        <>
          <span
            className={
              variant === 'overlay'
                ? 'mx-0.5 h-4 w-px bg-border'
                : 'mx-1 h-5 w-px bg-border'
            }
            aria-hidden="true"
          />
          <fieldset
            className="m-0 flex items-center gap-0.5 border-0 p-0"
            aria-label={`${subjectLabel}平移控制`}
          >
            <Button
              type="button"
              variant="ghost"
              size={buttonSize}
              aria-label={`向左平移${subjectLabel}`}
              title={`向左平移${subjectLabel} (←)`}
              disabled={!canPan.left}
              onClick={() => onPan('left')}
            >
              <ArrowLeft className={iconClass} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size={buttonSize}
              aria-label={`向上平移${subjectLabel}`}
              title={`向上平移${subjectLabel} (↑)`}
              disabled={!canPan.up}
              onClick={() => onPan('up')}
            >
              <ArrowUp className={iconClass} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size={buttonSize}
              aria-label={`向下平移${subjectLabel}`}
              title={`向下平移${subjectLabel} (↓)`}
              disabled={!canPan.down}
              onClick={() => onPan('down')}
            >
              <ArrowDown className={iconClass} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size={buttonSize}
              aria-label={`向右平移${subjectLabel}`}
              title={`向右平移${subjectLabel} (→)`}
              disabled={!canPan.right}
              onClick={() => onPan('right')}
            >
              <ArrowRight className={iconClass} aria-hidden="true" />
            </Button>
          </fieldset>
        </>
      ) : null}
      <span
        className={
          variant === 'overlay'
            ? 'mx-0.5 h-4 w-px bg-border'
            : 'mx-1 h-5 w-px bg-border'
        }
        aria-hidden="true"
      />
      {showResetLabel ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2"
          aria-label={`复位${subjectLabel}`}
          title={formatShortcutTitle(`复位${subjectLabel}`, 'zoom-reset', shortcutPreferences)}
          aria-keyshortcuts={formatAriaKeyShortcuts('zoom-reset', shortcutPreferences)}
          disabled={!canReset}
          onClick={onReset}
        >
          <RotateCcw className={iconClass} aria-hidden="true" />
          <span>复位</span>
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size={buttonSize}
          aria-label={`复位${subjectLabel}`}
          title={formatShortcutTitle(`复位${subjectLabel}`, 'zoom-reset', shortcutPreferences)}
          aria-keyshortcuts={formatAriaKeyShortcuts('zoom-reset', shortcutPreferences)}
          disabled={!canReset}
          onClick={onReset}
        >
          <RotateCcw className={iconClass} aria-hidden="true" />
        </Button>
      )}
      {trailingSlot}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </div>
  );
}
