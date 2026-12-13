import type { ReviewDraft } from '../review/document.ts';
import type { ScanEvent } from '../../vite/scan-events.ts';

/** Reuse the scene, while requiring fresh evidence and a fresh vehicle decision. */
export function additionalCaseDraft(source: ReviewDraft): ReviewDraft {
  const fields = {
    ...source.fields,
    plate: '',
    violationType: '',
    violationCode: '',
  };
  const dirty = { ...source.dirty };
  delete dirty.plate;
  delete dirty.violationType;
  delete dirty.violationCode;
  return {
    ...source,
    fields,
    dirty,
    analysis: null,
    status: 'unreviewed',
    evidence: [],
    evidenceOrigin: 'manual',
    exportRange: undefined,
    ...(source.gps ? { gps: { ...source.gps, confirmed: false } } : {}),
  };
}

export function sourceDraftForAdditionalCase(event: ScanEvent): ReviewDraft {
  if (!event.match || !event.sourceKey)
    throw Error('没有可用的视频素材，请连接原素材后再新增举报。');
  if (event.review) return event.review.draft;
  const video = event.match.video;
  return {
    sourceKey: event.sourceKey,
    videoId: video.id,
    videoStartTime: video.startTime,
    videoDurationSeconds: video.durationSeconds,
    originalPhotoTime: event.originalPhotoTime,
    timeOffsetSeconds: event.timeOffsetSeconds,
    eventTime: event.eventTime,
    fields: {
      plate: '',
      road: '',
      direction: '',
      nearbyIntersection: '',
      violationType: '',
      violationCode: '',
    },
    dirty: {},
    analysis: null,
    status: 'unreviewed',
    gpsCandidates: event.gpsCandidates ?? [],
  };
}
