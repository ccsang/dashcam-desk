export const DEFAULT_MEDIA_TIME_ZONE = 'Asia/Shanghai';

export interface TimestampParseOptions {
  /** IANA time zone used when the source contains no numeric UTC offset. */
  readonly timeZone?: string;
}

export interface ExifDateParseOptions extends TimestampParseOptions {
  /** EXIF OffsetTimeOriginal, for example `+08:00`. */
  readonly offset?: string | null;
}

interface DateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function isValidCalendarDate(parts: DateTimeParts): boolean {
  if (
    !Number.isInteger(parts.year) ||
    !Number.isInteger(parts.month) ||
    !Number.isInteger(parts.day) ||
    !Number.isInteger(parts.hour) ||
    !Number.isInteger(parts.minute) ||
    !Number.isInteger(parts.second) ||
    !Number.isInteger(parts.millisecond) ||
    parts.month < 1 ||
    parts.month > 12 ||
    parts.day < 1 ||
    parts.day > 31 ||
    parts.hour < 0 ||
    parts.hour > 23 ||
    parts.minute < 0 ||
    parts.minute > 59 ||
    parts.second < 0 ||
    parts.second > 59 ||
    parts.millisecond < 0 ||
    parts.millisecond > 999
  ) {
    return false;
  }

  const roundTrip = new Date(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
      parts.millisecond,
    ),
  );

  return (
    roundTrip.getUTCFullYear() === parts.year &&
    roundTrip.getUTCMonth() === parts.month - 1 &&
    roundTrip.getUTCDate() === parts.day &&
    roundTrip.getUTCHours() === parts.hour &&
    roundTrip.getUTCMinutes() === parts.minute &&
    roundTrip.getUTCSeconds() === parts.second &&
    roundTrip.getUTCMilliseconds() === parts.millisecond
  );
}

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(timeZone);
  if (cached) return cached;

  try {
    const formatter = new Intl.DateTimeFormat('en-CA-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    // Force validation: some runtimes delay rejecting an invalid time zone.
    formatter.format(new Date(0));
    formatters.set(timeZone, formatter);
    return formatter;
  } catch {
    return null;
  }
}

function zonedParts(
  date: Date,
  timeZone: string,
): Omit<DateTimeParts, 'millisecond'> | null {
  const formatter = formatterFor(timeZone);
  if (!formatter) return null;

  const values: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatter.formatToParts(date)) {
    if (
      part.type === 'year' ||
      part.type === 'month' ||
      part.type === 'day' ||
      part.type === 'hour' ||
      part.type === 'minute' ||
      part.type === 'second'
    ) {
      values[part.type] = Number(part.value);
    }
  }

  if (
    values.year === undefined ||
    values.month === undefined ||
    values.day === undefined ||
    values.hour === undefined ||
    values.minute === undefined ||
    values.second === undefined
  ) {
    return null;
  }

  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
  };
}

function partsToEpoch(parts: Omit<DateTimeParts, 'millisecond'>): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

function dateInTimeZone(parts: DateTimeParts, timeZone: string): Date | null {
  if (!isValidCalendarDate(parts)) return null;

  const requestedWallClock = partsToEpoch(parts);
  let candidate = requestedWallClock;

  // Offset iteration works for fixed-offset zones and across DST transitions.
  // A final round-trip rejects nonexistent local times instead of normalizing them.
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const displayed = zonedParts(new Date(candidate), timeZone);
    if (!displayed) return null;
    const correction = requestedWallClock - partsToEpoch(displayed);
    candidate += correction;
    if (correction === 0) break;
  }

  candidate += parts.millisecond;
  const result = new Date(candidate);
  const displayed = zonedParts(result, timeZone);
  if (!displayed) return null;

  return displayed.year === parts.year &&
    displayed.month === parts.month &&
    displayed.day === parts.day &&
    displayed.hour === parts.hour &&
    displayed.minute === parts.minute &&
    displayed.second === parts.second
    ? result
    : null;
}

function offsetMinutes(value: string): number | null {
  if (value.toUpperCase() === 'Z') return 0;

  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(value);
  if (!match) return null;

  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) return null;

  const magnitude = hours * 60 + minutes;
  return match[1] === '-' ? -magnitude : magnitude;
}

