export type PlaybackIntentMode = 'autoplay' | 'autoplayed' | 'user-paused' | 'preview';

export interface ReviewPlaybackIntent {
  visit: number;
  videoId: string;
  fingerprint: string;
  mode: PlaybackIntentMode;
  initialSeekDone: boolean;
}

/** Build the playback intent for a freshly entered review visit or clip switch. */
export function createPlaybackIntent(
  visit: number,
  videoId: string,
  fingerprint: string,
  wantAutoplay: boolean,
): ReviewPlaybackIntent {
  return {
    visit,
    videoId,
    fingerprint,
    mode: wantAutoplay ? 'autoplay' : 'user-paused',
    initialSeekDone: false,
  };
}

/** Record an explicit user pause, scrub, or frame step so late callbacks never resume playback. */
export function markUserPaused(
  intent: ReviewPlaybackIntent | null,
  visit: number,
): ReviewPlaybackIntent | null {
  if (!intent || intent.visit !== visit) return intent;
  if (intent.mode === 'user-paused') return intent;
  return { ...intent, mode: 'user-paused' };
}

/** Record entry into still evidence preview so late playback readiness never closes the frame. */
export function markPreviewEntered(
  intent: ReviewPlaybackIntent | null,
  visit: number,
): ReviewPlaybackIntent | null {
  if (!intent || intent.visit !== visit) return intent;
  if (intent.mode === 'preview') return intent;
  return { ...intent, mode: 'preview' };
}

/** Decide whether initial timeline seek should run once for the mounted video in this visit. */
export function shouldApplyInitialSeek(
  intent: ReviewPlaybackIntent | null,
  visit: number,
  videoId: string,
  fingerprint: string,
  hasManualSeek: boolean,
): boolean {
  if (!intent || hasManualSeek) return false;
  if (intent.visit !== visit) return false;
  if (intent.videoId !== videoId || intent.fingerprint !== fingerprint) return false;
  if (intent.initialSeekDone) return false;
  if (intent.mode === 'user-paused' || intent.mode === 'preview') return false;
  return true;
}

/** Decide whether automatic playback should start for the active visit and mounted clip. */
export function shouldTriggerAutoPlay(
  intent: ReviewPlaybackIntent | null,
  visit: number,
  videoId: string,
  fingerprint: string,
  workspaceTab: string,
  hasPreview: boolean,
): boolean {
  if (!intent) return false;
  if (workspaceTab !== 'review' || hasPreview) return false;
  if (intent.visit !== visit) return false;
  if (intent.videoId !== videoId || intent.fingerprint !== fingerprint) return false;
  return intent.mode === 'autoplay';
}
