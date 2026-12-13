/** Split case road and nearby landmark text into two balanced single-line tiers while preserving the full string. */
export function formatCaseLocationLines(
  road: string | null | undefined,
  nearbyIntersection: string | null | undefined,
): { primary: string; secondary: string; full: string } {
  const cleanRoad = (road ?? '').trim();
  const cleanNear = (nearbyIntersection ?? '').trim();
  const full = [cleanRoad, cleanNear].filter(Boolean).join(' ');
  if (cleanRoad && cleanNear) {
    return { primary: cleanRoad, secondary: cleanNear, full };
  }
  if (cleanRoad) {
    return { primary: cleanRoad, secondary: '', full };
  }
  if (cleanNear) {
    const parts = cleanNear
      .split(/[；;]\s*/u)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      return {
        primary: parts[0]!,
        secondary: parts.slice(1).join('；'),
        full,
      };
    }
    return { primary: cleanNear, secondary: '', full };
  }
  return { primary: '', secondary: '', full: '' };
}

/** Separate formatted event timestamps into primary clock time and secondary date line. */
export function formatCaseTimeParts(formattedTime: string): {
  clock: string;
  date: string;
  full: string;
} {
  const clean = formattedTime.trim();
  if (!clean) {
    return { clock: '', date: '', full: '' };
  }
  const spaceIndex = clean.search(/\s+/u);
  if (spaceIndex > 0) {
    const date = clean.slice(0, spaceIndex).trim();
    const clock = clean.slice(spaceIndex).trim();
    if (date && clock) {
      return { clock, date, full: clean };
    }
  }
  return { clock: clean, date: '', full: clean };
}
