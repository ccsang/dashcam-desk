'use client';
import { pluginAttribution } from '../lib/plugins/plugin-attribution';
import { violationShortName } from '../lib/ui/violation-options';
import {requestBackgroundExport} from '../lib/export/background-client';
import {usageIdentity, logUsage, featureUsed, measuredWorkflow} from '../lib/telemetry/client';
import {
  ArchiveDeleteDialog,
  type ArchiveDeleteTarget,
} from './archive-delete-dialog';
import { BatchArchiveDialog } from './batch-archive-dialog';
import { ManualArchiveProgress } from './manual-archive-progress';
import type { ManualArchiveTarget } from '../lib/history/archive-queue';
import { TaskFeedback } from './task-feedback';
import { useAutomaticSubmissions } from './automatic-submissions';
import { caseTaskViews, taskViews } from '../lib/tasks/task-view';
import { caseSubmissionBlock } from '../lib/submission/case-lock';
import { ExportedVideo } from './exported-video';
import { CaseStateBadge } from './case-state-badge';
import { CaseLifecycle } from './case-lifecycle';
import { CaseDateFilter } from './case-date-filter';
import { caseStates, caseStateLabels } from '../lib/history/lifecycle';
import {canTransferOffline,offlineStates} from '../lib/history/lifecycle';
import {OfflineReferralDialog} from './offline-referral-dialog';
/* eslint-disable jsx-a11y/media-has-caption -- Original evidence recordings have no captions. */
import * as React from 'react';
import { ZoomableImage } from './zoomable-image';
import {
  MoreHorizontal,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  ChevronRight,
  ChevronLeft,
  RefreshCw,
  Search,
  FileImage,
  ArrowLeft,
  FolderOpen,
  Copy,
  Archive,
  ZoomIn,
} from 'lucide-react';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from './ui/dialog';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from './ui/dropdown-menu';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from './ui/select';
import type { HistoryListQuery } from '../lib/history/types';
import type { StatisticsFilter } from '../lib/statistics/model';
import { Input } from './ui/input';
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from './ui/table';
import {
  LIBRARY_QUERY_KEY,
  DEFAULT_LIBRARY_QUERY,
  parseLibraryQuery,
  libraryDateBounds,
} from '../lib/ui/library-query';
import {
  formatCaseLocationLines,
  formatCaseTimeParts,
} from '../lib/ui/case-location-display';
import { SubmissionEvidence } from './submission-evidence';
import { CaseSummary } from './case-summary';
import { caseSummaryRows } from '../lib/export/case-summary';
import { ExportFolderButton } from './export-feedback';
import type { ReviewExport } from '../lib/review/document';
import type {
  CaseHistorySummary,
  CaseHistoryDetail,
  HistoryListResponse,
} from '../lib/history/types';
const time = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('zh-CN', {
        hour12: false,
        timeZone: 'Asia/Shanghai',
      })
    : '时间未知';
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const value = (await response.json()) as { error?: { message?: string } };
  if (!response.ok) throw Error(value.error?.message ?? '读取案件失败');
  return value as T;
}
function Preview({
  src,
  name,
  interactive = false,
  onOpen,
  onAvailability,
}: {
  src: string | null;
  name: string;
  interactive?: boolean;
  onOpen?: () => void;
  onAvailability?: (ready: boolean) => void;
}) {
  const [failed, setFailed] = React.useState(false);
  if (src && !failed && onOpen) {
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label={`放大查看${name}`}
        title={`点击放大查看${name}`}
        className={`group relative block w-full cursor-zoom-in overflow-hidden focus-visible:outline-2 focus-visible:outline-ring ${interactive ? 'review-export-frame-image aspect-video bg-[#14161b]' : 'aspect-video rounded bg-muted'}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- Local cached evidence. */}
        <img
          src={src}
          alt={name}
          onLoad={() => onAvailability?.(true)}
          onError={() => { setFailed(true); onAvailability?.(false); }}
          className={`block h-full w-full ${interactive ? 'object-contain' : 'object-cover'}`}
        />
        <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded bg-background/90 p-1 text-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <ZoomIn className="size-3.5" aria-hidden="true" />
        </span>
      </button>
    );
  }
  return src && !failed && interactive ? <ZoomableImage src={src} alt={name} className="review-export-frame-image aspect-video w-full rounded" onError={() => setFailed(true)} /> : src && !failed ? (
    /* eslint-disable-next-line @next/next/no-img-element -- Local cached evidence. */ <img
      src={src}
      alt={name}
      onError={() => setFailed(true)}
      className="aspect-video w-full rounded object-cover"
    />
  ) : (
    <div className={`grid aspect-video place-items-center rounded bg-muted text-muted-foreground ${interactive ? 'review-export-frame-image' : ''}`}>
      <FileImage className="size-5" />
    </div>
  );
}
export function HistoricalExportSummary({
  eventId,
  caseId,
  review = false,
}: {
  eventId: string;
  caseId: string;
  review?: boolean;
}) {
  const [metadata, setMetadata] = React.useState<unknown>(),
    [error, setError] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController();
    void request<unknown>(
      `/api/local/history/${encodeURIComponent(eventId)}/export/${encodeURIComponent(caseId)}/metadata`,
      { signal: controller.signal },
    )
      .then(setMetadata)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [eventId, caseId]);
  const snapshot = metadata && typeof metadata === 'object' && 'plugins' in metadata ? pluginAttribution(metadata.plugins) : undefined;
  const references = snapshot ? [snapshot.source, snapshot.material, snapshot.transport, ...(snapshot.geo ?? []),
    ...(snapshot.plate ?? []), ...(snapshot.judgment ?? [])].filter(entry => entry !== undefined) : [];
  return error ? (
    <p className="text-xs text-destructive">{error}</p>
  ) : metadata ? (
    <>
      <CaseSummary metadata={metadata} compact={!review} review={review} />
      {references.length > 0 && <details className="mt-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">导出时的插件</summary>
        <ul className="mt-1 space-y-1">{references.map(entry => <li key={`${entry.id}:${entry.contentHash}`} title={entry.contentHash}>{entry.name} · {entry.version}</li>)}</ul>
      </details>}
    </>
  ) : (
    <p className="text-xs text-muted-foreground">读取本次导出信息…</p>
  );
}
export function ExportHistoryItem({
  record,
  item,
  latest = false,
  inline = false,
  mygo = false,
  onPreviewReady,
}: {
  record: Pick<CaseHistorySummary,'caseId'|'eventId'|'eventTime'|'violationType'|'road'|'nearbyIntersection'|'workflowState'>;
  item: ReviewExport;
  latest?: boolean;
  inline?: boolean;
  mygo?: boolean;
  onPreviewReady?: (exportId: string, ready: boolean) => void;
}) {
  const queue = useAutomaticSubmissions();
  const deleted = queue.archives.some(
    (job) =>
      job.caseId === record.caseId &&
      job.exportId === item.caseId &&
      job.archive?.state === 'deleted',
  );
  const [expanded, setExpanded] = React.useState(latest),
    [failed, setFailed] = React.useState(false),
    [lightbox, setLightbox] = React.useState<{ src: string; name: string } | null>(null);
  const [videoReady, setVideoReady] = React.useState(false);
  const [readyImages, setReadyImages] = React.useState<Record<string, boolean>>({});
  const previewReady = videoReady && !deleted && Object.values(readyImages).filter(Boolean).length === 3;
  React.useEffect(() => onPreviewReady?.(item.caseId, previewReady), [item.caseId, onPreviewReady, previewReady]);
  React.useEffect(() => () => onPreviewReady?.(item.caseId, false), [item.caseId, onPreviewReady]);
  if (deleted)
    return (
      <div className="space-y-2 border-b py-3">
        <p className="text-sm">
          {time(item.exportedAt)} · 版本 {item.revision}
        </p>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Archive className="size-4" />
          归档材料已清理，案件信息与举报回执保留。
        </p>
        <p className="text-sm">
          {time(record.eventTime)} · {record.violationType ? violationShortName({ name: record.violationType }) : '未填写行为'}
        </p>
        <p className="text-sm text-muted-foreground">
          {record.road} {record.nearbyIntersection}
        </p>
        {!latest ? (
          <SubmissionEvidence
            workspacePaste={false}
            eventId={record.caseId}
            exportId={item.caseId}
          />
        ) : null}
      </div>
    );
  const MaterialContainer = inline ? 'div' : 'details';
  const videoSrc = `/api/local/exports/${encodeURIComponent(record.eventId)}/${encodeURIComponent(item.caseId)}/video`;
  const videoLoaded = () => {
    setVideoReady(true);
    logUsage('output_ready', record.caseId, {feature:'output',action:'load',revision:item.revision});
  };
  const videoPlayed = () => logUsage('output_played', record.caseId, {feature:'output',action:'play',revision:item.revision});
  const videoFailed = () => {
    featureUsed('output','load',record.caseId,{outcome:'failed',reason:'unavailable',revision:item.revision});
    setFailed(true);
    setVideoReady(false);
  };
  return (
    <div className={inline ? "review-export-item" : "space-y-2 border-b py-3"} aria-label={inline ? '实际导出材料' : undefined}>
      {!inline ? <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">{time(item.exportedAt)} · 版本 {item.revision}</span>
        <ExportFolderButton path={item.casePath} />
      </div> : null}

      <MaterialContainer className={inline ? 'review-export-details' : undefined}
        {...(!inline ? {open: expanded} : {})}
        onToggle={(event) => {if (event.currentTarget instanceof HTMLDetailsElement) setExpanded(event.currentTarget.open);}}
      >
        {!inline ? <summary className="text-xs text-primary">{offlineStates.includes(record.workflowState) ? '本次线下材料与视频' : '本次举报信息与视频'}</summary> : null}
        {inline || expanded ? (
          <div className={inline ? "review-export-evidence-layout" : "space-y-4 py-4"}>
            <section className={inline ? 'review-export-video-region' : undefined} aria-label="提交视频">
              {inline && mygo ? <ExportedVideo key={videoSrc} src={videoSrc} autoPlay onLoaded={videoLoaded} onPlay={videoPlayed} onError={videoFailed} /> : (
                <video controls preload={inline ? 'auto' : 'metadata'} autoPlay={inline} playsInline aria-label="实际导出的视频" src={videoSrc}
                  onPlay={videoPlayed} onLoadedData={videoLoaded} onError={videoFailed}
                  className="block min-h-0 w-full rounded-md object-contain" />
              )}
              {failed ? <p role="alert" className="text-sm text-destructive">导出视频不可读取，请检查导出文件夹是否被移动。</p> : null}
            </section>
            <div className={inline ? 'review-export-frames' : 'grid grid-cols-3 gap-2'} aria-label="已导出三张证据图">
              {(['before', 'during', 'after'] as const).map((role, i) => {
                const label = ['事发前', '关键画面', '事发后'][i];
                const src = `/api/local/history/${record.caseId}/export/${item.caseId}/${role}`;
                return (
                <div key={role} className={inline ? 'review-export-frame' : undefined}>
                  <Preview
                    interactive={inline}
                    src={src}
                    name={label}
                    onOpen={() => setLightbox({ src, name: label })}
                    onAvailability={onPreviewReady ? ready => setReadyImages(previous => ({ ...previous, [role]: ready })) : undefined}
                  />
                  <p className={inline ? 'review-export-frame-label' : 'mt-1 text-center text-xs text-muted-foreground'}>
                    {label}
                  </p>
                </div>
                );
              })}
            </div>
            <Dialog open={Boolean(lightbox)} onOpenChange={(open) => { if (!open) setLightbox(null); }}>
              <DialogContent className="sm:max-w-5xl">
                <DialogTitle>{lightbox?.name}</DialogTitle>
                {lightbox ? (
                  <ZoomableImage
                    src={lightbox.src}
                    alt={`${lightbox.name}原图`}
                    className="h-[72vh] w-full rounded-md"
                    controls
                  />
                ) : null}
                <div className="flex justify-end">
                  <Button type="button" variant="outline" onClick={() => setLightbox(null)}>
                    关闭
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            {!inline ? <HistoricalExportSummary
              eventId={record.caseId}
              caseId={item.caseId}
            /> : null}
            {!latest && !inline ? (
              <SubmissionEvidence
                key={item.caseId}
                workspacePaste={false}
                eventId={record.caseId}
                exportId={item.caseId}
              />
            ) : null}
          </div>
        ) : null}
      </MaterialContainer>
    </div>
  );
}
function addStatisticsFilter(query: URLSearchParams, filter: StatisticsFilter) {
  query.set('statisticsDimension', filter.dimension);
  query.set('statisticsKey', filter.key);
  query.set('statisticsMonth', filter.month);
}
export function CaseLibrary({
  mygo = false,
  compactActions = false,
  backgroundExport = false,
  refreshKey,
  onReview,
  onImport,
  onImportFiles,
  onDetailChange,
  initialDetail,
  initialExportId,
  statisticsFilter,
  onClearStatistics,
  onTasks,
}: {
  refreshKey: number;
  mygo?: boolean;
  compactActions?: boolean;
  backgroundExport?: boolean;
  onReview: (
    event: unknown,
    intent?: 'review' | 'export',
    queue?: string[],
    mode?: 'review' | 'browse',
  ) => void;
  onImport: () => void;
  onImportFiles?: () => void;
  onDetailChange?: (open: boolean) => void;
  initialDetail?: CaseHistoryDetail;
  initialExportId?: string;
  statisticsFilter?: StatisticsFilter | null;
  onClearStatistics?: () => void;
  onTasks?: () => void;
}) {
  const submissions = useAutomaticSubmissions();
  const archiveByCase = React.useMemo(() => {
    const result = new Map<
      string,
      NonNullable<(typeof submissions.jobs)[number]['archive']>
    >();
    for (const job of submissions.archives.toReversed()) {
      const key = `${job.caseId}:${job.exportId}`;
      if (job.archive && !result.has(key)) result.set(key, job.archive);
    }
    return result;
  }, [submissions.archives]);
  const [archiveTargets, setArchiveTargets] = React.useState<
    ManualArchiveTarget[]
  >([]);
  const [deleteTargets, setDeleteTargets] = React.useState<
    ArchiveDeleteTarget[]
  >([]);
  const [offlineTargets,setOfflineTargets]=React.useState<{caseId:string;plate?:string}[]>([]);
  const [search, setSearch] = React.useState(''),
    [date, setDate] = React.useState(''),
    [toDate, setToDate] = React.useState(''),
    [batchId, setBatchId] = React.useState(''),
    [status, setStatus] = React.useState('all'),
    [offset, setOffset] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(30);
  const [sort, setSort] =
    React.useState<NonNullable<HistoryListQuery['sort']>>('eventTime');
  const [direction, setDirection] = React.useState<'asc' | 'desc'>('desc');
  const [checked, setChecked] = React.useState<string[]>([]);
  const [managing, setManaging] = React.useState(false);
  const taskByCase = React.useMemo(() => new Map(
    caseTaskViews(taskViews(submissions.jobs, submissions.archiveJobs)).map(item => [item.caseId, item]),
  ), [submissions.jobs, submissions.archiveJobs]);
  const mutationLock = React.useRef(false);
  const [data, setData] = React.useState<HistoryListResponse | null>(null),
    [loading, setLoading] = React.useState(true),
    [error, setError] = React.useState(''),
    [reload, setReload] = React.useState(0);
  const [detail, setDetail] = React.useState<CaseHistoryDetail | null>(initialDetail ?? null),
    [busy, setBusy] = React.useState(false),
    [message, setMessage] = React.useState('');
  const [exportFailureCaseId, setExportFailureCaseId] = React.useState<
    string | null
  >(null);
  const [libraryExportId, setLibraryExportId] = React.useState<string | null>(null);
  const currentLibraryExportId = React.useRef<string | null>(null);
  const notifiedLibraryExports = React.useRef(new Set<string>());
  const [queryRestored, setQueryRestored] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      let saved = DEFAULT_LIBRARY_QUERY;
      try {
        if (!statisticsFilter)
          saved = parseLibraryQuery(
            window.evidenceDesktop?.getLibraryQuery
              ? await window.evidenceDesktop.getLibraryQuery()
              : localStorage.getItem(LIBRARY_QUERY_KEY),
          );
      } catch {
        /* Storage may be unavailable. */
      }
      // oxlint-disable-next-line react/react-compiler -- Restore browser storage after hydration, once.
      if (cancelled) return;
      setSearch(saved.search);
      setDate(saved.date);
      setToDate(saved.toDate ?? '');
      setBatchId(saved.batchId ?? '');
      setStatus(saved.status);
      setOffset(saved.offset);
      setPageSize(saved.pageSize ?? 30);
      setSort(saved.sort ?? 'eventTime');
      setDirection(saved.direction ?? 'desc');
      setQueryRestored(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [statisticsFilter]);
  React.useEffect(() => {
    if (!queryRestored || statisticsFilter) return;
    try {
      const serialized = JSON.stringify({
        search,
        date,
        toDate,
        batchId,
        status,
        pageSize,
        sort,
        direction,
        submission: 'all',
        offset,
      });
      localStorage.setItem(LIBRARY_QUERY_KEY, serialized);
      void window.evidenceDesktop
        ?.setLibraryQuery?.(serialized)
        .catch(() => {});
    } catch {
      /* Filters still work in memory. */
    }
  }, [
    queryRestored,
    search,
    date,
    toDate,
    batchId,
    status,
    offset,
    pageSize,
    sort,
    direction,
    statisticsFilter,
  ]);
  const listAnchor = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (detail || loading || !data || !listAnchor.current) return;
    const element = document.getElementById(`case-row-${listAnchor.current}`);
    element?.scrollIntoView({ block: 'nearest' });
  }, [detail, loading, data]);
  const selection = React.useRef(0);
  const selectedCaseId = detail?.case.caseId;
  React.useEffect(() => {
    if (!selectedCaseId) return;
    const controller = new AbortController();
    void request<CaseHistoryDetail>(
      `/api/local/history/${encodeURIComponent(selectedCaseId)}`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted) setDetail(value);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [refreshKey, selectedCaseId]);
  React.useEffect(() => {
    const controller = new AbortController();
    if (!queryRestored) return;
    // Prevent operations on the previous result while a filter change is debounced.
    // oxlint-disable-next-line react/react-compiler -- Synchronize request lifecycle before debounce.
    setLoading(true);
    setChecked([]);
    setError('');
    const timer = setTimeout(() => {
      const query = new URLSearchParams({
        search,
        ...(status === 'all' ? {} : { stage: status }),
        ...(batchId ? { batchId } : {}),
        sort,
        direction,
        limit: String(pageSize),
        offset: String(offset),
      });
      if (statisticsFilter) addStatisticsFilter(query, statisticsFilter);
      if (date) {
        const bounds = libraryDateBounds(date, toDate);
        query.set('from', bounds.from);
        query.set('before', bounds.before);
      }
      void request<HistoryListResponse>(`/api/local/history?${query}`, {
        signal: controller.signal,
      })
        .then((value) => {
          if (!controller.signal.aborted) {
            setData(value);
            if (offset >= value.total && offset > 0)
              setOffset(
                Math.max(
                  0,
                  Math.floor((value.total - 1) / pageSize) * pageSize,
                ),
              );
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    queryRestored,
    search,
    date,
    toDate,
    batchId,
    status,
    offset,
    pageSize,
    sort,
    direction,
    reload,
    refreshKey,
    statisticsFilter,
  ]);
  const applyCommand = async (
    rows: CaseHistorySummary[],
    command: 'ignore' | 'restore',
  ) => {
    if (mutationLock.current || busy || loading) return;
    mutationLock.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    featureUsed('library',command,'desktop',{source:'library',count:rows.length});
    const failed: string[] = [];
    const reasons: string[] = [];
    try {
      for (const row of rows) {
        try {
          const state = await request<{
            revision: number;
            workflowState: string;
          }>(`/api/local/history/${encodeURIComponent(row.caseId)}/state`);
          if (state.workflowState !== row.workflowState)
            throw new Error('状态已改变，请刷新后重试');
          await request(
            `/api/local/history/${encodeURIComponent(row.caseId)}/command`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                revision: state.revision,
                usage: usageIdentity(row.caseId, 'library'), requestId: crypto.randomUUID(),
                command,
              }),
            },
          );
        } catch (e) {
          failed.push(row.caseId);
          reasons.push(
            `${row.plate || time(row.eventTime)}：${e instanceof Error ? e.message : '操作失败'}`,
          );
        }
      }
      featureUsed('library',command,'desktop',{source:'library',outcome:failed.length?'failed':'success',
        counts:{selected:rows.length,results:rows.length-failed.length}});
      setChecked(failed);
      setMessage(
        `已${command === 'ignore' ? '忽略' : '恢复'} ${rows.length - failed.length} 项${failed.length ? `，${failed.length} 项未完成` : ''}`,
      );
      if (reasons.length) setError(reasons.slice(0, 3).join('；'));
      // Refresh without discarding the per-item failure feedback.
      const query = new URLSearchParams({
        search,
        sort,
        direction,
        limit: String(pageSize),
        offset: String(offset),
        ...(status === 'all' ? {} : { stage: status }),
        ...(batchId ? { batchId } : {}),
      });
      if (statisticsFilter) addStatisticsFilter(query, statisticsFilter);
      if (date) {
        const bounds = libraryDateBounds(date, toDate);
        query.set('from', bounds.from);
        query.set('before', bounds.before);
      }
      const updated = await request<HistoryListResponse>(
        `/api/local/history?${query}`,
      );
      setData(updated);
      if (offset >= updated.total && offset > 0)
        setOffset(
          Math.max(0, Math.floor((updated.total - 1) / pageSize) * pageSize),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : '刷新失败，请重试');
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };
  const selectedRows =
    data?.cases.filter((row) => checked.includes(row.caseId)) ?? [];
  const canIgnore = (row: CaseHistorySummary) =>
    ['unreviewed', 'awaiting_export', 'awaiting_submission'].includes(
      row.workflowState,
    );
  const open = async (
    row: CaseHistorySummary,
    enter = false,
    intent?: 'review' | 'export',
  ) => {
    const action = enter ? 'open' : 'view';
    featureUsed(enter?'navigation':'case_detail',action,row.caseId,{source:'library'});
    listAnchor.current = row.caseId;
    const seq = ++selection.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const value = await measuredWorkflow(enter?'navigation':'case_detail',action,row.caseId,
        ()=>request<CaseHistoryDetail>(`/api/local/history/${encodeURIComponent(row.caseId)}`),
        {source:'library'},received=>enter && received.offline ? {outcome:'blocked',reason:'unavailable'} : {});
      if (
        seq === selection.current &&
        enter &&
        value.event &&
        !value.offline &&
        !value.case.ignored
      ) {
        const query = new URLSearchParams({
          search,
          sort,
          direction,
          ...(status === 'all' ? {} : { stage: status }),
          ...(batchId ? { batchId } : {}),
        });
        if (statisticsFilter) addStatisticsFilter(query, statisticsFilter);
        if (date) {
          const bounds = libraryDateBounds(date, toDate);
          query.set('from', bounds.from);
          query.set('before', bounds.before);
        }
        const queue = await request<{ ids: string[] }>(
          `/api/local/history/queue?${query}`,
        );
        if (seq === selection.current)
          onReview(
            value.event,
            intent ??
              (value.case.workflowState === 'unreviewed' || offlineStates.includes(value.case.workflowState) ? 'review' : 'export'),
            queue.ids,
            value.case.workflowState === 'unreviewed' ? 'review' : 'browse',
          );
        return;
      }
      if (seq === selection.current) {
        setDetail(value);
        onDetailChange?.(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '打开失败');
    } finally {
      if (seq === selection.current) setBusy(false);
    }
  };
  React.useEffect(() => {
    if (!libraryExportId) return;
    const controller = new AbortController();
    const isCurrent = () =>
      !controller.signal.aborted && currentLibraryExportId.current === libraryExportId;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const value = await request<import('../lib/export/review-job').ReviewExportJob>(
          '/api/local/export-requests/' + libraryExportId, {signal:controller.signal, priority:'low'});
        if (!isCurrent()) return;
        setMessage(`${value.label || '案件'} · ${value.stage}`);
        if (value.status !== 'running') {
          if (selectedCaseId === value.caseId) {
            const latest = await request<CaseHistoryDetail>(`/api/local/history/${value.caseId}`, {signal:controller.signal}).catch(()=>null);
            if (!isCurrent()) return;
            if (latest)
              setDetail(current => current?.case.caseId === value.caseId ? latest : current);
          }
          currentLibraryExportId.current = null;
          setLibraryExportId(null);
          setReload(n => n + 1);
          const success = value.status === 'complete';
          if (!success) setExportFailureCaseId(value.caseId);
          if (!notifiedLibraryExports.current.has(value.requestId)) {
            notifiedLibraryExports.current.add(value.requestId);
            void window.evidenceDesktop
              ?.notifyExport?.({ success, label: value.label || '当前案件' })
              .catch(() => {});
          }
          return;
        }
      } catch { /* Keep watching the existing export through temporary disconnects. */ }
      if (isCurrent()) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [libraryExportId, selectedCaseId]);
  const exportDirect = async (row: CaseHistorySummary) => {
    if (mutationLock.current || busy || loading) return;
    mutationLock.current = true;
    setBusy(true);
    setError('');
    setExportFailureCaseId(null);
    setMessage(`正在导出 ${row.plate || time(row.eventTime)}…`);
    let finished = false;
    const poll = backgroundExport ? undefined : window.setInterval(() => {
      void request<
        Array<{ caseId: string; running?: boolean; stage?: string }>
      >('/api/local/export-jobs')
        .then((jobs) => {
          const job = jobs.find((item) => item.caseId === row.caseId);
          if (!finished && job?.running)
            setMessage(
              `${row.plate || time(row.eventTime)} · ${job.stage || '正在导出'}`,
            );
        })
        .catch(() => {});
    }, 1200);
    try {
      const value = await request<CaseHistoryDetail>(
        `/api/local/history/${encodeURIComponent(row.caseId)}`,
      );
      const review = value.review;
      if (!review || review.draft.status !== 'confirmed')
        throw Error('请先完成研判，再导出证据包。');
      if (value.offline) throw Error('原片离线，请连接存储卡后重试。');
      const draft = review.draft;
      if (backgroundExport) {
        const task = await requestBackgroundExport(row.caseId, review.revision, 'library');
        setMessage(`${task.label || '案件'} · ${task.stage}`);
        currentLibraryExportId.current = task.requestId;
        setLibraryExportId(task.requestId);
        return;
      }
      await request<{ casePath: string }>('/api/local/export-case', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          photoId: row.caseId,
          reviewRevision: review.revision,
          usage:usageIdentity(row.caseId,'library'),
          videoId: draft.videoId,
          eventTime: draft.eventTime,
          eventOffsetSeconds:
            (Date.parse(draft.eventTime) - Date.parse(draft.videoStartTime)) /
            1000,
          videoDurationSeconds: draft.videoDurationSeconds,
        }),
      });
      setMessage(`导出成功：${row.plate || time(row.eventTime)}`);
      void window.evidenceDesktop
        ?.notifyExport({ success: true, label: row.plate || '当前案件' })
        .catch(() => {});
      setReload((n) => n + 1);
      if (detail?.case.caseId === row.caseId) {
        void request<CaseHistoryDetail>(
          `/api/local/history/${encodeURIComponent(row.caseId)}`,
        )
          .then(setDetail)
          .catch(() => {});
      }
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : '导出失败，请重试。',
      );
      setMessage('');
      setExportFailureCaseId(row.caseId);
      void window.evidenceDesktop
        ?.notifyExport({ success: false, label: row.plate || '当前案件' })
        .catch(() => {});
    } finally {
      finished = true;
      window.clearInterval(poll);
      mutationLock.current = false;
      setBusy(false);
    }
  };
  const reselectEvidence = async (row: CaseHistorySummary) => {
    if (mutationLock.current || busy) return;
    mutationLock.current = true;
    setBusy(true);
    setError('');
    try {
      const path = `/api/local/history/${encodeURIComponent(row.caseId)}`;
      const state = await request<{ revision: number }>(`${path}/state`);
      const updated = await request<CaseHistoryDetail>(`${path}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          command: 'reselect_evidence',
          revision: state.revision,
          usage: usageIdentity(row.caseId, 'library'), requestId: crypto.randomUUID(),
        }),
      });
      setDetail(null);
      onDetailChange?.(false);
      setReload(n => n + 1);
      onReview(updated.event, 'review', [row.caseId], 'review');
    } catch (e) {
      setError(e instanceof Error ? e.message : '重新选材失败');
    } finally {
      mutationLock.current = false;
      setBusy(false);
    }
  };
  const copy = async (text: string, caseId: string) => {
    try {
      await measuredWorkflow('case_detail','copy',caseId,()=>navigator.clipboard.writeText(text),{source:'library'});
      setMessage('已复制');
    } catch {
      setMessage('复制失败，请手动选择文本复制');
    }
  };
  if (detail) {
    const record = detail.case,
      history = detail.review?.exports ?? [];
    const offlineFeedback = offlineStates.includes(record.workflowState);
    const focusedExport = record.caseId === initialDetail?.case.caseId
      ? history.find(item => item.caseId === initialExportId) : undefined;
    const receiptExport = focusedExport ?? history.at(-1);
    const reportText = caseSummaryRows({
      eventTime: record.eventTime ?? '',
      plate: record.plate,
      road: record.road,
      nearbyIntersection: record.nearbyIntersection,
      violationType: record.violationType,
      ...detail.review?.draft.fields,
      upload: { file: 'upload.mp4' },
    })
      .filter((row) => row.key !== 'attachment')
      .map((row) => `${row.label}：${row.value}`)
      .join('\n');
    return (
      <section
        aria-label="历史案件详情"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="shrink-0 space-y-3 border-b bg-background pb-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="ghost"
              onClick={() => {
                selection.current++;
                setDetail(null);
                onDetailChange?.(false);
                setMessage('');
              }}
            >
              <ArrowLeft />
              返回案件库
            </Button>
            <h2 className="text-lg font-semibold">
              {record.plate || '未选择车牌'}
            </h2>
            <CaseStateBadge state={record.workflowState} />
            <Button
              className="ml-auto"
              disabled={
                busy ||
                (record.workflowState !== 'rejected' &&
                  (!detail.event || !(detail.event as { match?: unknown }).match || detail.offline))
              }
              onClick={() => record.workflowState === 'rejected'
                ? void reselectEvidence(record)
                : void open(detail.case, true, 'review')}
            >
              {record.workflowState === 'rejected' ? '重新选材' : '继续研判'}
              <ChevronRight />
            </Button>
          </div>
          {record.workflowState === 'rejected' ? (
            <p className="text-sm text-muted-foreground">
              重新选择证据图并核对视频范围，复核新材料后再次提交。上一轮材料、回执和审核记录会保留。
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <span className="text-sm font-medium text-primary">导出与提交</span>
            <Button
              variant="outline"
              disabled={busy || !detail.event || detail.offline}
              onClick={() => void exportDirect(detail.case)}
            >
              {busy ? '正在导出…' : history.length ? '重新导出' : '导出证据包'}
            </Button>
          </div>
          {error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            >
              <span>{exportFailureCaseId ? '导出失败：' : ''}{error}</span>
              {exportFailureCaseId === record.caseId ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void open(record, true, 'review')}
                >
                  打开研判调整
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        <section
          aria-label="案件材料与回执"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users must be able to scroll this independent evidence region.
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-5">
              {!history.length ? (
                <div className="w-full">
                  <Preview
                    key={record.thumbnailUrl}
                    src={record.thumbnailUrl}
                    name="案件证据预览"
                  />
                </div>
              ) : null}
              {detail.offline ? (
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span>
                    {archiveByCase.get(
                      `${record.caseId}:${history.at(-1)?.caseId}`,
                    )?.state === 'deleted'
                      ? '原片离线 · 归档材料已清理，回执仍可查看'
                      : '原片离线 · 已导出素材仍可查看'}
                  </span>
                  <Button size="sm" variant="outline" onClick={onImport}>
                    <FolderOpen />
                    连接存储卡
                  </Button>
                </div>
              ) : null}
              <div className="border-t pt-4">
                <h3 className="mb-3 text-sm font-medium">
                  {history.length ? '已导出' : '尚未导出'}
                </h3>
                {history.length ? (
                  history.toReversed().sort((a,b) => Number(b.caseId === focusedExport?.caseId) - Number(a.caseId === focusedExport?.caseId))
                    .map((item, index) => (
                      <ExportHistoryItem
                        mygo={mygo}
                        latest={index === 0}
                        key={item.caseId}
                        record={record}
                        item={item}
                      />
                    ))
                ) : (
                  <p className="text-sm text-muted-foreground">
                    还没有导出文件。
                  </p>
                )}
              </div>
            </div>
            <aside className="self-start space-y-5 rounded-md border bg-card p-5">
              {receiptExport && !offlineFeedback ? (
                <SubmissionEvidence
                  key={`${record.caseId}:${receiptExport.caseId}`}
                  eventId={record.caseId}
                  exportId={receiptExport.caseId}
                  onSaved={() => {
                    void open(record);
                    setReload((n) => n + 1);
                  }}
                />
              ) : null}
              {!history.length && !offlineFeedback ? (
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">待导出信息</h3>
                  <pre className="whitespace-pre-wrap font-sans text-sm leading-7">
                    {reportText}
                  </pre>
                  <Button
                    variant="outline"
                    onClick={() => void copy(reportText,record.caseId)}
                  >
                    <Copy />
                    复制举报信息
                  </Button>
                </div>
              ) : null}
              <CaseLifecycle
                key={record.caseId}
                eventId={record.caseId}
                refresh={reload}
                disabled={busy}
                onAdditionalCase={updated => {
                  setDetail(null);
                  onDetailChange?.(false);
                  setReload(n => n + 1);
                  onReview(updated.event, 'review', [updated.case.caseId], 'review');
                }}
                onChanged={() => {
                  void open(record);
                  setReload((n) => n + 1);
                }}
              />
              {message ? (
                <output className="block text-sm text-primary">
                  {message}
                </output>
              ) : null}
            </aside>
          </div>
        </section>
      </section>
    );
  }
  const renderMygoSortHead = (
    key: NonNullable<HistoryListQuery['sort']>,
    label: string,
  ) => {
    const active = sort === key;
    return (
      <th
        scope="col"
        aria-sort={
          active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'
        }
      >
        <button
          type="button"
          className="mygo-sort-button"
          data-active={active || undefined}
          disabled={busy}
          onClick={() => {
            featureUsed('library', 'sort', 'desktop', { source: 'library' });
            setSort(key);
            setDirection(active && direction === 'desc' ? 'asc' : 'desc');
            setOffset(0);
          }}
        >
          <span>{label}</span>
          {active ? (
            direction === 'asc' ? (
              <ArrowUp className="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <ArrowDown className="size-3 shrink-0" aria-hidden="true" />
            )
          ) : null}
        </button>
      </th>
    );
  };
  const rowActions = (row: CaseHistorySummary) => (
    <div className="flex shrink-0 items-center justify-end gap-1">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() =>
          row.workflowState === 'rejected'
            ? void reselectEvidence(row)
            : row.workflowState === 'awaiting_export'
            ? void exportDirect(row)
            : void open(row, row.workflowState === 'unreviewed' || (mygo && Boolean(row.exports.length)),
                  mygo && row.exports.length && row.workflowState !== 'unreviewed' ? 'export' : 'review')
        }
      >
        {row.workflowState === 'rejected'
          ? '重新选材'
          : row.workflowState === 'unreviewed'
          ? '研判'
          : row.workflowState === 'awaiting_export'
            ? '导出'
            : offlineStates.includes(row.workflowState) ? '线下材料' : mygo && row.exports.length ? '导出成品' : '查看材料'}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={`更多操作 ${row.plate || time(row.eventTime)}`}
            />
          }
        >
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {(!compactActions || row.workflowState !== 'unreviewed') && <DropdownMenuItem
            onClick={() => void open(row, true, 'review')}
            disabled={row.ignored}
          >
            打开研判
          </DropdownMenuItem>}
          {(!compactActions || ['unreviewed','rejected','awaiting_export'].includes(row.workflowState)) && <DropdownMenuItem onClick={() => void open(row)}>
            材料与回执
          </DropdownMenuItem>}
          {canTransferOffline(row.workflowState) ? <DropdownMenuItem onClick={()=>setOfflineTargets([{caseId:row.caseId,plate:row.plate}])}>转线下反馈…</DropdownMenuItem> : null}
          {(!compactActions || row.workflowState !== 'awaiting_export') && <DropdownMenuItem
            onClick={() => void exportDirect(row)}
            disabled={
              row.ignored || row.workflowState === 'unreviewed' || offlineStates.includes(row.workflowState)
            }
          >
            导出证据
          </DropdownMenuItem>}
          {archiveByCase.get(
            `${row.caseId}:${row.exports.at(-1)?.caseId}`,
          )?.state === 'succeeded' ? (
            <DropdownMenuItem
              onClick={() =>
                setDeleteTargets([
                  {
                    caseId: row.caseId,
                    exportId: row.exports.at(-1)!.caseId,
                    plate: row.plate,
                  },
                ])
              }
            >
              删除归档材料…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          {row.workflowState === 'ignored' ? (
            <DropdownMenuItem
              onClick={() =>
                void applyCommand([row], 'restore')
              }
            >
              恢复案件
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              disabled={!canIgnore(row)}
              onClick={() => void applyCommand([row], 'ignore')}
            >
              忽略案件
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  return (
    <section
      aria-label="案件库"
      className={`case-library flex min-h-0 flex-1 flex-col gap-3 [&>div]:shrink-0 ${mygo ? 'mygo-library' : ''}`}
    >
      <OfflineReferralDialog open={offlineTargets.length>0} onOpenChange={value=>{if(!value)setOfflineTargets([]);}} cases={offlineTargets} onSaved={()=>{setChecked([]);setReload(n=>n+1);}} />
      <fieldset disabled={busy} className="contents">
        <div className="case-library-filters flex shrink-0 flex-wrap items-center gap-2">
          <div className={`relative min-w-48 flex-1 ${mygo ? 'mygo-library-search' : ''}`}>
            <Search className="absolute left-3 top-2.5 size-4 text-muted-foreground" />
            <Input
              aria-label="搜索案件"
              placeholder="搜索车牌、地点"
              className="pl-9"
              value={search}
              onBlur={() => {if (search) featureUsed('library','search','desktop',{source:'library'});}}
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </div>
          <CaseDateFilter
            from={date}
            to={toDate}
            onChange={(from, to) => {
              featureUsed('library','filter','desktop',{source:'library'});
              setDate(from);
              setToDate(to);
              setOffset(0);
            }}
          />
          {batchId ? (
            <Button
              variant="secondary"
              onClick={() => {
                setBatchId('');
                setOffset(0);
              }}
            >
              本次导入 ×
            </Button>
          ) : null}
          {statisticsFilter ? (
            <Button
              variant="secondary"
              className="max-w-96"
              onClick={onClearStatistics}
              title="取消统计筛选，恢复案件库筛选"
            >
              <span className="truncate">
                {statisticsFilter.month === 'all'
                  ? '全部时间'
                  : statisticsFilter.month}{' '}
                · {statisticsFilter.label}
              </span>
              <span aria-hidden="true">×</span>
            </Button>
          ) : null}
          <Select value={status} items={[{value: 'all', label: '全部状态'}, ...caseStates.map(key => ({value: key, label: caseStateLabels[key]}))]}
            onValueChange={key => {if (key) {
              featureUsed('library','filter','desktop',{source:'library'});
              setStatus(key); setOffset(0);
            }}}>
            <SelectTrigger aria-label="研判状态筛选" className="case-status-filter min-w-32 bg-card"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem>
              {caseStates.map(key => <SelectItem key={key} value={key}>{caseStateLabels[key]}</SelectItem>)}
            </SelectContent>
          </Select>
          {mygo ? (
            <div className="mygo-library-toolbar-actions">
              <Button
                variant="ghost"
                size="icon"
                title="刷新案件库"
                aria-label="刷新案件库"
                disabled={loading}
                onClick={() => setReload((n) => n + 1)}
              >
                <RefreshCw className={loading ? 'animate-spin' : ''} />
              </Button>
              <Button onClick={onImport}><FolderOpen />导入素材</Button>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              title="刷新案件库"
              aria-label="刷新案件库"
              disabled={loading}
              onClick={() => setReload((n) => n + 1)}
            >
              <RefreshCw className={loading ? 'animate-spin' : ''} />
            </Button>
          )}
        </div>
      </fieldset>
      {error ? (
        <div
          role="alert"
          className="flex items-center gap-3 text-sm text-destructive"
        >
          <span>
            {exportFailureCaseId ? '导出失败：' : ''}
            {error}
          </span>
          {exportFailureCaseId &&
          data?.cases.find((row) => row.caseId === exportFailureCaseId) ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void open(
                  data.cases.find((row) => row.caseId === exportFailureCaseId)!,
                  true,
                  'review',
                )
              }
            >
              打开研判调整
            </Button>
          ) : (
            <Button variant="outline" onClick={() => setReload((n) => n + 1)}>
              重试
            </Button>
          )}
        </div>
      ) : null}
      {message ? (
        <output className="text-sm text-muted-foreground">{message}</output>
      ) : null}
      <ManualArchiveProgress onTasks={onTasks} />
      {archiveTargets.length ? (
        <BatchArchiveDialog
          targets={archiveTargets}
          onClose={() => setArchiveTargets([])}
        />
      ) : null}
      <ArchiveDeleteDialog
        targets={deleteTargets}
        onClose={() => setDeleteTargets([])}
      />
      {checked.length ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5"
          aria-label="批量操作"
        >
          <span className="mr-2 text-sm">已选 {checked.length} 项（本页）</span>
          <Button
            size="sm"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every((row) =>
                ['awaiting_export', 'awaiting_submission'].includes(row.workflowState) &&
                !caseSubmissionBlock(submissions.jobs, row.caseId),
              )
            }
            onClick={() =>
              submissions.request(
                selectedRows.map((row) => row.caseId),
                'submit',
              )
            }
          >
            提交审核
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every((row) =>
                ['awaiting_review', 'approved', 'rejected'].includes(
                  row.workflowState,
                ),
              )
            }
            onClick={() =>
              submissions.request(
                selectedRows.map((row) => row.caseId),
                'sync',
              )
            }
          >
            同步状态
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every(
                (row) =>
                  row.exports.length > 0 &&
                  !['queued', 'archiving', 'deleted'].includes(
                    archiveByCase.get(
                      `${row.caseId}:${row.exports.at(-1)?.caseId}`,
                    )?.state ?? '',
                  ),
              )
            }
            onClick={() =>
              setArchiveTargets(
                selectedRows.map((row) => ({
                  caseId: row.caseId,
                  exportId: row.exports.at(-1)!.caseId,
                })),
              )
            }
          >
            <Archive />
            手动归档并清理…
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy||loading||!selectedRows.length||!selectedRows.every(row=>canTransferOffline(row.workflowState))}
            onClick={()=>setOfflineTargets(selectedRows.map(row=>({caseId:row.caseId,plate:row.plate})))}
          >转线下反馈</Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every(canIgnore)
            }
            onClick={() => void applyCommand(selectedRows, 'ignore')}
          >
            忽略
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every((row) => row.workflowState === 'ignored')
            }
            onClick={() => void applyCommand(selectedRows, 'restore')}
          >
            恢复
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy ||
              loading ||
              !selectedRows.length ||
              !selectedRows.every(
                (row) =>
                  archiveByCase.get(
                    `${row.caseId}:${row.exports.at(-1)?.caseId}`,
                  )?.state === 'succeeded',
              )
            }
            onClick={() =>
              setDeleteTargets(
                selectedRows.map((row) => ({
                  caseId: row.caseId,
                  exportId: row.exports.at(-1)!.caseId,
                  plate: row.plate,
                })),
              )
            }
          >
            删除归档材料…
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setChecked([])}
          >
            取消选择
          </Button>
          {busy ? (
            <TaskFeedback label="正在处理所选案件" />
          ) : !selectedRows.every(canIgnore) &&
            !selectedRows.every((row) => row.workflowState === 'ignored') ? (
            <span className="text-xs text-muted-foreground">
              操作按所选案件状态启用
            </span>
          ) : null}
        </div>
      ) : null}
      {loading ? (
        <div className="flex justify-center py-16">
          <TaskFeedback label="读取案件库" />
        </div>
      ) : data?.cases.length ? (mygo ? (
        <div
          className="mygo-case-list min-h-0 flex-1 !shrink"
          role="region"
          aria-label="案件列表"
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users must be able to scroll the case list container.
          tabIndex={0}
        >
          <table className="mygo-case-table">
            <colgroup>
              {managing ? <col className="mygo-col-select" /> : null}
              <col className="mygo-col-plate" />
              <col className="mygo-col-time" />
              <col className="mygo-col-status" />
              <col className="mygo-col-violation" />
              <col className="mygo-col-location" />
              <col className="mygo-col-actions" />
            </colgroup>
            <thead>
              <tr>
                {managing ? (
                  <th scope="col" className="mygo-col-select-cell">
                    <Checkbox
                      id="mygo-select-page"
                      aria-label="选择本页全部案件"
                      disabled={busy}
                      checked={selectedRows.length === data.cases.length}
                      indeterminate={
                        selectedRows.length > 0 &&
                        selectedRows.length < data.cases.length
                      }
                      onCheckedChange={(value) =>
                        setChecked(
                          value ? data.cases.map((row) => row.caseId) : [],
                        )
                      }
                    />
                  </th>
                ) : null}
                {renderMygoSortHead('plate', '车牌')}
                {renderMygoSortHead('eventTime', '事发时间')}
                <th scope="col">状态与进展</th>
                {renderMygoSortHead('violationType', '举报行为')}
                {renderMygoSortHead('road', '案发地点')}
                <th scope="col" className="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {data.cases.map((row) => {
                const task = taskByCase.get(row.caseId);
                const tasks = task ? Object.values(task.current) : [];
                const current =
                  tasks.find((item) => item.group === 'attention') ??
                  tasks.find((item) => item.group === 'running');
                const submissionBlock = caseSubmissionBlock(
                  submissions.jobs,
                  row.caseId,
                );
                const lastExport = row.exports.at(-1);
                const receipt = row.submission.receipt;
                const reason =
                  submissionBlock?.state === 'uncertain'
                    ? '提交结果待核对'
                    : current?.message || row.platformReview?.note;
                const tone =
                  submissionBlock?.state === 'uncertain' ||
                  row.workflowState === 'rejected'
                    ? 'attention'
                    : current?.tone;
                const loc = formatCaseLocationLines(
                  row.road,
                  row.nearbyIntersection,
                );
                const timeParts = formatCaseTimeParts(time(row.eventTime));
                const plateLabel = row.plate || '车牌待确认';
                const statusText =
                  reason ||
                  (receipt
                    ? `回执 ${receipt}`
                    : lastExport
                      ? `成品 ${lastExport.revision} 已导出`
                      : '原片离线');
                const showStatusLine = Boolean(
                  reason || receipt || lastExport || !row.sourceAvailable,
                );
                return (
                  <tr
                    key={row.caseId}
                    id={`case-row-${row.caseId}`}
                    className="mygo-case-row"
                    data-state={
                      checked.includes(row.caseId) ? 'selected' : undefined
                    }
                    data-workflow-state={row.workflowState}
                  >
                    {managing ? (
                      <td className="mygo-col-select-cell">
                        <Checkbox
                          aria-label={`选择案件 ${row.plate || time(row.eventTime)}`}
                          disabled={busy}
                          checked={checked.includes(row.caseId)}
                          onCheckedChange={(value) =>
                            setChecked((ids) =>
                              value
                                ? [...ids, row.caseId]
                                : ids.filter((id) => id !== row.caseId),
                            )
                          }
                        />
                      </td>
                    ) : null}
                    <td>
                      <button
                        type="button"
                        className="mygo-case-name"
                        data-empty={!row.plate || undefined}
                        title={plateLabel}
                        disabled={busy}
                        onClick={() => void open(row, !row.ignored)}
                      >
                        {plateLabel}
                      </button>
                    </td>
                    <td>
                      <time
                        className="mygo-case-time"
                        dateTime={row.eventTime ?? undefined}
                        title={timeParts.full}
                      >
                        <span className="mygo-case-time-clock">
                          {timeParts.clock}
                        </span>
                        {timeParts.date ? (
                          <span className="mygo-case-time-date">
                            {timeParts.date}
                          </span>
                        ) : null}
                      </time>
                    </td>
                    <td>
                      <div className="mygo-case-status-cell">
                        <span
                          className="mygo-case-state"
                          data-workflow-state={row.workflowState}
                        >
                          {caseStateLabels[row.workflowState]}
                        </span>
                        {showStatusLine ? (
                          <div className="mygo-case-status-line">
                            <i
                              className="mygo-status-dot"
                              data-tone={
                                tone ?? (receipt ? 'success' : 'neutral')
                              }
                              aria-hidden="true"
                            />
                            <span title={statusText}>{statusText}</span>
                          </div>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      {row.violationType ? (
                        <span
                          className="mygo-case-cell-primary"
                          title={row.violationType}
                        >
                          {violationShortName({ name: row.violationType })}
                        </span>
                      ) : (
                        <span className="mygo-case-empty" aria-label="无举报行为">
                          —
                        </span>
                      )}
                    </td>
                    <td>
                      {loc.full ? (
                        <div className="mygo-case-location" title={loc.full}>
                          <span className="mygo-case-cell-primary">
                            {loc.primary}
                          </span>
                          {loc.secondary ? (
                            <span className="mygo-case-cell-secondary">
                              {loc.secondary}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="mygo-case-empty" aria-label="无地点信息">
                          —
                        </span>
                      )}
                    </td>
                    <td className="mygo-case-actions-cell">
                      {rowActions(row)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="case-table flex min-h-0 flex-1 !shrink flex-col overflow-hidden rounded-lg border bg-card">
          <Table containerClassName="case-table-scroll min-h-0 flex-1 overflow-auto">
            <TableHeader className="sticky top-0 z-10 bg-muted">
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="选择本页全部案件"
                    disabled={busy || loading}
                    checked={
                      data.cases.length > 0 &&
                      checked.length === data.cases.length
                    }
                    indeterminate={
                      checked.length > 0 && checked.length < data.cases.length
                    }
                    onCheckedChange={(value) =>
                      setChecked(
                        value ? data.cases.map((row) => row.caseId) : [],
                      )
                    }
                  />
                </TableHead>
                <TableHead>证据</TableHead>
                {(
                  [
                    ['eventTime', '事发时间'],
                    ['plate', '车牌'],
                    ['road', '地点 / 参照'],
                    ['violationType', '举报行为'],
                  ] as const
                ).map(([key, label]) => (
                  <TableHead
                    key={key}
                    aria-sort={
                      sort === key
                        ? direction === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                    }
                  >
                    <Button
                      variant="ghost"
                      size="sm"
                      className="-ml-2"
                      disabled={busy}
                      onClick={() => {
                        featureUsed('library','sort','desktop',{source:'library'});
                        setSort(key);
                        setDirection(
                          sort === key && direction === 'desc' ? 'asc' : 'desc',
                        );
                        setOffset(0);
                      }}
                    >
                      {label}
                      {sort === key ? (
                        direction === 'asc' ? (
                          <ArrowUp className="size-3" />
                        ) : (
                          <ArrowDown className="size-3" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3 text-muted-foreground" />
                      )}
                    </Button>
                  </TableHead>
                ))}
                <TableHead className="whitespace-nowrap">案件状态</TableHead>
                <TableHead className="whitespace-nowrap">素材</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.cases.map((row) => (
                <TableRow
                  key={row.caseId}
                  id={`case-row-${row.caseId}`}
                  data-state={
                    checked.includes(row.caseId) ? 'selected' : undefined
                  }
                >
                  <TableCell>
                    <Checkbox
                      aria-label={`选择案件 ${row.plate || time(row.eventTime)}`}
                      disabled={busy}
                      checked={checked.includes(row.caseId)}
                      onCheckedChange={(value) =>
                        setChecked((ids) =>
                          value
                            ? [...ids, row.caseId]
                            : ids.filter((id) => id !== row.caseId),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell className="w-24">
                    <div className="w-[88px]">
                      <Preview
                        key={row.thumbnailUrl}
                        src={row.thumbnailUrl}
                        name={`${row.plate || '案件'}证据`}
                      />
                    </div>
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="link"
                      className="h-auto p-0 text-left font-normal text-foreground"
                      disabled={busy}
                      onClick={() => void open(row, true)}
                    >
                      <span className="grid gap-0.5 tabular-nums">
                        <span className="font-medium">{time(row.eventTime).split(' ')[1]}</span>
                        <span className="text-xs text-muted-foreground">{time(row.eventTime).split(' ')[0]}</span>
                      </span>
                    </Button>
                  </TableCell>
                  <TableCell className="font-semibold">
                    {row.plate || (offlineStates.includes(row.workflowState) ? '未辨认' : '待选择')}
                  </TableCell>
                  <TableCell className="max-w-56 whitespace-normal">
                    <p>{row.road || '未填写'}</p>
                    <p
                      className="line-clamp-1 text-xs text-muted-foreground"
                      title={row.nearbyIntersection}
                    >
                      {row.nearbyIntersection}
                    </p>
                  </TableCell>
                  <TableCell
                    className="max-w-44 whitespace-normal text-sm"
                    title={row.violationType || undefined}
                  >
                    {row.violationType ? violationShortName({ name: row.violationType }) : '—'}
                  </TableCell>
                  <TableCell>
                    <CaseStateBadge state={row.workflowState} />
                    {row.workflowState === 'rejected' ? <p aria-label="未通过原因" className="mt-1 max-w-48 line-clamp-2 whitespace-normal text-xs text-amber-800" title={row.platformReview?.note ?? undefined}>
                      {row.platformReview?.note || '可同步未通过原因'}
                    </p> : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {archiveByCase.has(
                      `${row.caseId}:${row.exports.at(-1)?.caseId}`,
                    ) ? (
                      <span
                        className={`inline-flex items-center gap-1 whitespace-nowrap text-xs ${archiveByCase.get(`${row.caseId}:${row.exports.at(-1)?.caseId}`)!.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
                        title={
                          archiveByCase.get(
                            `${row.caseId}:${row.exports.at(-1)?.caseId}`,
                          )!.message
                        }
                      >
                        <Archive className="size-3" />
                        {
                          {
                            succeeded: '已归档',
                            queued: '等待归档',
                            archiving: '正在归档',
                            failed: '归档失败',
                            awaiting_confirmation: '归档待确认',
                            skipped: '保留材料',
                            deleted: '已清理',
                          }[
                            archiveByCase.get(
                              `${row.caseId}:${row.exports.at(-1)?.caseId}`,
                            )!.state
                          ]
                        }
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {rowActions(row)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )) : !error ? (
        <div className="space-y-3 py-20 text-center">
          <p className="text-sm text-muted-foreground">
            {search || date || status !== 'all' || batchId
              ? '没有匹配的案件'
              : '还没有案件，导入素材开始研判。'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onImportFiles ? (
              <Button onClick={onImportFiles}>
                选择视频文件
              </Button>
            ) : null}
            <Button variant={onImportFiles ? 'outline' : 'default'} onClick={onImport}>
              导入素材目录
            </Button>
          </div>
        </div>
      ) : null}
      <div className="mygo-library-footer flex items-center justify-between text-xs text-muted-foreground">
        {mygo ? <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" aria-pressed={managing} disabled={busy || !data?.cases.length}
            onClick={() => { setManaging(!managing); if (managing) setChecked([]); }}>{managing ? '结束管理' : '管理'}</Button>
          <span>共 {data?.total ?? 0} 项</span>
        </div> : <span>共 {data?.total ?? 0} 项</span>}
        <div className="flex items-center gap-2">
          <span>每页</span>
          <Select
            value={String(pageSize)}
            disabled={busy || loading}
            onValueChange={(value) => {
              if (value) {
                setPageSize(Number(value));
                setOffset(0);
              }
            }}
          >
            <SelectTrigger size="sm" aria-label="每页条数">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[20, 30, 50, 100].map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n} 条
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="上一页"
            disabled={offset === 0 || loading || busy}
            onClick={() => {
              featureUsed('library','page','desktop',{source:'library'});
              setOffset((n) => Math.max(0, n - pageSize));
            }}
          >
            <ChevronLeft />
          </Button>
          <span>
            {Math.floor(offset / pageSize) + 1} /{' '}
            {Math.max(1, Math.ceil((data?.total ?? 0) / pageSize))} 页
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="下一页"
            disabled={
              busy || loading || offset + pageSize >= (data?.total ?? 0)
            }
            onClick={() => {
              featureUsed('library','page','desktop',{source:'library'});
              setOffset((n) => n + pageSize);
            }}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </section>
  );
}
