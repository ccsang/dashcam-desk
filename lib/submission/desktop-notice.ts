import type { ScheduledSubmissionIssue } from './types.ts';

export function sendScheduledSubmissionNotice(issue: ScheduledSubmissionIssue) {
  if (process.connected)
    process.send?.({ type: 'scheduled-submission', issue }, () => {});
}
