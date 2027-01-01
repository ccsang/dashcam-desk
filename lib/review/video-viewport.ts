import {
  DEFAULT_SHORTCUT_PREFERENCES,
  viewportZoomShortcut,
  type ShortcutPreferences,
} from './shortcuts.ts';

export const REVIEW_VIDEO_MIN_ZOOM = 1;
export const REVIEW_VIDEO_MAX_ZOOM = 4;
export const REVIEW_VIDEO_ZOOM_STEP = 0.25;
export const REVIEW_PAN_STEP_RATIO = 0.1;
export const REVIEW_PAN_SHIFT_STEP_RATIO = 0.25;

export type VideoViewportSize = {
  width: number;
  height: number;
};

export type VideoPan = {
  x: number;
  y: number;
};

export type PanDirection = 'up' | 'down' | 'left' | 'right';

export type PanCapabilities = Record<PanDirection, boolean>;

export type PanZoomKeyAction =
  | { type: 'zoom'; delta: number }
  | { type: 'reset' }
  | { type: 'pan'; direction: PanDirection; large: boolean };

const PAN_EDGE_EPSILON = 0.5;

function finite(value: number, fallback: number) {
  return Number.isFinite(value) ? value : fallback;
}

export function clampReviewVideoZoom(value: number) {
  const zoom = Math.min(
    REVIEW_VIDEO_MAX_ZOOM,
    Math.max(REVIEW_VIDEO_MIN_ZOOM, finite(value, REVIEW_VIDEO_MIN_ZOOM)),
  );
  return zoom - REVIEW_VIDEO_MIN_ZOOM < 0.001
    ? REVIEW_VIDEO_MIN_ZOOM
    : REVIEW_VIDEO_MAX_ZOOM - zoom < 0.001
      ? REVIEW_VIDEO_MAX_ZOOM
      : zoom;
}

export function wheelReviewVideoZoom(
  zoom: number,
  deltaY: number,
  deltaMode: number,
  height: number,
  pinch = false,
) {
  const unit =
    deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, finite(height, 1)) : 1;
  // Chromium sends Mac trackpad pinches as fine wheel deltas with Ctrl held.
  // Keep fine gestures responsive, while bounding a coarse mouse-wheel tick.
  const exponent = Math.max(
    -0.5,
    Math.min(0.5, -finite(deltaY, 0) * unit * (pinch ? 0.025 : 0.006)),
  );
  return clampReviewVideoZoom(clampReviewVideoZoom(zoom) * Math.exp(exponent));
}

/** Keep the same source pixel under the cursor until a frame edge is reached. */
export function zoomReviewVideoAt(
  previousZoom: number,
  nextZoom: number,
  previousPan: VideoPan,
  size: VideoViewportSize,
  cursor: VideoPan,
) {
  const zoom = clampReviewVideoZoom(nextZoom);
  const ratio = zoom / clampReviewVideoZoom(previousZoom);
  return {
    zoom,
    pan: clampReviewVideoPan(
      {
        x: cursor.x - (cursor.x - previousPan.x) * ratio,
        y: cursor.y - (cursor.y - previousPan.y) * ratio,
      },
      size,
      zoom,
    ),
  };
}

/** Size a still at the displayed zoom so WebKit paints the source at that size. */
export function reviewImageLayout(zoom: number, pan: VideoPan) {
  const size = `${zoom * 100}%`;
  const inset = (1 - zoom) * 50;
  return {
    width: size,
    height: size,
    left: `calc(${inset}% + ${pan.x}px)`,
    top: `calc(${inset}% + ${pan.y}px)`,
  };
}

/** Compute maximum pan offsets in pixels for a given stage size and zoom factor. */
export function reviewPanBounds(size: VideoViewportSize, zoom: number) {
  const width = Math.max(0, finite(size.width, 0));
  const height = Math.max(0, finite(size.height, 0));
  const scale = clampReviewVideoZoom(zoom);
  return {
    maxX: (width * (scale - 1)) / 2,
    maxY: (height * (scale - 1)) / 2,
  };
}

/** Keep a zoomed frame covering its viewport, so panning never reveals an empty edge. */
export function clampReviewVideoPan(
  pan: VideoPan,
  size: VideoViewportSize,
  zoom: number,
): VideoPan {
  const { maxX, maxY } = reviewPanBounds(size, zoom);
  const boundedX = Math.min(maxX, Math.max(-maxX, finite(pan.x, 0)));
  const boundedY = Math.min(maxY, Math.max(-maxY, finite(pan.y, 0)));

  return {
    x: boundedX === 0 ? 0 : boundedX,
    y: boundedY === 0 ? 0 : boundedY,
  };
}

