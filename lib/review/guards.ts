export interface ReviewRequestIdentity {
  eventId: string;
  generation: number;
  requestId: number;
}

/**
 * Match an asynchronous response to the currently open event and request.
 * A null current context represents a closed review dialog.
 */
export function isCurrentReviewRequest(
  request: ReviewRequestIdentity,
  current: ReviewRequestIdentity | null,
): boolean {
  return (
    current !== null &&
    request.eventId === current.eventId &&
    request.generation === current.generation &&
    request.requestId === current.requestId
  );
}

/** A compact dirty-field map that can be shared by review persistence later. */
export type DirtyFields<T extends string> = Readonly<Partial<Record<T, boolean>>>;

/**
 * Apply non-empty automatic suggestions while preserving every dirty field.
 * An intentionally emptied field remains protected because its dirty bit is
 * checked independently of the current value.
 */
export function mergeAutomaticSuggestions<T extends string>(
  current: Readonly<Record<T, string>>,
  suggestions: Partial<Record<T, string>>,
  dirty: DirtyFields<T>,
): Record<T, string> {
  const merged = { ...current } as Record<T, string>;
  for (const key of Object.keys(suggestions) as T[]) {
    if (dirty[key]) continue;
    const value = suggestions[key];
    if (typeof value === 'string' && value.trim()) merged[key] = value;
  }
  return merged;
}
