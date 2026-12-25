import type { NormalizedBox } from './ocr-geometry.ts';

export const REGION_MIN_ZOOM = 1;
export const REGION_MAX_ZOOM = 6;
export const REGION_ZOOM_STEP = 0.5;

export type RegionViewportSize = { width: number; height: number };
export type RegionPan = { x: number; y: number };
export type RegionResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

function finite(value: number, fallback: number) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function clampRegionZoom(value: number): number {
  const zoom = Math.min(
    REGION_MAX_ZOOM,
    Math.max(REGION_MIN_ZOOM, finite(value, REGION_MIN_ZOOM)),
  );
  if (zoom - REGION_MIN_ZOOM < 0.001) return REGION_MIN_ZOOM;
  if (REGION_MAX_ZOOM - zoom < 0.001) return REGION_MAX_ZOOM;
  return zoom;
}

export function wheelRegionZoom(
  zoom: number,
  deltaY: number,
  deltaMode: number,
  height: number,
  pinch = false,
): number {
  const unit =
    deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, finite(height, 1)) : 1;
  const exponent = Math.max(
    -0.5,
    Math.min(0.5, -finite(deltaY, 0) * unit * (pinch ? 0.025 : 0.006)),
  );
  return clampRegionZoom(clampRegionZoom(zoom) * Math.exp(exponent));
}

export function clampRegionPan(
  pan: RegionPan,
  size: RegionViewportSize,
  zoom: number,
): RegionPan {
  const width = Math.max(0, finite(size.width, 0));
  const height = Math.max(0, finite(size.height, 0));
  const scale = clampRegionZoom(zoom);
  const maxX = (width * (scale - 1)) / 2;
  const maxY = (height * (scale - 1)) / 2;
  const x = Math.min(maxX, Math.max(-maxX, finite(pan.x, 0)));
  const y = Math.min(maxY, Math.max(-maxY, finite(pan.y, 0)));
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

export function panRegionByWheel(
  pan: RegionPan,
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  size: RegionViewportSize,
  zoom: number,
): RegionPan {
  const unit =
    deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, finite(size.height, 1)) : 1;
  return clampRegionPan(
    {
      x: finite(pan.x, 0) - finite(deltaX, 0) * unit,
      y: finite(pan.y, 0) - finite(deltaY, 0) * unit,
    },
    size,
    zoom,
  );
}

export function zoomRegionAt(
  previousZoom: number,
  nextZoom: number,
  previousPan: RegionPan,
  size: RegionViewportSize,
  cursorFromCenter: RegionPan,
): { zoom: number; pan: RegionPan } {
  const prev = clampRegionZoom(previousZoom);
  const zoom = clampRegionZoom(nextZoom);
  const ratio = zoom / prev;
  return {
    zoom,
    pan: clampRegionPan(
      {
        x: cursorFromCenter.x - (cursorFromCenter.x - previousPan.x) * ratio,
        y: cursorFromCenter.y - (cursorFromCenter.y - previousPan.y) * ratio,
      },
      size,
      zoom,
    ),
  };
}

/**
 * Map a pointer offset inside the viewport (0..size.width, 0..size.height)
 * back to normalized [0, 1] source-frame coordinates under `translate3d(pan) scale(zoom)`.
 */
export function viewportPointToNormalizedFrame(
  offset: { x: number; y: number },
  size: RegionViewportSize,
  zoom: number,
  pan: RegionPan,
): { x: number; y: number } {
  const width = Math.max(1, finite(size.width, 1));
  const height = Math.max(1, finite(size.height, 1));
  const scale = clampRegionZoom(zoom);
  const clampedPan = clampRegionPan(pan, { width, height }, scale);
  const x = 0.5 + (finite(offset.x, width / 2) - width / 2 - clampedPan.x) / (width * scale);
  const y = 0.5 + (finite(offset.y, height / 2) - height / 2 - clampedPan.y) / (height * scale);
  return { x: clamp01(x), y: clamp01(y) };
}

/**
 * Inverse of `viewportPointToNormalizedFrame`: map a normalized [0, 1] box to
 * crisp screen-space pixel coordinates so selection borders stay constant width at any zoom.
 */
export function normalizedBoxToViewportRect(
  box: NormalizedBox,
  size: RegionViewportSize,
  zoom: number,
  pan: RegionPan,
): { left: number; top: number; width: number; height: number } {
  const width = Math.max(0, finite(size.width, 0));
  const height = Math.max(0, finite(size.height, 0));
  const scale = clampRegionZoom(zoom);
  const clampedPan = clampRegionPan(pan, { width, height }, scale);
  const left = width / 2 + clampedPan.x + (clamp01(box.x) - 0.5) * width * scale;
  const top = height / 2 + clampedPan.y + (clamp01(box.y) - 0.5) * height * scale;
  const rectWidth = Math.max(0, finite(box.width, 0)) * width * scale;
  const rectHeight = Math.max(0, finite(box.height, 0)) * height * scale;
  return { left, top, width: rectWidth, height: rectHeight };
}

export function normalizedBoxFromPoints(
  a: { x: number; y: number },
  b: { x: number; y: number },
): NormalizedBox {
  const x1 = clamp01(Math.min(a.x, b.x));
  const y1 = clamp01(Math.min(a.y, b.y));
  const x2 = clamp01(Math.max(a.x, b.x));
  const y2 = clamp01(Math.max(a.y, b.y));
  return {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
  };
}

export function moveNormalizedBox(
  box: NormalizedBox,
  delta: { x: number; y: number },
): NormalizedBox {
  const width = Math.min(1, Math.max(0, finite(box.width, 0)));
  const height = Math.min(1, Math.max(0, finite(box.height, 0)));
  const x = Math.min(1 - width, Math.max(0, finite(box.x, 0) + finite(delta.x, 0)));
  const y = Math.min(1 - height, Math.max(0, finite(box.y, 0) + finite(delta.y, 0)));
  return { x, y, width, height };
}

export function resizeNormalizedBox(
  box: NormalizedBox,
  handle: RegionResizeHandle,
  targetPoint: { x: number; y: number },
): NormalizedBox {
  let left = clamp01(box.x);
  let right = clamp01(box.x + box.width);
  let top = clamp01(box.y);
  let bottom = clamp01(box.y + box.height);
  const px = clamp01(targetPoint.x);
  const py = clamp01(targetPoint.y);

  if (handle.includes('w')) left = px;
  if (handle.includes('e')) right = px;
  if (handle.includes('n')) top = py;
  if (handle.includes('s')) bottom = py;

  return normalizedBoxFromPoints({ x: left, y: top }, { x: right, y: bottom });
}

export function zoomToNormalizedBox(
  box: NormalizedBox,
  size: RegionViewportSize,
  paddingRatio = 1.8,
): { zoom: number; pan: RegionPan } {
  const safeW = Math.max(0.01, finite(box.width, 0.01));
  const safeH = Math.max(0.01, finite(box.height, 0.01));
  const padding = Math.max(1, finite(paddingRatio, 1.8));
  const zoom = clampRegionZoom(Math.min(1 / (safeW * padding), 1 / (safeH * padding)));
  const centerX = clamp01(box.x + box.width / 2);
  const centerY = clamp01(box.y + box.height / 2);
  const pan = clampRegionPan(
    {
      x: (0.5 - centerX) * Math.max(0, finite(size.width, 0)) * zoom,
      y: (0.5 - centerY) * Math.max(0, finite(size.height, 0)) * zoom,
    },
    size,
    zoom,
  );
  return { zoom, pan };
}
