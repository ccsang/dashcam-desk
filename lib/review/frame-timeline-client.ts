export type FrameTimelineSegment = { id: string; fingerprint?: string };

const timelineFrameCache = new Map<string, number[]>();

function frameCacheKey(segment: FrameTimelineSegment) {
  return `${segment.id}:${segment.fingerprint ?? ''}`;
}

export function getCachedVideoFrameOffsets(segment: FrameTimelineSegment): number[] | undefined {
  return timelineFrameCache.get(frameCacheKey(segment));
}

export function storeVideoFrameOffsets(segment: FrameTimelineSegment, offsets: number[]) {
  const key = frameCacheKey(segment);
  timelineFrameCache.delete(key);
  if (timelineFrameCache.size >= 32) timelineFrameCache.delete(timelineFrameCache.keys().next().value!);
  timelineFrameCache.set(key, offsets);
}

/** Fetch and cache the source video's real presentation timestamps in seconds. */
export async function loadVideoFrameOffsets(
  segment: FrameTimelineSegment,
  signal?: AbortSignal,
): Promise<number[]> {
  const cached = getCachedVideoFrameOffsets(segment);
  if (cached) return cached;
  const response = await fetch('/api/local/frame-timeline', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ videoId: segment.id }),
    signal,
  });
  const data = (await response.json()) as { offsets?: number[]; error?: { message?: string } };
  if (!response.ok || !data.offsets?.length) {
    throw new Error(data.error?.message || '无法读取原片帧时间');
  }
  storeVideoFrameOffsets(segment, data.offsets);
  return data.offsets;
}
