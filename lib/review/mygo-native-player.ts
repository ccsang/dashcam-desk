import type { ReviewPlayer } from './player';

type NativeLayout = {
  x: number; y: number; width: number; height: number;
  videoX: number; videoY: number; videoWidth: number; videoHeight: number;
  visible: boolean;
};
type Commands = { seek?: {seconds: number; id: number}; play?: boolean; muted?: boolean; layout?: NativeLayout; readFrame?: boolean };
type NativeState = {
  session: number; version: number; seekId: number;
  seconds: number; duration: number; width: number; height: number;
  ready: boolean; frame: boolean; failed: boolean; seeking: boolean;
  advancing: boolean; ended: boolean; visible: boolean;
  presentedSeconds?: number;
};
type FrameRead = { presented: boolean; resolve: (seconds: number | null) => void };
export type NativeReviewBridge = {
  open(request: Commands & {session: number; videoId: string; fingerprint: string}): Promise<NativeState>;
  update(request: Commands & {session: number}): Promise<NativeState>;
  onState(handler: (state: NativeState) => void): () => void;
  close(session: number): Promise<void>;
};

let lastSession = 0;
const playbackOverlays = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],dialog[open]';

function nativeLayout(video: HTMLVideoElement): NativeLayout {
  const rect = video.getBoundingClientRect();
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(window.innerWidth, rect.right);
  let bottom = Math.min(window.innerHeight, rect.bottom);
  for (let parent = video.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const bounds = parent.getBoundingClientRect();
    if (style.overflowX !== 'visible') {
      left = Math.max(left, bounds.left + parent.clientLeft);
      right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth);
    }
    if (style.overflowY !== 'visible') {
      top = Math.max(top, bounds.top + parent.clientTop);
      bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight);
    }
  }
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  const coveringUI = [...document.querySelectorAll(playbackOverlays)]
    .some(element => {
      const overlay = element.getBoundingClientRect();
      return overlay.width > 0 && overlay.height > 0 &&
        (element.getAttribute('aria-modal') === 'true' ||
          (overlay.left < right && overlay.right > left && overlay.top < bottom && overlay.bottom > top));
    });
  return {
    x: left, y: top, width, height, videoX: rect.left - left, videoY: rect.top - top,
    videoWidth: rect.width, videoHeight: rect.height,
    visible: width > 0 && height > 0 && !document.hidden && !document.fullscreenElement && !coveringUI &&
      !video.closest('[data-review-video-viewport]')?.querySelector('[data-selected-evidence-frame]'),
  };
}