function dateFromParts(
  parts: DateTimeParts,
  timeZone: string,
  numericOffset?: string | null,
): Date | null {
  if (!isValidCalendarDate(parts)) return null;

  if (numericOffset) {
    const offset = offsetMinutes(numericOffset);
    if (offset === null) return null;
    return new Date(
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute - offset,
        parts.second,
        parts.millisecond,
      ),
    );
  }

  return dateInTimeZone(parts, timeZone);
}

/** Parse `YYYY:MM:DD HH:mm:ss`, the format used by EXIF date tags. */
export function parseExifDateTime(
  value: string,
  options: ExifDateParseOptions = {},
): Date | null {
  const normalized = value.split(String.fromCharCode(0), 1)[0].trim();
  const match =
    /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(
      normalized,
    );
  if (!match) return null;

  return dateFromParts(
    {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
      hour: Number(match[4]),
      minute: Number(match[5]),
      second: Number(match[6]),
      millisecond: Number((match[7] ?? '').padEnd(3, '0')) || 0,
    },
    options.timeZone ?? DEFAULT_MEDIA_TIME_ZONE,
    match[8] ?? options.offset,
  );
}

interface FilenamePattern {
  readonly expression: RegExp;
  readonly groups: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number?,
  ];
}

const filenamePatterns: readonly FilenamePattern[] = [
  // 2024-09-04_12-34-56, 2024_09_04 12_34_56, 2024.09.04T12.34.56
  {
    expression:
      /(?:^|\D)(\d{4})[-_.](\d{2})[-_.](\d{2})[T _-]+(\d{2})[-_.:](\d{2})[-_.:](\d{2})(?:[._-](\d{3}))?(?:Z|[+-]\d{2}:?\d{2})?(?=\D|$)/i,
    groups: [1, 2, 3, 4, 5, 6, 7],
  },
  // 2024_0904_123456
  {
    expression:
      /(?:^|\D)(\d{4})[-_.](\d{2})(\d{2})[T _-]+(\d{2})(\d{2})(\d{2})(?:[._-](\d{3}))?(?:Z|[+-]\d{2}:?\d{2})?(?=\D|$)/i,
    groups: [1, 2, 3, 4, 5, 6, 7],
  },
  // 20240904_123456, 20240904123456, VID_20240904-123456_F
  {
    expression:
      /(?:^|\D)(\d{4})(\d{2})(\d{2})[T _.-]?(\d{2})(\d{2})(\d{2})(?:[._-](\d{3}))?(?:Z|[+-]\d{2}:?\d{2})?(?=\D|$)/i,
    groups: [1, 2, 3, 4, 5, 6, 7],
  },
  // 240904_123456 (2-digit year 20xx)
  {
    expression:
      /(?:^|\D)(\d{2})(\d{2})(\d{2})[T _.-](\d{2})(\d{2})(\d{2})(?=\D|$)/i,
    groups: [1, 2, 3, 4, 5, 6],
  },
];

/**
 * Extract a common dashcam timestamp from a path or filename.
 * Missing offsets are interpreted in Asia/Shanghai by default.
 */
export function parseFilenameTimestamp(
  pathOrName: string,
  options: TimestampParseOptions = {},
): Date | null {
  const name = pathOrName.split(/[\\/]/u).at(-1) ?? pathOrName;

  for (const pattern of filenamePatterns) {
    const match = pattern.expression.exec(name);
    if (!match) continue;

    const [year, month, day, hour, minute, second, millisecond] =
      pattern.groups.map((group) =>
        group === undefined ? undefined : match[group],
      );
    const offsetMatch = /(Z|[+-]\d{2}:?\d{2})(?=\D|$)/i.exec(match[0]);
    const rawYear = Number(year);
    const parsed = dateFromParts(
      {
        year: rawYear < 100 ? 2000 + rawYear : rawYear,
        month: Number(month),
        day: Number(day),
        hour: Number(hour),
        minute: Number(minute),
        second: Number(second),
        millisecond: Number(millisecond ?? 0),
      },
      options.timeZone ?? DEFAULT_MEDIA_TIME_ZONE,
      offsetMatch?.[1],
    );
    if (parsed) return parsed;
  }

  return null;
}

export function parseDashcamFilenameTimestamp(
  pathOrName: string,
  options: TimestampParseOptions = {},
): Date | null {
  return parseFilenameTimestamp(pathOrName, options);
}
