'use client';
import type { ReviewPlayer } from '../lib/review/player';
import * as React from 'react';
import type {TargetTrack} from '../lib/recognition/target-track';

/** Draw in the video's contained image area, excluding letterboxing and controls. */
export function TargetTrackOverlay({videoRef, track, sourceKey}: {
  videoRef: React.RefObject<ReviewPlayer | null>;
  track: TargetTrack;
  sourceKey: string;
}) {
  const [view, setView] = React.useState<{box?: React.CSSProperties; tracked: boolean; recovered?: boolean} | null>(null);
  React.useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let animation = 0;
    const draw = () => {
      if (!video.videoWidth || !video.videoHeight) {setView(null); return;}
      const sample = track.samples.reduce<typeof track.samples[number] | undefined>((best, s) =>
        !best || Math.abs(s.seconds - video.currentTime) < Math.abs(best.seconds - video.currentTime) ? s : best, undefined);
      if (!sample || Math.abs(sample.seconds - video.currentTime) > .12 || sample.state === 'uncertain' || !sample.box) {
        setView({tracked: false}); return;
      }
      const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
      const width = video.videoWidth * scale, height = video.videoHeight * scale, b = sample.box;
      setView({tracked: true, recovered: !!sample.segment, box: {left: (video.clientWidth - width) / 2 + b.x * width,
        top: (video.clientHeight - height) / 2 + b.y * height, width: b.width * width, height: b.height * height}});
    };
    const tick = () => {draw(); if (!video.paused && !video.ended) animation = requestAnimationFrame(tick);};
    const play = () => {cancelAnimationFrame(animation); tick();};
    const events = ['loadedmetadata', 'seeked', 'timeupdate', 'pause', 'emptied'] as const;
    events.forEach(event => video.addEventListener(event, draw));
    video.addEventListener('play', play);
    const observer = new ResizeObserver(draw);
    const element = video.closest('video');
    if (element) observer.observe(element);
    draw(); if (!video.paused) play();
    return () => {cancelAnimationFrame(animation); observer.disconnect(); events.forEach(event => video.removeEventListener(event, draw)); video.removeEventListener('play', play);};
  }, [videoRef, track, sourceKey]);
  return <div className="pointer-events-none absolute inset-0" aria-hidden="true">
    {view?.box ? <div className="absolute rounded-sm border-2 border-emerald-400" style={view.box}/> : null}
    {view ? <span className={`absolute left-3 top-3 rounded bg-black/75 px-2 py-1 text-xs ${view.tracked ? 'text-emerald-300' : 'text-amber-300'}`}>
      {view.tracked ? (view.recovered ? '遮挡后重新找到目标 · 待核验' : '目标局部关联 · 待核验') : '此时刻未建立目标关联'}
    </span> : null}
  </div>;
}
