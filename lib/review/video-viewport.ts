export const REVIEW_VIDEO_MIN_ZOOM = 1;
export const REVIEW_VIDEO_MAX_ZOOM = 4;

export type VideoViewportSize = {
  width: number;
  height: number;
};

export type VideoPan = {
  x: number;
  y: number;
};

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

/** Keep a zoomed frame covering its viewport, so panning never reveals an empty edge. */
export function clampReviewVideoPan(
  pan: VideoPan,
  size: VideoViewportSize,
  zoom: number,
): VideoPan {
  const width = Math.max(0, finite(size.width, 0));
  const height = Math.max(0, finite(size.height, 0));
  const scale = clampReviewVideoZoom(zoom);
  const maxX = (width * (scale - 1)) / 2;
  const maxY = (height * (scale - 1)) / 2;
  const boundedX = Math.min(maxX, Math.max(-maxX, finite(pan.x, 0)));
  const boundedY = Math.min(maxY, Math.max(-maxY, finite(pan.y, 0)));

  return {
    x: boundedX === 0 ? 0 : boundedX,
    y: boundedY === 0 ? 0 : boundedY,
  };
}

/** Reset zoom/pan when switching cases; keep them across video segments within the same case. */
export function shouldResetViewportTransform(
  previousCaseId: string,
  nextCaseId: string,
): boolean {
  return previousCaseId !== nextCaseId;
}
