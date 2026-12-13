'use client';
import { Button } from './ui/button';
import {
  groupedReviewIssues,
  reviewGroupForKey,
  type ReviewGroup,
} from '../lib/review/groups';
import type { ReviewIssue } from '../lib/review/readiness';

export function ReviewGroupNavigation({
  value,
  issues,
  onChange,
  animateSelection = false,
}: {
  value: ReviewGroup;
  issues: readonly ReviewIssue[];
  onChange: (group: ReviewGroup) => void;
  animateSelection?: boolean;
}) {
  return (
    <nav
      aria-label="研判分组"
      className="review-group-navigation sticky top-0 z-10 bg-card px-3 py-2"
    >
      <div
        role="tablist"
        tabIndex={-1}
        aria-label="研判分组"
        className="review-group-tabs grid grid-cols-3"
        data-animated-selection={animateSelection || undefined}
        onPointerDown={(event) => {
          delete event.currentTarget.dataset.keyboardFocus;
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            delete event.currentTarget.dataset.keyboardFocus;
          }
        }}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const next = reviewGroupForKey(value, event.key);
          if (!next) return;
          event.preventDefault();
          if (animateSelection) event.currentTarget.dataset.keyboardFocus = '';
          onChange(next);
          event.currentTarget
            .querySelector<HTMLButtonElement>(`[data-review-group="${next}"]`)
            ?.focus({ preventScroll: true });
        }}
      >
        {groupedReviewIssues(issues).map((group) => (
          <Button
            key={group.id}
            variant="ghost"
            role="tab"
            id={`review-tab-${group.id}`}
            data-review-group={group.id}
            aria-selected={group.id === value}
            aria-controls={`review-group-${group.id}`}
            aria-label={
              group.label +
              (group.issues.length ? `，待补 ${group.issues.length} 项` : '')
            }
            tabIndex={group.id === value ? 0 : -1}
            className="review-group-tab h-7 min-w-0 gap-1 px-1 text-xs"
            onClick={(event) => {
              if (animateSelection) {
                event.currentTarget.focus({ preventScroll: true });
              }
              onChange(group.id);
            }}
          >
            <span>{group.label}</span>
            {group.issues.length ? (
              <span aria-hidden="true" className="review-missing-count">
                {group.issues.length}
              </span>
            ) : null}
          </Button>
        ))}
      </div>
    </nav>
  );
}
