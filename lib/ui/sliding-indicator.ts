export type RectLike = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type ContainerBox = {
  left: number;
  top: number;
  clientLeft: number;
  clientTop: number;
  scrollLeft: number;
  scrollTop: number;
};

export type IndicatorGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type IndicatorSyncKind = 'initial' | 'selection-change' | 'layout-sync';

function roundMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Measures an active target's box relative to its scroll/padding container.
 */
export function measureIndicatorGeometry(
  target: RectLike,
  container: ContainerBox,
): IndicatorGeometry | null {
  const values = [
    target.left,
    target.top,
    target.width,
    target.height,
    container.left,
    container.top,
    container.clientLeft,
    container.clientTop,
    container.scrollLeft,
    container.scrollTop,
  ];
  if (!values.every(Number.isFinite)) return null;
  if (target.width <= 0 || target.height <= 0) return null;

  return {
    x: roundMetric(
      target.left - container.left - container.clientLeft + container.scrollLeft,
    ),
    y: roundMetric(
      target.top - container.top - container.clientTop + container.scrollTop,
    ),
    width: roundMetric(target.width),
    height: roundMetric(target.height),
  };
}

/**
 * Animates only when selection changes under reduced-motion=no-preference and geometry moved.
 */
export function shouldAnimateIndicator(
  kind: IndicatorSyncKind,
  reducedMotion: boolean,
  previous: IndicatorGeometry | null,
  next: IndicatorGeometry | null,
): boolean {
  if (kind !== 'selection-change' || reducedMotion || !previous || !next) {
    return false;
  }
  return (
    Math.abs(previous.x - next.x) > 0.5 ||
    Math.abs(previous.y - next.y) > 0.5 ||
    Math.abs(previous.width - next.width) > 0.5 ||
    Math.abs(previous.height - next.height) > 0.5
  );
}
