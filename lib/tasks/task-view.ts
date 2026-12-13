import type { ManualArchiveJob } from '../history/archive-queue.ts';
import type { SubmissionJob, SubmissionArchive } from '../submission/types.ts';

export type TaskFilter = 'all' | 'running' | 'attention' | 'finished';
export type TaskKind = 'submit' | 'sync' | 'archive';
export type TaskTone =
  | 'running'
  | 'waiting'
  | 'attention'
  | 'success'
  | 'muted';
export type TaskOrigin =
  | { source: 'submission'; job: SubmissionJob }
  | { source: 'submission-archive'; job: SubmissionJob }
  | { source: 'manual-archive'; job: ManualArchiveJob };
export type TaskView = TaskOrigin & {
  key: string;
  kind: TaskKind;
  group: Exclude<TaskFilter, 'all'>;
  tone: TaskTone;
  status: string;
  plate: string;
  eventTime: string;
  updatedAt: string;
  message: string;
  receipt?: string;
  progress?: number;
};

function archiveState(
  archive: SubmissionArchive,
  manual: boolean,
): Pick<TaskView, 'group' | 'tone' | 'status'> {
  switch (archive.state) {
    case 'queued':
      return { group: 'running', tone: 'waiting', status: '排队中' };
    case 'archiving':
      return { group: 'running', tone: 'running', status: '归档中' };
    case 'awaiting_confirmation':
      return { group: 'attention', tone: 'attention', status: '待确认' };
    case 'failed':
      return { group: 'attention', tone: 'attention', status: '归档失败' };
    case 'succeeded':
      return { group: 'finished', tone: 'success', status: '已完成' };
    case 'deleted':
      return { group: 'finished', tone: 'muted', status: '归档已移除' };
    case 'skipped':
      return {
        group: 'finished',
        tone: 'muted',
        status: manual ? '已取消' : '已保留材料',
      };
  }
}
function submissionState(
  job: SubmissionJob,
): Pick<TaskView, 'group' | 'tone' | 'status'> {
  switch (job.state) {
    case 'queued':
      if (job.schedule?.retryAt)
        return { group: 'running', tone: 'waiting', status: '等待重试' };
      if (job.schedule)
        return { group: 'running', tone: 'waiting', status: '已预约' };
      return { group: 'running', tone: 'waiting', status: '排队中' };
    case 'preparing':
      return { group: 'running', tone: 'running', status: '生成材料' };
    case 'uploading':
      return { group: 'running', tone: 'running', status: '上传中' };
    case 'submitting':
      return { group: 'running', tone: 'running', status: '提交中' };
    case 'syncing':
      return { group: 'running', tone: 'running', status: '同步中' };
    case 'auth_required':
      return { group: 'attention', tone: 'attention', status: '等待登录' };
    case 'uncertain':
      return { group: 'attention', tone: 'attention', status: '待核对' };
    case 'failed':
      return {
        group: 'attention',
        tone: 'attention',
        status: job.action === 'sync' ? '同步失败' : '提交失败',
      };
    case 'expired':
      return { group: 'attention', tone: 'attention', status: '已超时' };
    case 'succeeded':
      return { group: 'finished', tone: 'success', status: '已完成' };
    case 'cancelled':
      return { group: 'finished', tone: 'muted', status: '已取消' };
  }
}
const priority = { attention: 0, running: 1, finished: 2 };
export const taskKindLabels: Record<TaskKind, string> = {
  submit: '提交审核',
  sync: '同步状态',
  archive: '归档清理',
};

