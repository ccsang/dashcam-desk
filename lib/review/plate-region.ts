import type {
  EventAnalysisResult,
  PlateCandidate,
} from '../recognition/event-analyzer.ts';
import type { PlateRegionResult } from '../recognition/plate-region.ts';
import type { EvidenceVideo } from './evidence.ts';

/** Keep manual ROI reads separate from the confirmed three-frame OCR and AI result. */
export function appendRegionCandidates(
  current: EventAnalysisResult | null,
  result: PlateRegionResult,
  videos: readonly EvidenceVideo[],
  eventTime: string,
): EventAnalysisResult {
  const source = videos.find(
    (v) =>
      v.id === result.videoId && v.fingerprint === result.sourceFingerprint,
  );
  if (
    !source ||
    !Number.isFinite(result.offsetSeconds) ||
    result.offsetSeconds < 0 ||
    result.offsetSeconds >= source.durationSeconds ||
    result.candidates.some(
      (p) =>
        p.sourceVideoId !== source.id ||
        p.sourceFingerprint !== source.fingerprint ||
        p.frameOffsetSeconds !== result.offsetSeconds,
    )
  )
    throw Error('补识别来源已变化，请重新框选。');
  const base: EventAnalysisResult = current ?? {
    analyzedAt: new Date().toISOString(),
    eventTime: { value: eventTime, confidence: 1, source: 'media-timestamp' },
    location: {
      province: '',
      city: '',
      district: '',
      road: '',
      nearbyIntersection: '',
      confidence: 0,
      provider: 'unavailable',
    },
    direction: {
      value: '',
      bearingDegrees: null,
      confidence: 0,
      source: 'unavailable',
    },
    plates: [],
    frameOffsetsSeconds: [],
    warnings: [],
    violation: {
      phenomenonId: 'none',
      displayName: '',
      confidence: 0,
      explanation: '',
      source: 'unavailable',
      candidateCode: '',
      requiresHumanConfirmation: true,
    },
  };
  const keep = new Map<string, PlateCandidate>();
  for (const p of [...(base.regionPlates ?? []), ...result.candidates]) {
    if (
      !videos.some(
        (v) =>
          v.id === p.sourceVideoId && v.fingerprint === p.sourceFingerprint,
      )
    )
      continue;
    const key = JSON.stringify([
      p.text,
      p.engine ?? 'vision',
      p.sourceVideoId,
      p.sourceFingerprint,
      p.frameOffsetSeconds,
      p.bbox,
    ]);
    keep.set(key, { ...p, samplingOrigin: 'refinement' });
  }
  return { ...base, regionPlates: [...keep.values()].slice(-256) };
}
