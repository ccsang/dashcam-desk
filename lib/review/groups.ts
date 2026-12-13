import type { ReviewIssue } from './readiness.ts';

export const reviewGroups = [
  { id: 'evidence', label: '证据与车牌' },
  { id: 'behavior', label: '举报行为' },
  { id: 'location', label: '时间地点' },
] as const;
export type ReviewGroup = (typeof reviewGroups)[number]['id'];

export function reviewGroupForIssue(id: string): ReviewGroup {
  if (id === 'case-violationType' || id === 'case-violationCode')
    return 'behavior';
  if (
    id === 'case-road' ||
    id === 'review-location' ||
    id === 'reviewed-event-time'
  )
    return 'location';
  return 'evidence';
}

/** Counts describe missing data, never a model or human confirmation. */
export function groupedReviewIssues(issues: readonly ReviewIssue[]) {
  return reviewGroups.map((group) => ({
    ...group,
    issues: issues.filter(
      (issue) => reviewGroupForIssue(issue.id) === group.id,
    ),
  }));
}

/** Roving focus for the three inspector tabs; unrelated keys keep their owner. */
export function reviewGroupForKey(
  value: ReviewGroup,
  key: string,
): ReviewGroup | null {
  const index = reviewGroups.findIndex((group) => group.id === value);
  if (key === 'Home') return reviewGroups[0].id;
  if (key === 'End') return reviewGroups.at(-1)!.id;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  const direction = key === 'ArrowRight' ? 1 : -1;
  return reviewGroups[
    (index + direction + reviewGroups.length) % reviewGroups.length
  ].id;
}
