import type { RoadVideo } from './road-window.ts';
export interface AnalysisVideo extends RoadVideo {
  id?: string;
  fingerprint?: string;
}
export interface EvidenceWindow {
  before: number;
  after: number;
}
// The development comparison retained the original window as the default.
// Wider policies remain explicit options, shared across all cases in a trial.
export const DEFAULT_EVIDENCE_WINDOW: Readonly<EvidenceWindow> = {
  before: 6,
  after: 8,
};
export function evidenceWindow(
  eventTime: string,
  videos: readonly AnalysisVideo[],
  window: Readonly<EvidenceWindow> = DEFAULT_EVIDENCE_WINDOW,
) {
  const event = Date.parse(eventTime);
  if (!Number.isFinite(event)) throw new Error('候选窗口事件时间无效。');
  if (
    ![window.before, window.after].every(
      (n) => Number.isInteger(n) && n >= 0 && n <= 60,
    )
  )
    throw new Error('候选窗口必须为 0 到 60 秒的整数。');
  return Array.from(
    { length: window.before + window.after + 1 },
    (_, index) => index - window.before,
  ).flatMap((relativeSeconds) => {
    const time = event + relativeSeconds * 1000;
    const matches = videos.filter(
      (video) =>
        time >= Date.parse(video.startTime) &&
        time < Date.parse(video.startTime) + video.durationSeconds * 1000,
    );
    return matches.length === 1
      ? [
          {
            video: matches[0],
            relativeSeconds,
            offsetSeconds: (time - Date.parse(matches[0].startTime)) / 1000,
          },
        ]
      : [];
  });
}