/** Presents AVPlayer through the review controls, with the HTML video as its fallback. */
export class MyGoReviewPlayer implements ReviewPlayer {
  private readonly session = lastSession = Math.max(lastSession + 1, Date.now() * 1000);
  private mode: 'native' | 'web' | 'closed' = 'native';
  private opened = false;
  private updating = false;
  private scheduled = false;
  private watchdog = 0;
  private pending: Commands = {};
  private state?: NativeState;
  private nativePosition?: number;
  private target?: number;
  private seekRevision = 0;
  private wantsPlay = false;
  private silence = false;
  private fallbackPosition?: number;
  private frameReads: FrameRead[] = [];
  private layout?: NativeLayout;
  private readonly stopWatchingLayout: () => void;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly stream: string,
    private readonly bridge: NativeReviewBridge,
    videoId: string,
    fingerprint: string,
  ) {
    this.video.dataset.reviewPlayer = 'native-loading';
    this.unsubscribe = bridge.onState(state => this.acceptState(state));
    this.stopWatchingLayout = this.watchLayout();
    this.armWatchdog();
    queueMicrotask(() => void this.open(videoId, fingerprint));
  }

  private async open(videoId: string, fingerprint: string) {
    if (this.mode !== 'native') return;
    this.syncLayout();
    const initial = this.pending;
    this.pending = {};
    try {
      const state = await this.bridge.open({...initial, session: this.session, videoId, fingerprint});
      if (this.mode !== 'native') return;
      this.opened = true;
      this.acceptState(state);
      if (this.mode === 'native' && !this.wantsPlay && state.advancing) {
        this.pending.play = false;
      }
      if (Object.keys(this.pending).length || this.frameReads.length) this.scheduleUpdate();
    } catch {
      this.useWebPlayback();
    }
  }

  get canSeekBeforeMetadata() { return this.mode === 'native'; }
  get currentTime() { return this.mode === 'native' ? this.target ?? this.nativePosition ?? 0 : this.fallbackPosition ?? this.video.currentTime; }
  set currentTime(seconds: number) {
    if (this.mode !== 'native') {
      if (this.fallbackPosition !== undefined && this.video.readyState === 0) this.fallbackPosition = seconds;
      else this.video.currentTime = seconds;
      return;
    }
    this.target = seconds;
    this.pending.seek = {seconds, id: ++this.seekRevision};
    this.emit('seeking');
    this.armWatchdog();
    this.scheduleUpdate();
  }

  get duration() { return this.mode === 'native' ? this.state?.duration || NaN : this.video.duration; }
  get readyState() { return this.mode === 'native' ? this.state?.ready ? (this.state.frame ? 2 : 1) : 0 : this.video.readyState; }
  get paused() { return this.mode === 'native' ? !this.wantsPlay : this.video.paused; }
  get seeking() { return this.mode === 'native' ? this.target !== undefined || !!this.state?.seeking : this.video.seeking; }
  get ended() { return this.mode === 'native' ? !!this.state?.ended && !this.seeking : this.video.ended; }
  get error() { return this.mode === 'native' ? null : this.video.error; }
  get videoWidth() { return this.mode === 'native' ? this.state?.width ?? 0 : this.video.videoWidth; }
  get videoHeight() { return this.mode === 'native' ? this.state?.height ?? 0 : this.video.videoHeight; }
  get clientWidth() { return this.video.clientWidth; }
  get clientHeight() { return this.video.clientHeight; }
  get controls() { return this.video.controls; }
  set controls(value: boolean) { this.video.controls = value; }
  get muted() { return this.mode === 'native' ? this.silence : this.video.muted; }
  set muted(value: boolean) {
    if (this.mode !== 'native') {
      this.video.muted = value;
      return;
    }
    this.silence = value;
    this.pending.muted = value;
    this.emit('volumechange');
    this.scheduleUpdate();
  }

  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions) {
    this.video.addEventListener(type, listener, options);
  }
  removeEventListener(type: string, listener: EventListener) { this.video.removeEventListener(type, listener); }
  dispatchEvent(event: Event) { return this.video.dispatchEvent(event); }
  closest(selector: string) { return this.video.closest(selector); }

  play() {
    if (this.mode !== 'native') return this.video.play();
    if (!this.wantsPlay) {
      if (this.ended) this.currentTime = 0;
      this.wantsPlay = true;
      this.pending.play = true;
      this.emit('play');
      this.armWatchdog();
      this.scheduleUpdate();
    }
    return Promise.resolve();
  }

  pause() {
    if (this.mode !== 'native') {
      this.video.pause();
      return;
    }
    this.requestPause();
    this.scheduleUpdate();
  }

  private requestPause() {
    if (!this.wantsPlay) return;
    this.wantsPlay = false;
    this.pending.play = false;
    this.emit('pause');
  }

  pauseForFrame(readPresentedTime = false) {
    if (this.mode === 'web') {
      this.video.pause();
      return Promise.resolve(this.video.currentTime);
    }
    if (this.mode !== 'native' || !this.opened || this.seeking) return Promise.resolve(null);
    if (!readPresentedTime && this.state?.ready && this.state.frame && !this.wantsPlay && !this.state.advancing &&
        !this.updating && this.pending.play === undefined) return Promise.resolve(this.state.seconds);
    this.requestPause();
    return new Promise<number | null>(resolve => {
      this.frameReads.push({presented: readPresentedTime, resolve});
      this.scheduleUpdate();
    });
  }

  useWebPlayback() {
    if (this.mode !== 'native') return;
    const resume = this.wantsPlay;
    const position = this.target ?? this.nativePosition;
    this.stopNative();
    this.mode = 'web';
    this.video.dataset.reviewPlayer = 'web';
    this.fallbackPosition = position;
    this.video.muted = this.silence;
    if (position !== undefined) {
      this.video.addEventListener('loadedmetadata', () => {
        this.video.currentTime = Math.min(this.fallbackPosition ?? 0, this.video.duration);
        this.fallbackPosition = undefined;
      }, {once: true});
    }
    this.emit('emptied');
    this.video.src = this.stream;
    if (resume) void this.video.play().catch(() => {});
  }

  close() {
    if (this.mode === 'native') this.stopNative();
    this.mode = 'closed';
    this.video.pause();
  }

  private stopNative() {
    clearTimeout(this.watchdog);
    this.unsubscribe();
    this.stopWatchingLayout();
    delete this.video.dataset.nativeVisible;
    this.frameReads.splice(0).forEach(read => read.resolve(null));
    void this.bridge.close(this.session).catch(() => {});
  }

  private emit(type: string) { this.dispatchEvent(new Event(type)); }

  private armWatchdog() {
    clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.useWebPlayback(), 7000);
  }

  syncLayout() {
    if (this.mode !== 'native') return;
    const layout = nativeLayout(this.video);
    const previous = this.layout;
    if (previous && (Object.keys(layout) as (keyof NativeLayout)[]).every(key => layout[key] === previous[key])) return;
    this.layout = layout;
    this.pending.layout = layout;
    this.scheduleUpdate();
  }

  private watchLayout() {
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => {frame = 0; this.syncLayout();});
    };
    const resize = new ResizeObserver(() => this.syncLayout());
    resize.observe(this.video);
    const stage = this.video.closest('[data-review-video-viewport]');
    if (stage) resize.observe(stage);
    const overlays = new MutationObserver(records => {
      const isOverlay = (node: Node) => node instanceof Element &&
        (node.matches(playbackOverlays) || node.querySelector(playbackOverlays));
      if (records.some(record => record.type === 'attributes'
        ? isOverlay(record.target) || record.target.contains(this.video)
        : [...record.addedNodes, ...record.removedNodes].some(isOverlay))) schedule();
    });
    overlays.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'open', 'data-open', 'aria-hidden', 'role'],
    });
    const visibility = () => this.syncLayout();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      overlays.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }

  private scheduleUpdate() {
    if (this.mode !== 'native' || !this.opened || this.updating || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {this.scheduled = false; void this.flush();});
  }

  private async flush() {
    if (this.mode !== 'native' || this.updating || (!Object.keys(this.pending).length && !this.frameReads.length)) return;
    this.updating = true;
    const commands = this.pending;
    this.pending = {};
    const revision = this.seekRevision;
    const reads = this.frameReads.splice(0);
    let frameState: NativeState | undefined;
    try {
      const readFrame = reads.some(read => read.presented);
      const next = await this.bridge.update({...commands, session: this.session, ...(readFrame && {readFrame})});
      this.acceptState(next);
      if (this.mode === 'native' && next.ready && next.frame && !next.seeking && !this.seeking &&
          !this.wantsPlay && !next.advancing && revision === this.seekRevision) {
        frameState = next;
      }
    } catch {
      this.useWebPlayback();
    } finally {
      this.updating = false;
      for (const {presented, resolve} of reads) {
        resolve((presented ? frameState?.presentedSeconds : frameState?.seconds) ?? null);
      }
      if (Object.keys(this.pending).length || this.frameReads.length) this.scheduleUpdate();
    }
  }

  private acceptState(next: NativeState) {
    if (this.mode !== 'native' || next.session !== this.session || next.version <= (this.state?.version ?? 0)) return;
    if (next.failed) {
      this.useWebPlayback();
      return;
    }
    const previous = this.state;
    const previousPosition = this.nativePosition;
    this.state = next;
    // An unready AVPlayerItem can report zero while the active source is failing.
    if (next.ready && !next.seeking) this.nativePosition = next.seconds;
    if (next.frame) this.video.dataset.reviewPlayer = 'native';
    this.video.dataset.nativeVisible = String(next.visible);
    if (next.ready && !previous?.ready) this.emit('loadedmetadata');
    const settled = this.target !== undefined && next.ready && next.seekId === this.seekRevision && !next.seeking;
    if (settled) {
      this.target = undefined;
      this.emit('seeked');
    }
    if (next.ready && next.frame && !this.seeking) {
      if (!previous?.ready || !previous.frame || previous.seeking || settled) this.emit('loadeddata');
      if (!this.wantsPlay || next.advancing || next.ended) clearTimeout(this.watchdog);
    }
    if (this.wantsPlay && next.advancing && !previous?.advancing) this.emit('playing');
    if (previous?.advancing && !next.advancing && this.wantsPlay && !next.ended && !this.seeking) this.armWatchdog();
    if (this.nativePosition !== previousPosition || settled) this.emit('timeupdate');
    if (next.ended && !previous?.ended && !this.seeking) {
      this.wantsPlay = false;
      this.emit('ended');
    }
  }
}
