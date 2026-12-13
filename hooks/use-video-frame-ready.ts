'use client';
import * as React from 'react';
import type { ReviewPlayer } from '../lib/review/player';

export function useVideoFrameReady(
  videoRef: React.RefObject<ReviewPlayer | null>,
  sourceKey: string,
) {
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    const video = videoRef.current;
    const update = () =>
      setReady(
        Boolean(
          video && video.readyState >= 2 && !video.seeking && !video.error,
        ),
      );
    const events = [
      'loadeddata',
      'canplay',
      'seeking',
      'seeked',
      'emptied',
      'error',
    ];
    update();
    events.forEach((event) => video?.addEventListener(event, update));
    return () =>
      events.forEach((event) => video?.removeEventListener(event, update));
  }, [videoRef, sourceKey]);
  return ready;
}
