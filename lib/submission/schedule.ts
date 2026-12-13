import { parseExifDateTime } from '../media/date.ts';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPIRED_SUBMISSION_MESSAGE = '已超过举报时限，未提交。';

export function submissionDeadline(eventTime: string | null, deadlineMs = 3 * DAY_MS): string | null {
  const occurredAt = Date.parse(eventTime ?? '');
  // The platform's incident time is sent at second precision.
  const deadline = new Date(Math.floor(occurredAt / 1000) * 1000 + deadlineMs);
  return Number.isFinite(deadline.getTime()) ? deadline.toISOString() : null;
}

export function parseScheduledAt(
  value: unknown,
  now: number,
): string | undefined {
  if (value === undefined) return undefined;
  const match =
    typeof value === 'string'
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)(Z|[+-]\d{2}:\d{2})$/u.exec(
          value,
        )
      : null;
  const date =
    match &&
    parseExifDateTime(
      `${match[1]}:${match[2]}:${match[3]} ${match[4]}${match[5]}`,
    );
  if (!date || date.getTime() <= now) throw Error('请选择未来的提交时间。');
  return date.toISOString();
}