/** Distinct queue operations keep their original job and source, including automatic archive work. */
export function taskViews(
  jobs: readonly SubmissionJob[],
  archives: readonly ManualArchiveJob[],
): TaskView[] {
  const rows: TaskView[] = jobs.flatMap((job): TaskView[] => {
    const common = {
      plate: job.plate,
      eventTime: job.eventTime,
      updatedAt: job.updatedAt,
      receipt: job.receipt,
    };
    const main: TaskView = {
      ...common,
      ...submissionState(job),
      source: 'submission',
      job,
      key: `submission:${job.id}`,
      kind: job.action,
      message: job.message,
      progress: job.progress,
    };
    return job.archive
      ? [
          main,
          {
            ...common,
            ...archiveState(job.archive, false),
            source: 'submission-archive',
            job,
            key: `submission-archive:${job.id}`,
            kind: 'archive',
            message: job.archive.message,
          },
        ]
      : [main];
  });
  for (const job of archives)
    rows.push({
      ...archiveState(job.archive, true),
      source: 'manual-archive',
      job,
      key: `manual-archive:${job.id}`,
      kind: 'archive',
      plate: job.plate,
      eventTime: job.eventTime,
      updatedAt: job.updatedAt,
      message: job.archive.message,
    });
  return rows.sort(
    (a, b) =>
      priority[a.group] - priority[b.group] ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.key.localeCompare(b.key),
  );
}

export function taskCounts(rows: readonly TaskView[]) {
  return {
    all: rows.length,
    running: rows.filter((row) => row.group === 'running').length,
    attention: rows.filter((row) => row.group === 'attention').length,
    finished: rows.filter((row) => row.group === 'finished').length,
  };
}

export type CaseTaskView = {
  caseId: string;
  plate: string;
  eventTime: string;
  updatedAt: string;
  group: Exclude<TaskFilter, 'all'>;
  current: Partial<Record<TaskKind, TaskView>>;
  history: TaskView[];
};

/** Keep actions tied to their original jobs, but show the latest outcome for each case and kind. */
export function caseTaskViews(rows: readonly TaskView[]): CaseTaskView[] {
  const byCase = new Map<string, TaskView[]>();
  for (const row of rows) {
    const list = byCase.get(row.job.caseId) ?? [];
    list.push(row);
    byCase.set(row.job.caseId, list);
  }
  return [...byCase].map(([caseId, tasks]) => {
    const ordered = [...tasks].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key));
    const latestSubmission = ordered.filter(row => row.kind === 'submit')
      .sort((a,b) => b.job.createdAt.localeCompare(a.job.createdAt) || b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key))[0];
    const exportId = (latestSubmission ?? ordered.find(row => row.kind === 'sync') ?? ordered[0]).job.exportId;
    const current: CaseTaskView['current'] = {};
    const history: TaskView[] = [];
    for (const row of ordered) {
      if (row.job.exportId === exportId && !current[row.kind]) current[row.kind] = row;
      else history.push(row);
    }
    const active = Object.values(current);
    const group: CaseTaskView['group'] = active.some(row => row.group === 'attention') ? 'attention'
      : [...active, ...history].some(row => row.group === 'running') ? 'running' : 'finished';
    return {caseId, plate:ordered[0].plate, eventTime:ordered[0].eventTime,
      updatedAt:ordered[0].updatedAt, group, current, history};
  }).sort((a,b) => priority[a.group] - priority[b.group] || b.updatedAt.localeCompare(a.updatedAt) || a.caseId.localeCompare(b.caseId));
}

export function caseTaskCounts(rows: readonly CaseTaskView[]) {
  return {
    all: rows.length,
    running: rows.filter(row => row.group === 'running').length,
    attention: rows.filter(row => row.group === 'attention').length,
    finished: rows.filter(row => row.group === 'finished').length,
  };
}
const compact = (text: string) =>
  text.toLocaleLowerCase().replace(/[·•.\s-]/gu, '');
export function filterTasks(
  rows: readonly TaskView[],
  filter: TaskFilter,
  kind: TaskKind | 'all',
  query: string,
) {
  const needle = compact(query.trim());
  return rows.filter(
    (row) =>
      (filter === 'all' || row.group === filter) &&
      (kind === 'all' || row.kind === kind) &&
      (!needle ||
        compact(
          [
            row.plate,
            row.eventTime,
            row.message,
            row.receipt ?? '',
            taskKindLabels[row.kind],
          ].join(' '),
        ).includes(needle)),
  );
}
