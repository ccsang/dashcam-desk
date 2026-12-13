/** Saved camera-clock boundaries within a continuous, retained submission video. */
export interface VideoClockSegment {
  offsetSeconds: number;
  startTime: string;
}
export interface VideoTimeline {
  startTime: string;
  clockSegments?: VideoClockSegment[];
}
export function parseVideoClockSegments(
  value: unknown,
  durationSeconds: number,
): VideoClockSegment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > 128)
    throw Error('保留视频的时间对应关系无效。');
  let previous = -1;
  return value.map((segment, i) => {
    if (
      !segment ||
      typeof segment !== 'object' ||
      !Number.isFinite(segment.offsetSeconds) ||
      segment.offsetSeconds < 0 ||
      segment.offsetSeconds >= durationSeconds ||
      segment.offsetSeconds <= previous ||
      (i === 0 && segment.offsetSeconds !== 0) ||
      typeof segment.startTime !== 'string' ||
      !Number.isFinite(Date.parse(segment.startTime))
    )
      throw Error('保留视频的时间对应关系无效。');
    previous = segment.offsetSeconds;
    return {
      offsetSeconds: segment.offsetSeconds,
      startTime: segment.startTime,
    };
  });
}
export function videoTimeAt(
  video: VideoTimeline,
  offsetSeconds: number,
  end = false,
): string {
  const segment = video.clockSegments?.findLast((segment) =>
    end
      ? segment.offsetSeconds < offsetSeconds
      : segment.offsetSeconds <= offsetSeconds,
  );
  return new Date(
    Date.parse(segment?.startTime ?? video.startTime) +
      (offsetSeconds - (segment?.offsetSeconds ?? 0)) * 1000,
  ).toISOString();
}
export function videoOffsetAt(
  video: VideoTimeline,
  durationSeconds: number,
  time: string,
): number | null {
  const segments = video.clockSegments ?? [
    { offsetSeconds: 0, startTime: video.startTime },
  ];
  for (const [i, segment] of segments.entries()) {
    const offset =
      segment.offsetSeconds +
      (Date.parse(time) - Date.parse(segment.startTime)) / 1000;
    if (
      offset >= segment.offsetSeconds &&
      offset < (segments[i + 1]?.offsetSeconds ?? durationSeconds)
    )
      return offset;
  }
  return null;
}
