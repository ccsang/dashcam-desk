'use client';
import {featureUsed} from '../lib/telemetry/client';
import * as React from 'react';
import {
  LoaderCircle,
  KeyRound,
  Search,
  MoreHorizontal,
  ChevronLeft,
  ChevronRight,
  ListChecks,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from './ui/select';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './ui/dropdown-menu';
import {
  filterTasks,
  caseTaskViews,
  caseTaskCounts,
  taskKindLabels,
  type TaskFilter,
  type TaskKind,
  type TaskView,
} from '../lib/tasks/task-view';
import type { SubmissionJob } from '../lib/submission/types';
import { formatSummaryTime } from '../lib/export/case-summary';
import { useSlidingIndicator } from '@/hooks/use-sliding-indicator';

const filters: Array<{ id: TaskFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'running', label: '进行中' },
  { id: 'attention', label: '需处理' },
  { id: 'finished', label: '已结束' },
];
const PAGE_SIZE = 25;
function dateParts(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return { date: '—', time: '' };
  return {
    date: date.toLocaleDateString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }),
    time: date.toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}
function Result({ row, status }: { row: TaskView; status?: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const [truncated, setTruncated] = React.useState(false);
  const message = React.useRef<HTMLParagraphElement>(null);
  React.useLayoutEffect(() => {
    const element = message.current;
    if (!element || expanded) return;
    const measure = () =>
      setTruncated(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded, row.message]);
  return (
    <div className="space-y-1">
      {row.message && row.message !== status ? <p
        ref={message}
        className={`break-words text-[13px] leading-5 ${expanded ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}
        id={`result-${row.key}`}
      >
        {row.message}
      </p> : null}
      {truncated || expanded ? (
        <button
          type="button"
          className="task-result-toggle text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={expanded}
          aria-controls={`result-${row.key}`}
          aria-label={`${row.plate} ${taskKindLabels[row.kind]}${expanded ? '收起' : '展开'}完整结果`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : '展开'}
        </button>
      ) : null}
      {row.source === 'submission' && row.job.schedule &&
        !['succeeded', 'cancelled', 'expired'].includes(row.job.state) ? (
          <p className="text-xs text-muted-foreground">
            {row.job.message.startsWith('预约于 ') ? '' : `预约 ${formatSummaryTime(row.job.schedule.at)} · `}
            截止 {formatSummaryTime(row.job.schedule.deadline)}
          </p>
        ) : null}
      {row.tone === 'running' && Number.isFinite(row.progress) ? (
        <div className="flex items-center gap-2">
          <progress
            aria-label={`${row.plate}${taskKindLabels[row.kind]}进度`}
            className="task-progress h-1 flex-1"
            max={100}
            value={Math.max(0, Math.min(100, row.progress!))}
          />
          <span className="text-xs tabular-nums text-muted-foreground">
            {Math.round(Math.max(0, Math.min(100, row.progress!)))}%
          </span>
        </div>
      ) : null}
      {row.source === 'submission' && row.job.state === 'succeeded' &&
        (row.job.matchMethod === 'submission-time' || row.job.matchMethod === 'submission-time-location') ?
        <p className="text-xs text-muted-foreground">{row.job.matchMethod === 'submission-time-location' ? '按举报提交时间和位置匹配' : '按举报提交时间匹配'}</p> : null}
      {row.receipt ? (
        <p className="text-xs text-muted-foreground">
          回执 <span className="tabular-nums">{row.receipt}</span>
        </p>
      ) : null}
    </div>
  );
}

function Actions({
  row,
  disabled,
  onAction,
  onLookup,
  authAction,
}: {
  row: TaskView;
  disabled: boolean;
  onAction: (row: TaskView, command: string) => void;
  onLookup: (job: SubmissionJob) => void;
  authAction: (job: SubmissionJob) => { label: string; run: () => void };
}) {
  const items: Array<{ label: string; run: () => void }> = [];
  let primary: { label: string; run: () => void } | undefined;
  const action = (command: string) => () => onAction(row, command);
  if (row.source === 'manual-archive') {
    if (row.job.archive.state === 'failed')
      primary = { label: '重试归档', run: action('retry') };
    if (row.job.archive.state === 'queued')
      items.push({ label: '取消归档', run: action('cancel') });
  } else if (row.source === 'submission-archive') {
    const archive = row.job.archive!;
    if (
      ['awaiting_confirmation', 'failed', 'skipped'].includes(archive.state) &&
      !archive.message.includes('最新结果已通过')
    ) {
      const archiveAction = {
        label: archive.state === 'failed' ? '重试归档' : '归档并清理',
        run: action('archive'),
      };
      if (archive.state === 'skipped') items.push(archiveAction);
      else primary = archiveAction;
      if (archive.state === 'awaiting_confirmation')
        items.push({ label: '保留原材料', run: action('keep_materials') });
    }
  } else {
    const job = row.job;
    if (job.state === 'auth_required')
      primary = authAction(job);
    if (job.state === 'failed') {
      const retry = {
        label: job.action === 'sync' ? '重试同步' : '重试提交',
        run: action('retry'),
      };
      const lookup = { label: '选择回执', run: () => onLookup(job) };
      if (
        job.action === 'sync' &&
        (job.reportCandidateCount ||
          job.reportCandidates?.length ||
          /相同车牌|选择回执|平台详情编号/.test(job.message))
      ) {
        primary = lookup;
        items.push(retry);
      } else {
        primary = retry;
        if (job.action === 'sync') items.push(lookup);
      }
    }
    if (['queued', 'auth_required', 'failed'].includes(job.state))
      items.push({ label: job.schedule ? '取消预约' : '取消任务', run: action('cancel') });
    if (
      job.action === 'submit' &&
      ['succeeded', 'uncertain'].includes(job.state)
    ) {
      const sync = {
        label: job.state === 'uncertain' ? '核对提交结果' : '同步审核状态',
        run: action('sync'),
      };
      if (job.state === 'uncertain') {
        primary = sync;
        items.push({ label: '关联平台回执', run: () => onLookup(job) });
        items.push({ label: '确认平台未收到', run: action('confirm_unsubmitted') });
      } else {
        items.push(sync);
        items.push({ label: '关联平台回执', run: () => onLookup(job) });
      }
    }
  }
  if (!primary && !items.length) return null;
  return (
    <div className="task-row-actions mt-2 flex items-center justify-start gap-1">
      {primary ? (
        <Button
          size="sm"
          variant="outline"
          className={`task-primary-action w-24 shrink-0 px-2 ${primary.label === '选择回执' ? 'border-amber-700/50 bg-amber-50 text-amber-950 hover:bg-amber-100' : ''}`}
          disabled={disabled}
          data-priority={primary.label === '核对提交结果' ? 'receipt' : undefined}
          onClick={primary.run}
        >
          {primary.label}
        </Button>
      ) : null}
      {items.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={`${row.plate} ${taskKindLabels[row.kind]}更多操作`}
                title="更多操作"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {items.map((item) => (
              <DropdownMenuItem key={item.label} onClick={item.run}>
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

function taskStatus(row: TaskView) {
  if (row.source !== 'submission' || row.job.state !== 'succeeded') return row.status;
  if (row.kind === 'submit') return '已提交';
  return row.job.result === 'approved' ? '审核通过' : row.job.result === 'rejected' ? '审核未通过' : '已同步';
}

export function TaskCenterList({
  rows,
  compact = false,
  initialFilter = 'all',
  initialQuery = '',
  ready,
  loading,
  busy,
  error,
  onLogin,
  onLogout,
  authAction,
  onAction,
  onLookup,
}: {
  rows: TaskView[];
  compact?: boolean;
  initialFilter?: TaskFilter;
  initialQuery?: string;
  ready: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  onLogin: () => void;
  onLogout: () => void;
  authAction: (job: SubmissionJob) => { label: string; run: () => void };
  onAction: (row: TaskView, command: string) => void;
  onLookup: (job: SubmissionJob) => void;
}) {
  const [filter, setFilter] = React.useState<TaskFilter>(initialFilter);
  const [kind, setKind] = React.useState<TaskKind | 'all'>('all');
  const [query, setQuery] = React.useState(initialQuery);
  const [page, setPage] = React.useState(0);
  const scroller = React.useRef<HTMLDivElement>(null);
  const { containerRef: filterContainerRef, indicatorRef: filterIndicatorRef } =
    useSlidingIndicator<HTMLFieldSetElement>({
      enabled: true,
      activeKey: filter,
      activeSelector: '.task-filter[aria-pressed="true"]',
    });
  const cases = React.useMemo(() => caseTaskViews(rows), [rows]);
  const counts = caseTaskCounts(cases);
  const matched = new Set(filterTasks(rows, 'all', kind, query).map(row => row.job.caseId));
  const filtered = cases.filter(item => (filter === 'all' || item.group === filter) && matched.has(item.caseId));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = filtered.slice(
    current * PAGE_SIZE,
    (current + 1) * PAGE_SIZE,
  );
  React.useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [current, filter, kind, query]);
  const emptyMessage = loading ? '正在读取任务' : query || kind !== 'all' ? '没有匹配的任务'
    : filter === 'attention' ? '暂无需要处理的任务' : filter === 'running' ? '当前没有进行中的任务'
    : filter === 'finished' ? '暂无已结束任务' : '暂无任务';
  const controls = (row: TaskView) => <Actions row={row} disabled={busy} onAction={onAction} onLookup={onLookup} authAction={authAction} />;
  const historyRows = (history: TaskView[]) => history.length ? (
    <details className="mt-2 text-xs text-muted-foreground" open={history.some(row => row.group === 'running') || undefined}>
      <summary>历史记录 · {history.length}</summary>
      <div className="mt-2 space-y-3">{history.map(row => <div key={row.key} className="border-l pl-2">
        <p>{taskKindLabels[row.kind]} · {taskStatus(row)}</p><p className="break-all">{row.job.exportId}</p><Result row={row} />
        {controls(row)}
      </div>)}</div>
    </details>
  ) : null;
  return (
    <section
      aria-label="统一任务中心"
      className={`task-center flex min-h-0 flex-1 flex-col gap-3 ${compact ? 'mygo-jobs' : ''}`}
    >
      <div className="task-center-toolbar flex shrink-0 flex-wrap items-center justify-between gap-3">
        <fieldset
          ref={filterContainerRef}
          aria-label="任务状态筛选"
          className="task-filters relative inline-flex max-w-full items-center gap-0.5 rounded-lg border bg-muted/60 p-0.5"
        >
          <span
            ref={filterIndicatorRef}
            aria-hidden="true"
            hidden
            className="task-filter-indicator"
          />
          {filters.map((item) => (
            <Button
              key={item.id}
              size="sm"
              variant="ghost"
              aria-pressed={filter === item.id}
              className={`task-filter gap-1.5 px-2 ${item.id === 'attention' && counts.attention ? 'text-amber-900' : ''}`}
              onClick={() => {
                featureUsed('tasks','filter','desktop',{source:'tasks',count:counts[item.id]});
                setFilter(item.id);
                setPage(0);
              }}
            >
              {item.label}
              <span
                className={`text-xs tabular-nums ${item.id === 'attention' && counts.attention ? 'rounded bg-amber-100 px-1 font-semibold text-amber-950' : 'text-muted-foreground'}`}
              >
                {counts[item.id].toLocaleString('zh-CN')}
              </span>
            </Button>
          ))}
        </fieldset>
        <div className="task-center-search flex min-w-[380px] flex-1 items-center justify-end gap-2">
          <Select
            value={kind}
            onValueChange={(value) => {
              if (
                value === 'all' ||
                value === 'submit' ||
                value === 'sync' ||
                value === 'archive'
              ) {
                featureUsed('tasks','filter','desktop',{source:'tasks'});
                setKind(value);
                setPage(0);
              }
            }}
            items={[
              { value: 'all', label: '全部类型' },
              ...Object.entries(taskKindLabels).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          >
            <SelectTrigger className="w-[132px] shrink-0" aria-label="任务类型">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部类型</SelectItem>
              {Object.entries(taskKindLabels).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="task-query relative min-w-[180px] max-w-[260px] flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Input
              className="pr-8 pl-8"
              aria-label="搜索任务"
              placeholder="车牌、回执或结果"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
            {query ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="absolute top-1 right-1"
                aria-label="清空任务搜索"
                onClick={() => {
                  setQuery('');
                  setPage(0);
                }}
              >
                <X className="size-3" />
              </Button>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={onLogin}
              aria-label="更新平台提交登录"
              title={ready ? '平台已登录，点击更新登录' : '平台未登录'}
            >
              <KeyRound />
              {ready ? '更新登录' : '登录'}
            </Button>
            {ready ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="登录更多操作"
                    />
                  }
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={onLogout}>
                    清除登录信息
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
      </div>
      {error ? (
        <p
          role="alert"
          className="shrink-0 rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card">
        <div
          ref={scroller}
          className="task-center-table min-h-0 flex-1 overflow-auto"
        >
          {compact ? (visible.length ? <ul className="mygo-jobs-list" aria-label="任务列表">
            {visible.map(item => {
              const event = dateParts(item.eventTime);
              return <li key={item.caseId} className="mygo-job">
                <div className="mygo-job-heading">
                  <strong>{item.plate || '车牌待确认'}</strong>
                  <time dateTime={item.eventTime}>{event.date} {event.time}</time>
                </div>
                {Object.values(item.current).map(row => <div key={row.key} className="mygo-job-operation">
                  <div className="mygo-job-detail">
                    <p><i className="mygo-status-dot" data-tone={row.tone} aria-hidden="true" /> {taskStatus(row)}</p>
                    <Result row={row} status={taskStatus(row)} />
                  </div>
                  {controls(row)}
                </div>)}
                {historyRows(item.history)}
              </li>;
            })}
          </ul> : <p className="mygo-jobs-empty">{emptyMessage}</p>) : (
          <table
            className="w-full min-w-[730px] table-fixed text-left text-[13px]"
            aria-label="任务列表"
          >
            <colgroup>
              <col className="task-case-column" />
              <col />
              <col />
              <col />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                {[
                  '案件 / 违法时间',
                  '提交',
                  '审核同步',
                  '归档',
                ].map((label) => (
                  <th
                    key={label}
                    className="h-10 border-b px-3 text-xs font-medium text-muted-foreground"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const event = dateParts(item.eventTime);
                return <tr key={item.caseId} data-task-group={item.group} className="border-b align-top last:border-b-0 hover:bg-muted/30">
                  <td className="px-3 py-3">
                    <p className="text-sm font-medium">{item.plate || '未填写车牌'}</p>
                    <time className="mt-1 block text-xs tabular-nums text-muted-foreground" dateTime={item.eventTime}>{event.date} {event.time}</time>
                    {historyRows(item.history)}
                  </td>
                  {(['submit','sync','archive'] as const).map(kind => {
                    const row = item.current[kind];
                    if (!row) return <td key={kind} className="px-3 py-3 text-muted-foreground">—</td>;
                    const status = taskStatus(row);
                    return <td key={kind} className="px-3 py-3">
                      <p className={`mb-1 font-medium ${row.tone === 'attention' ? 'text-amber-900' : row.tone === 'running' ? 'text-primary' : ''}`}>{status}</p>
                      <Result row={row} status={status} />
                      <time className="mt-1 block text-xs tabular-nums text-muted-foreground" dateTime={row.updatedAt}>更新于 {dateParts(row.updatedAt).date.slice(5)} {dateParts(row.updatedAt).time.slice(0,5)}</time>
                      {controls(row)}
                    </td>;
                  })}
                </tr>;
              })}
              {!visible.length ? (
                <tr>
                  <td colSpan={4} className="px-4 py-16 text-center">
                    <div className="flex flex-col items-center gap-2 text-muted-foreground">
                      {loading ? (
                        <LoaderCircle className="size-5 animate-spin" />
                      ) : (
                        <ListChecks className="size-5" />
                      )}
                      <p className="text-sm">
                        {emptyMessage}
                      </p>
                      {query || kind !== 'all' ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setQuery('');
                            setKind('all');
                            setPage(0);
                          }}
                        >
                          清除搜索和类型筛选
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>)}
        </div>
        <footer
          aria-label="任务分页"
          className="flex shrink-0 items-center justify-between gap-3 border-t bg-card px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span>
            {filtered.length
              ? `${current * PAGE_SIZE + 1}–${Math.min((current + 1) * PAGE_SIZE, filtered.length)} / ${filtered.length.toLocaleString('zh-CN')} 个案件`
              : '0 个案件'}
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="上一页任务"
              disabled={current === 0}
              onClick={() => setPage(current - 1)}
            >
              <ChevronLeft />
            </Button>
            <span className="tabular-nums">
              {current + 1} / {pages}
            </span>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="下一页任务"
              disabled={current >= pages - 1}
              onClick={() => setPage(current + 1)}
            >
              <ChevronRight />
            </Button>
          </div>
        </footer>
      </div>
    </section>
  );
}
