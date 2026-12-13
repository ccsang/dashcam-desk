import { createHash } from 'node:crypto';
import type { ReviewDraft, ReviewExport } from '../review/document.ts';
import type { CaseState } from './lifecycle.ts';
// Only export-affecting content. UI confirmation flags, OCR diagnostics and save revisions are excluded.
export function contentFingerprint(draft: ReviewDraft): string {
  function stable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stable(v)]),
      );
    return value;
  }
  return createHash('sha256')
    .update(
      JSON.stringify(
        stable({
          sourceKey: draft.sourceKey,
          videoId: draft.videoId,
          eventTime: draft.eventTime,
          fields: draft.fields,
          evidence: draft.evidence?.map(
            ({ manualConfirmed: _confirmed, ...frame }) => frame,
          ),
          gps: draft.gps
            ? {
                latitude: draft.gps.latitude,
                longitude: draft.gps.longitude,
                sourceCoordinateSystem: draft.gps.sourceCoordinateSystem,
              }
            : null,
          exportRange: draft.exportRange ?? null,
          muteAudio: draft.muteAudio ?? true,
          uploadCodec: draft.uploadCodec ?? 'h264',
          ...(draft.targetPlatformId ? { targetPlatformId: draft.targetPlatformId } : {}),
        }),
      ),
    )
    .digest('hex');
}
export function activeExport(
  draft: ReviewDraft | null,
  exports: ReviewExport[],
  channel?: ReviewExport['reportingChannel'],
): ReviewExport | undefined {
  if (!draft) return undefined;
  const fingerprint = contentFingerprint(draft);
  return exports
    .filter(item => {
      if (!channel) return true;
      if (channel === 'online') return item.reportingChannel !== 'offline';
      return !item.reportingChannel || item.reportingChannel === channel;
    })
    .toReversed()
    .find((item) =>
      item.contentFingerprint
        ? item.contentFingerprint === fingerprint
        : draft.status === 'confirmed',
    );
}
export function resolveCaseState(input: {
  ignored: boolean;
  draft: ReviewDraft | null;
  exports: ReviewExport[];
  submitted: boolean;
  boundExport: string | null;
  result: string | null;
  offlineReferral?: {reportedAt: string | null} | null;
}): CaseState {
  if (input.offlineReferral) return input.offlineReferral.reportedAt ? 'offline_reported' : 'offline_pending';
  if (input.ignored) return 'ignored';
  if(input.draft && (!input.draft.fields.plate.trim() || (input.draft.evidence?.length && !input.draft.evidence.some(frame=>frame.plateReadable)))) return 'unreviewed';
  const exported = activeExport(input.draft, input.exports, 'online');
  if (!exported)
    return input.draft?.status === 'confirmed'
      ? 'awaiting_export'
      : 'unreviewed';
  if (
    !input.submitted ||
    (input.boundExport && input.boundExport !== exported.caseId)
  )
    return 'awaiting_submission';
  if (input.result === 'approved' || input.result === 'rejected')
    return input.result;
  return 'awaiting_review';
}