/** Determine which directional pan actions can still move before hitting an edge. */
export function reviewPanCapabilities(
  pan: VideoPan,
  size: VideoViewportSize,
  zoom: number,
): PanCapabilities {
  const scale = clampReviewVideoZoom(zoom);
  if (scale <= REVIEW_VIDEO_MIN_ZOOM) {
    return { up: false, down: false, left: false, right: false };
  }
  const { maxX, maxY } = reviewPanBounds(size, scale);
  const clamped = clampReviewVideoPan(pan, size, scale);
  return {
    left: maxX > PAN_EDGE_EPSILON && maxX - clamped.x > PAN_EDGE_EPSILON,
    right: maxX > PAN_EDGE_EPSILON && clamped.x + maxX > PAN_EDGE_EPSILON,
    up: maxY > PAN_EDGE_EPSILON && maxY - clamped.y > PAN_EDGE_EPSILON,
    down: maxY > PAN_EDGE_EPSILON && clamped.y + maxY > PAN_EDGE_EPSILON,
  };
}

/** Compute step-based pan distance as a fraction of the visible stage dimensions. */
export function reviewPanStep(size: VideoViewportSize, large = false): VideoPan {
  const ratio = large ? REVIEW_PAN_SHIFT_STEP_RATIO : REVIEW_PAN_STEP_RATIO;
  return {
    x: Math.max(0, finite(size.width, 0)) * ratio,
    y: Math.max(0, finite(size.height, 0)) * ratio,
  };
}

/** Pan the viewport by raw CSS translation deltas and clamp to frame bounds. */
export function panReviewVideoBy(
  pan: VideoPan,
  delta: VideoPan,
  size: VideoViewportSize,
  zoom: number,
): VideoPan {
  return clampReviewVideoPan(
    {
      x: finite(pan.x, 0) + finite(delta.x, 0),
      y: finite(pan.y, 0) + finite(delta.y, 0),
    },
    size,
    zoom,
  );
}

/**
 * Pan the viewport window in a semantic direction (`left` reveals more of the left
 * side by shifting the content right, etc.) by a fixed fraction of the stage size.
 */
export function panReviewVideoDirection(
  pan: VideoPan,
  direction: PanDirection,
  size: VideoViewportSize,
  zoom: number,
  large = false,
): { pan: VideoPan; moved: boolean; atEdge: boolean } {
  const step = reviewPanStep(size, large);
  const delta: VideoPan =
    direction === 'left'
      ? { x: step.x, y: 0 }
      : direction === 'right'
        ? { x: -step.x, y: 0 }
        : direction === 'up'
          ? { x: 0, y: step.y }
          : { x: 0, y: -step.y };
  const clampedBefore = clampReviewVideoPan(pan, size, zoom);
  const nextPan = panReviewVideoBy(clampedBefore, delta, size, zoom);
  const moved = nextPan.x !== clampedBefore.x || nextPan.y !== clampedBefore.y;
  const capabilitiesAfter = reviewPanCapabilities(nextPan, size, zoom);
  return {
    pan: nextPan,
    moved,
    atEdge: !capabilitiesAfter[direction],
  };
}

/**
 * Resolve keyboard actions on a focused pan-zoom stage.
 * Character zoom/reset keys obey the shared `ShortcutPreferences` (WCAG 2.1.4),
 * while non-character Arrow keys stay active when `zoom > 1` and yield to global
 * frame-stepping shortcuts at 100% zoom.
 */
export function resolvePanZoomKeyAction(input: {
  key: string;
  code?: string;
  zoom: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  zoomStep?: number;
  shortcutPreferences?: ShortcutPreferences;
}): PanZoomKeyAction | null {
  if (input.isComposing || input.defaultPrevented || input.metaKey) {
    return null;
  }
  const step = input.zoomStep ?? REVIEW_VIDEO_ZOOM_STEP;
  const zoomAction = viewportZoomShortcut(
    {
      key: input.key,
      code: input.code,
      ctrlKey: input.ctrlKey,
      altKey: input.altKey,
      metaKey: input.metaKey,
      shiftKey: input.shiftKey,
      isComposing: input.isComposing,
      defaultPrevented: input.defaultPrevented,
    },
    input.shortcutPreferences ?? DEFAULT_SHORTCUT_PREFERENCES,
  );
  if (zoomAction === 'zoom-in') {
    return { type: 'zoom', delta: step };
  }
  if (zoomAction === 'zoom-out') {
    return { type: 'zoom', delta: -step };
  }
  if (zoomAction === 'zoom-reset') {
    return { type: 'reset' };
  }
  if (input.ctrlKey || input.altKey) {
    return null;
  }
  if (clampReviewVideoZoom(input.zoom) <= REVIEW_VIDEO_MIN_ZOOM) {
    return null;
  }
  const large = Boolean(input.shiftKey);
  if (input.key === 'ArrowLeft') return { type: 'pan', direction: 'left', large };
  if (input.key === 'ArrowRight') return { type: 'pan', direction: 'right', large };
  if (input.key === 'ArrowUp') return { type: 'pan', direction: 'up', large };
  if (input.key === 'ArrowDown') return { type: 'pan', direction: 'down', large };
  return null;
}

/** Reset zoom/pan when switching cases; keep them across video segments within the same case. */
export function shouldResetViewportTransform(
  previousCaseId: string,
  nextCaseId: string,
): boolean {
  return previousCaseId !== nextCaseId;
}
