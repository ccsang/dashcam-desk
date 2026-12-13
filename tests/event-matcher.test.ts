import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  GeoPoint,
  PhotoMediaFile,
  VideoMediaFile,
} from '../lib/media/types.ts';
import { matchEventPhotoToVideos } from '../lib/matcher/event-matcher.ts';

const baseTime = Date.parse('2026-09-04T04:00:00.000Z');

function photo(overrides: Partial<PhotoMediaFile> = {}): PhotoMediaFile {
  return {
    id: 'photo',
    kind: 'photo',
    path: '/photos/event.jpg',
    name: 'event.jpg',
    relativePath: 'photos/event.jpg',
    size: 100,
    mtimeMs: baseTime,
    capturedAt: new Date(baseTime),
    timestampSource: 'exif',
    gps: null,
    durationMs: null,
    ...overrides,
  };
}

function video(
  id: string,
  startOffsetMs: number,
  durationMs: number,
  gps: GeoPoint | null = null,
): VideoMediaFile {
  return {
    id,
    kind: 'video',
    path: `/videos/${id}.mp4`,
    name: `${id}.mp4`,
    relativePath: `videos/${id}.mp4`,
    size: 1000,
    mtimeMs: baseTime + startOffsetMs,
    capturedAt: new Date(baseTime + startOffsetMs),
    timestampSource: 'filename',
    gps,
    durationMs,
  };
}

void test('a containing video outranks a temporally closer non-containing video', () => {
  const event = photo({ capturedAt: new Date(baseTime + 120_000) });
  const containing = video('containing', 0, 180_000);
  const oneSecondAway = video('near', 119_000, 0);

  const match = matchEventPhotoToVideos(event, [oneSecondAway, containing]);
  assert.equal(match?.video.id, 'containing');
  assert.equal(match?.isInsideVideo, true);
  assert.equal(match?.eventOffsetMs, 120_000);
  assert.equal(match?.reasons[0]?.code, 'event-inside-video');
});

void test('time distance outranks GPS, then GPS breaks an equal-time tie', () => {
  const event = photo({
    capturedAt: new Date(baseTime + 30_000),
    gps: { latitude: 31.225, longitude: 121.475 },
  });
  const nearerInTime = video('nearer-time', 0, 60_000, {
    latitude: 40,
    longitude: 116,
  });
  const nearerGps = video('nearer-gps', -1_000, 120_000, {
    latitude: 31.225,
    longitude: 121.475,
  });
  assert.equal(
    matchEventPhotoToVideos(event, [nearerGps, nearerInTime])?.video.id,
    'nearer-time',
  );

  const sameStartFar = video('same-start-far', 0, 60_000, {
    latitude: 40,
    longitude: 116,
  });
  const sameStartNear = video('same-start-near', 0, 60_000, {
    latitude: 31.2251,
    longitude: 121.4751,
  });
  const gpsMatch = matchEventPhotoToVideos(event, [
    sameStartFar,
    sameStartNear,
  ]);
  assert.equal(gpsMatch?.video.id, 'same-start-near');
  assert.ok((gpsMatch?.gpsDistanceMeters ?? Infinity) < 20);
});

void test('video interval and ±90 second window boundaries are inclusive', () => {
  const atEnd = photo({ capturedAt: new Date(baseTime + 60_000) });
  const intervalMatch = matchEventPhotoToVideos(atEnd, [
    video('clip', 0, 60_000),
  ]);
  assert.equal(intervalMatch?.isInsideVideo, true);

  const event = photo();
  const atWindow = matchEventPhotoToVideos(event, [
    video('at-window', 90_000, 0),
  ]);
  assert.equal(atWindow?.video.id, 'at-window');
  assert.equal(atWindow?.isInsideVideo, false);

  const outsideWindow = matchEventPhotoToVideos(event, [
    video('outside', 90_001, 0),
  ]);
  assert.equal(outsideWindow, null);
});

void test('time offset is applied without mutating source objects or arrays', () => {
  const eventDate = new Date(baseTime);
  const event = photo({ capturedAt: eventDate });
  const videos = [
    video('later', 120_000, 30_000),
    video('other', -500_000, 0),
  ] as const;
  const originalOrder = videos.map((item) => item.id);

  const match = matchEventPhotoToVideos(event, videos, {
    timeOffsetMs: 120_000,
  });
  assert.equal(match?.video.id, 'later');
  assert.equal(match?.isInsideVideo, true);
  assert.equal(
    match?.adjustedEventAt.toISOString(),
    '2026-09-04T04:02:00.000Z',
  );
  assert.equal(eventDate.toISOString(), '2026-09-04T04:00:00.000Z');
  assert.deepEqual(
    videos.map((item) => item.id),
    originalOrder,
  );
  assert.ok(
    match?.reasons.some((reason) => reason.code === 'time-offset-applied'),
  );
});

void test('missing or invalid capture times do not produce matches', () => {
  assert.equal(
    matchEventPhotoToVideos(photo({ capturedAt: null }), [
      video('valid', 0, 10_000),
    ]),
    null,
  );
  assert.equal(
    matchEventPhotoToVideos(photo(), [video('invalid', 0, 10_000)], {
      timeOffsetMs: Infinity,
    })?.video.id,
    'invalid',
  );
  assert.equal(
    matchEventPhotoToVideos(
      photo(),
      [video('invalid-date', 0, 10_000, null)].map((item) => ({
        ...item,
        capturedAt: new Date(Number.NaN),
      })),
    ),
    null,
  );
});
