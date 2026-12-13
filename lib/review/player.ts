/** Review controls share the same clock and media events in both playback modes. */
export type ReviewPlayer = Pick<HTMLVideoElement,
  'currentTime' | 'duration' | 'readyState' | 'seeking' | 'paused' | 'ended' |
  'error' | 'muted' | 'controls' | 'videoWidth' | 'videoHeight' |
  'clientWidth' | 'clientHeight' | 'closest' | 'play' | 'pause' | 'dispatchEvent'
> & Partial<Pick<HTMLVideoElement, 'requestVideoFrameCallback' | 'cancelVideoFrameCallback'>> & {
  readonly canSeekBeforeMetadata?: boolean;
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListener): void;
  pauseForFrame?(readPresentedTime?: boolean): Promise<number | null>;
};

export function pauseReviewFrame(video: ReviewPlayer): number | null | Promise<number | null> {
  if (video.pauseForFrame) return video.pauseForFrame(true);
  video.pause();
  return video.currentTime;
}
