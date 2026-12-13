import { videoTimeAt, type VideoClockSegment } from '../media/video-timeline.ts';
export const evidenceRoles = ['before', 'during', 'after'] as const;
export type EvidenceRole = (typeof evidenceRoles)[number];
export interface EvidenceSelection {
  role: EvidenceRole;
  videoId: string;
  sourceFingerprint: string;
  offsetSeconds: number;
  manualConfirmed: boolean;
  plateReadable: boolean;
}
export interface EvidenceVideo {
  clockSegments?: VideoClockSegment[];
  id: string;
  fingerprint: string;
  startTime: string;
  durationSeconds: number;
}

/** Relative playback time only. Keep report dates tied to the original source clock. */
function evidencePlaybackStarts(videos: readonly EvidenceVideo[]) {
  const ordered = [
    ...new Map(videos.map((video) => [video.id, video])).values(),
  ].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  const starts = new Map<string, number>();
  let elapsed = 0;
  for (let i = 0; i < ordered.length; i++) {
    const video = ordered[i];
    if (i) {
      const previous = ordered[i - 1];
      const clockDelta =
        Date.parse(video.startTime) - Date.parse(previous.startTime);
      // contextChain and the exporter accept up to one second of filename-clock
      // rounding at a boundary. Playback concatenates those verified neighbors.
      elapsed +=
        Math.abs(clockDelta - previous.durationSeconds * 1000) <= 1000
          ? Math.round(previous.durationSeconds * 1_000_000)
          : clockDelta * 1000;
    }
    starts.set(
      video.id,
      Number.isFinite(Date.parse(video.startTime)) ? elapsed : NaN,
    );
  }
  return starts;
}

export function evidenceSpacing(
  selections: readonly EvidenceSelection[],
  videos: readonly EvidenceVideo[],
) {
  const starts = evidencePlaybackStarts(videos);
  const times = evidenceRoles.map((role) => {
    const frame = selections.find((item) => item.role === role);
    const start = frame ? starts.get(frame.videoId) : undefined;
    return frame && start !== undefined
      ? start + Math.round(frame.offsetSeconds * 1_000_000)
      : NaN;
  });
  if (times.some((time) => !Number.isFinite(time))) return null;
  return {
    beforeDuringSeconds: (times[1] - times[0]) / 1_000_000,
    duringAfterSeconds: (times[2] - times[1]) / 1_000_000,
  };
}

export function replaceEvidenceFrame(
  selections: readonly EvidenceSelection[],
  videos: readonly EvidenceVideo[],
  role: EvidenceRole,
  videoId: string,
  offset: number,
): EvidenceSelection[] | null {
  const video = videos.find((item) => item.id === videoId);
  if (
    !video ||
    !Number.isFinite(offset) ||
    offset < 0 ||
    offset >= video.durationSeconds
  )
    return null;
  // Preserve microsecond precision so exact PTS values never round up onto the next frame.
  const rounded = Math.round(offset * 1_000_000) / 1_000_000;
  const offsetSeconds = rounded < video.durationSeconds ? rounded : offset;
  return evidenceRoles.flatMap((item) =>
    item === role
      ? [
          {
            role,
            videoId,
            sourceFingerprint: video.fingerprint,
            offsetSeconds,
            manualConfirmed: false,
            plateReadable: false,
          },
        ]
      : selections.filter((frame) => frame.role === item),
  );
}

/** Selecting the clearest frame changes a label, never a source frame or its confirmation. */
export function selectReadableEvidenceFrame(
  selections: readonly EvidenceSelection[],
  role: EvidenceRole,
): EvidenceSelection[] {
  if (!selections.some((frame) => frame.role === role)) return [...selections];
  return selections.map((frame) => ({...frame, plateReadable: frame.role === role}));
}

/** Never clamp to the edge: a missing neighboring clip is a missing frame. */
export function suggestEvidence(
  eventTime: string,
  videos: readonly EvidenceVideo[],
): EvidenceSelection[] {
  const eventMs = Date.parse(eventTime);
  return evidenceRoles.flatMap((role, index) => {
    const target = eventMs + [-3, 0, 4][index] * 1000;
    const video = videos.find(
      (item) =>
        target >= Date.parse(item.startTime) &&
        target < Date.parse(item.startTime) + item.durationSeconds * 1000,
    );
    return video
      ? [
          {
            role,
            videoId: video.id,
            sourceFingerprint: video.fingerprint,
            offsetSeconds:
              Math.round(target - Date.parse(video.startTime)) / 1000,
            manualConfirmed: false,
            plateReadable: false,
          },
        ]
      : [];
  });
}

export function validateEvidence(
  selections: readonly EvidenceSelection[],
  videos: readonly EvidenceVideo[],
  requireConfirmation = true,
  requireReadablePlate = true,
  allowIncomplete = false,
): string | null {
  if (
    (allowIncomplete ? selections.length > 3 : selections.length !== 3) ||
    new Set(selections.map((item) => item.role)).size !== selections.length ||
    selections.some((item) => !evidenceRoles.includes(item.role))
  )
    return '请选择前、中、后三张不同的证据图。';
  const starts = evidencePlaybackStarts(videos);
  let previous = -Infinity;
  let previousRole: EvidenceRole = 'before';
  const labels = { before: '事发前', during: '关键画面', after: '事发后' };
  for (const role of evidenceRoles) {
    const frame = selections.find((item) => item.role === role);
    if (!frame && allowIncomplete) continue;
    const video = videos.find((item) => item.id === frame?.videoId);
    if (
      !frame ||
      !video ||
      !Number.isFinite(video.durationSeconds) ||
      video.durationSeconds <= 0 ||
      !Number.isFinite(frame.offsetSeconds) ||
      frame.offsetSeconds < 0 ||
      frame.offsetSeconds >= video.durationSeconds
    )
      return '证据图超出源视频范围，请重新选择。';
    if (frame.sourceFingerprint !== video.fingerprint)
      return '证据图源视频已变化，请重新选图。';
    const time =
      (starts.get(video.id) ?? NaN) +
      Math.round(frame.offsetSeconds * 1_000_000);
    if (!Number.isFinite(time)) return '证据图源视频时间无效，请重新载入素材。';
    const spacing = (time - previous) / 1_000_000;
    if (spacing <= 0)
      return spacing < 0
        ? `${labels[role]}比${labels[previousRole]}早 ${Math.abs(spacing).toFixed(3)} 秒，请按前、中、后重新选择。`
        : `${labels[previousRole]}与${labels[role]}相隔 0 秒，请选择不同画面。`;
    if (requireConfirmation && !frame.manualConfirmed)
      return '请逐张确认三张证据图。';
    previous = time;
    previousRole = role;
  }
  if (
    requireConfirmation &&
    requireReadablePlate &&
    !selections.some((item) => item.plateReadable)
  )
    return '请确认至少一张证据图中的车牌肉眼可辨。';
  return null;
}

/** Report the user's selected event, independently of when the camera photo was taken. */
export function evidenceTiming(
  selections: readonly EvidenceSelection[],
  videos: readonly EvidenceVideo[],
) {
  if (validateEvidence(selections, videos, false)) return null;
  const times = evidenceRoles.map((role) => {
    const frame = selections.find((item) => item.role === role)!;
    const video = videos.find((item) => item.id === frame.videoId)!;
    return {
      ...frame,
      time: videoTimeAt(video, frame.offsetSeconds),
    };
  });
  return {
    eventTime: times[1].time,
    startTime: times[0].time,
    endTime: times[2].time,
    videoId: times[1].videoId,
    offsetSeconds: times[1].offsetSeconds,
  };
}
