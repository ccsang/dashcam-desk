'use client';

import * as React from 'react';
import { Maximize, Pause, Play } from 'lucide-react';
import { Button } from './ui/button';

function timecode(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const tenths = Math.floor(seconds * 10) % 600;
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(tenths / 10)).padStart(2, '0')}.${tenths % 10}`;
}

export function ExportedVideo({ src, onLoaded, onPlay, onError }: {
  src: string;
  onLoaded: () => void;
  onPlay: () => void;
  onError: () => void;
}) {
  const video = React.useRef<HTMLVideoElement>(null);
  const still = React.useRef<HTMLCanvasElement>(null);
  const [stillReady, setStillReady] = React.useState(false);
  const [duration, setDuration] = React.useState(0);
  const [seconds, setSeconds] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const [controlError, setControlError] = React.useState('');

  function captureDisplayedFrame(player: HTMLVideoElement) {
    const canvas = still.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || player.readyState < 2 || !player.videoWidth || !player.videoHeight) return;
    const scale = Math.min(1, 1600 / Math.max(player.videoWidth, player.videoHeight));
    canvas.width = Math.round(player.videoWidth * scale);
    canvas.height = Math.round(player.videoHeight * scale);
    try {
      context.drawImage(player, 0, 0, canvas.width, canvas.height);
      setStillReady(true);
    } catch {
      setStillReady(false);
    }
  }

  return <>
    <div className="mygo-export-stage">
      {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- Evidence exports contain no caption track. */}
      <video ref={video} className="mygo-export-video" src={src} preload="auto" playsInline
        aria-label="实际导出的视频"
        onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onLoadedData={event => { captureDisplayedFrame(event.currentTarget); onLoaded(); }}
        onError={() => { setStillReady(false); onError(); }}
        onPlay={() => { setPlaying(true); onPlay(); }}
        onPause={event => { setPlaying(false); captureDisplayedFrame(event.currentTarget); }}
        onEnded={event => { setPlaying(false); captureDisplayedFrame(event.currentTarget); }}
        onTimeUpdate={event => setSeconds(event.currentTarget.currentTime)}
        onSeeked={event => { setSeconds(event.currentTarget.currentTime); if (event.currentTarget.paused) captureDisplayedFrame(event.currentTarget); }} />
      {/* WKWebView may leave a paused video layer blank until the first playback. */}
      <canvas ref={still} className="mygo-export-still" aria-hidden="true" hidden={!stillReady || playing} />
    </div>
    <fieldset className="mygo-export-playback" aria-label="成品播放">
      <Button size="icon-sm" variant="ghost" aria-label={playing ? '暂停成品' : '播放成品'} disabled={!duration}
        onClick={() => {
          const player = video.current;
          if (!player) return;
          setControlError('');
          if (player.paused) void player.play().catch(() => setControlError('成品无法播放。'));
          else player.pause();
        }}>{playing ? <Pause /> : <Play />}</Button>
      <input type="range" aria-label="成品时间轴" aria-valuetext={`${timecode(seconds)} / ${timecode(duration)}`}
        min={0} max={duration || 1} step={0.01} value={Math.min(seconds, duration)} disabled={!duration}
        onChange={event => { if (video.current) { video.current.currentTime = event.currentTarget.valueAsNumber; setSeconds(event.currentTarget.valueAsNumber); } }} />
      <span className="tabular-nums">{timecode(seconds)} / {timecode(duration)}</span>
      <Button size="icon-sm" variant="ghost" aria-label="全屏播放成品" disabled={!duration}
        onClick={() => void video.current?.requestFullscreen().catch(() => setControlError('无法进入全屏。'))}><Maximize /></Button>
    </fieldset>
    {controlError ? <p role="alert" className="text-xs text-destructive">{controlError}</p> : null}
  </>;
}
