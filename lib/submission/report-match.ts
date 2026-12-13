import { parseExifDateTime } from '../media/date.ts';
import type { SubmissionJob, SubmissionTimeWindow } from './types.ts';

/** Platform wall-clock strings are Shenzhen time; explicit offsets remain authoritative. */
export function platformReportTime(value: unknown): Date | null {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  )
    return null;
  return parseExifDateTime(
    value.trim().replace(/^(\d{4})-(\d{2})-(\d{2})/u, '$1:$2:$3'),
    { timeZone: 'Asia/Shanghai' },
  );
}

export function submissionWindowFor(
  job: SubmissionJob,
  original?: SubmissionJob,
): SubmissionTimeWindow | undefined {
  const related =
    original &&
    original.caseId === job.caseId &&
    original.owner === job.owner &&
    original.fingerprint === job.fingerprint &&
    original.exportId === job.exportId &&
    original.type === job.type &&
    original.eventTime === job.eventTime
      ? original
      : undefined;
  let window = job.submissionWindow ?? related?.submissionWindow;
  const acknowledged = job.action === 'submit' ? job : related;
  // This durable flag is written only after the final submit POST succeeds.
  // Generic submittedAt on a sync job can be a lookup timestamp and is never evidence.
  if (
    !window &&
    acknowledged?.action === 'submit' &&
    acknowledged.state === 'succeeded' &&
    acknowledged.syncAfterSubmit &&
    acknowledged.submittedAt
  ) {
    const finished = platformReportTime(acknowledged.submittedAt);
    if (finished)
      window = {
        startedAt: new Date(finished.getTime() - 30_000).toISOString(),
        finishedAt: finished.toISOString(),
        source: 'legacy-client-ack',
      };
  }
  if (
    !window ||
    !['client-request', 'legacy-client-ack'].includes(window.source) ||
    !window.finishedAt
  )
    return;
  const start = platformReportTime(window.startedAt),
    end = platformReportTime(window.finishedAt);
  if (
    !start ||
    !end ||
    end.getTime() < start.getTime() ||
    end.getTime() - start.getTime() > 120_000
  )
    return;
  return window;
}

const locationKey = (value: unknown) =>
  typeof value === 'string'
    ? value
        .normalize('NFKC')
        .replace(/[\s,，。；;、]/gu, '')
        .trim()
    : '';

/** Time is used only inside the already verified plate/event-time/type candidate set. */
export function matchReportBySubmissionTime(
  rows: readonly Record<string, unknown>[],
  job: SubmissionJob,
) {
  const window = submissionWindowFor(job);
  if (!window || rows.length < 2) return;
  const start = platformReportTime(window.startedAt)!.getTime(),
    end = platformReportTime(window.finishedAt)!.getTime();
  const timed = rows.map((row) => ({
    row,
    at: platformReportTime(row.report_time)?.getTime(),
  }));
  if (timed.some((value) => value.at === undefined)) return;
  const ranked = timed
    .map((value) => ({
      ...value,
      distance: Math.max(start - value.at!, value.at! - end, 0),
    }))
    .sort((a, b) => a.distance - b.distance);
  const plausible = ranked.filter((value) => value.distance <= 60_000);
  if (!plausible.length) return;
  // Permit one minute of clock/second precision tolerance, but require a clear
  // two-minute distance advantage. Never choose merely the newest/approved row.
  const expected = locationKey(job.reportLocation);
  if (
    plausible.length === 1 &&
    ranked[1].distance - ranked[0].distance >= 120_000
  ) {
    const location = locationKey(
      plausible[0].row.location ?? plausible[0].row.display_location,
    );
    if (expected && location && expected !== location) return;
    return {
      row: plausible[0].row,
      method:
        expected && location
          ? ('submission-time-location' as const)
          : ('submission-time' as const),
    };
  }
  if (
    !expected ||
    ranked.some(
      (value) => !locationKey(value.row.location ?? value.row.display_location),
    )
  )
    return;
  const matching = ranked.filter(
    (value) =>
      locationKey(value.row.location ?? value.row.display_location) ===
      expected,
  );
  if (matching.length === 1 && plausible.includes(matching[0]))
    return {
      row: matching[0].row,
      method: 'submission-time-location' as const,
    };
}
