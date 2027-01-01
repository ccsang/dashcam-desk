'use client';
import {evidenceAnalysisKey,selectedAnalysisIssue,confirmedAnalysisPlate} from '../lib/review/evidence-analysis';
import { Upload, ChartNoAxesColumn, FolderKanban, Cable, ListTodo } from 'lucide-react';
import type { StatisticsFilter } from '../lib/statistics/model';
import { shanghaiMonth } from '../lib/statistics/model';
import {SubmissionProvider,SubmissionTasks,useAutomaticSubmissions} from './automatic-submissions';
import { useViolationCatalog } from '../hooks/use-violation-catalog';
import { ViolationCatalogManager } from './violation-catalog';
import { BehaviorChoice } from './behavior-choice';
import { samePlateText } from '../lib/review/plate-change';
import { saveReviewRequest } from '../lib/review/save-request';
import { CaseLifecycle } from './case-lifecycle';
import { AutomaticCaseActions } from './automatic-submissions';
import { type CaseState } from '../lib/history/lifecycle';
import {canTransferOffline, offlineStates} from '../lib/history/lifecycle';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './ui/dropdown-menu';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet';
import { caseTaskCounts, caseTaskViews, taskViews } from '../lib/tasks/task-view';
import { caseSubmissionBlock } from '../lib/submission/case-lock';
import { ManualArchiveProgress } from './manual-archive-progress';
import { Tabs, TabsList, TabsTrigger } from './ui/tabs';
import type { AppUpdateState } from '../types/evidence-desktop';
import { AppUpdateCard } from './app-update-card';
import { CaseSummary } from './case-summary';
import {
  OfflineReportButton,
  OfflineReporterSettingsCard,
} from './offline-report';
import { resolveOfflineFooterAction } from '../lib/review/offline-action';
import { CaseLibrary, HistoricalExportSummary } from './case-library';
import { LIBRARY_QUERY_KEY, parseLibraryQuery } from '../lib/ui/library-query';
import { ReviewRecoveryPanel } from './review-recovery';
import {
  useReviewRecovery,
  type ReviewRecoveryRestoreInput,
} from '../hooks/use-review-recovery';
import type { CaseHistoryDetail } from '../lib/history/types';
import { LocationReferencePicker } from './location-reference-picker';
import { LocationSearch } from './location-search';
import { AmapSettings } from './amap-settings';
import { PluginMarket, type PluginMarketState } from './plugin-market';
import { PluginPedalboardPage } from './plugin-pedalboard-page';
import type { PluginRef } from '../lib/plugins/contracts';
import { TaskFeedback } from './task-feedback';
import { useVideoFrameReady } from '../hooks/use-video-frame-ready';
import { ExportFeedback } from './export-feedback';
import { ExportVersionPicker, ReviewExportPreview } from './review-export-preview';
import { ExportRangeEditor } from './export-range-editor';
import { SourceVideoNavigation } from './source-video-navigation';
import type { ExportRange } from '../lib/export/selected-range';
import type { ReviewExportJob } from '../lib/export/review-job';
import { requestBackgroundExport } from '../lib/export/background-client';
import { useBackgroundExport } from '../hooks/use-background-export';
import { BackgroundExportTasks } from './background-export-tasks';
import { useReviewFeatures } from '../hooks/use-review-features';
import { findReviewNeighbor, useReviewNeighbor } from '../hooks/use-review-neighbor';
import { pilotReview, reviewFeatureBits } from '../lib/review/rollout';
import {
  appBrandName,
  readLocalePreference,
  resolveAppLocale,
  saveLocalePreference,
  type LocalePreference,
} from '../lib/ui/brand';
import { featureUsed, logUsage, measuredFetch, measuredOperation, measuredWorkflow, UsageOperationError, usageIdentity, usageHandoff, type VisitHandoff } from '../lib/telemetry/client';
import { ReviewGroupNavigation } from './review-group-navigation';
import { reviewGroupForIssue, type ReviewGroup } from '../lib/review/groups';
import {
  createPlaybackIntent,
  markPreviewEntered,
  markUserPaused,
  shouldApplyInitialSeek,
  shouldTriggerAutoPlay,
  type ReviewPlaybackIntent,
} from '../lib/review/playback-intent';
import { formatVideoLimitMb } from '../lib/export/upload-budget';
import { ReviewUsage } from './review-usage';
import {
  currentCloudJudgment,
} from '@/lib/review/cloud-current';

import { TargetTrackOverlay } from './target-track-overlay';
import { reviewIssues } from '@/lib/review/readiness';

import {
  unambiguousPlateSuggestion,
  mergeRecognitionSuggestions,
} from '@/lib/review/recognition-suggestions';
import { VideoClockEditor, type ClockVideo } from './video-clock-editor';
import { OnboardingWizard } from './onboarding-wizard';
import {
  defaultOnboardingSettings,
  type OnboardingSettings,
} from '../lib/onboarding/settings';
import { shouldPromptVideoClockCalibration } from '../lib/media/clock-calibration-prompt';
import * as React from 'react';
const StatisticsPage = React.lazy(() => import('./statistics-page'));
import Image from 'next/image';
import {
  ArrowLeft,
  CircleCheck,
  AlertCircle,
  FolderOpen,
  LoaderCircle,
  ScanLine,
  SlidersHorizontal,
  RefreshCw,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ReviewVideoViewport } from '@/components/review-video-viewport';
import { pauseReviewFrame, type ReviewPlayer } from '@/lib/review/player';
import { displayedFrameTime } from '@/lib/review/frame-step';
import { loadVideoFrameOffsets } from '@/lib/review/frame-timeline-client';
import { videoOffsetAt } from '@/lib/media/video-timeline';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import {
  resolvedEvidenceOrigin,
  type ReviewDraft,
  type ReviewRecord,
  type ReviewExport,
} from '@/lib/review/document';
import { ReviewSaveQueue } from '@/lib/review/save-queue';
import { PlateCandidates } from '@/components/plate-candidates';
import { PlateRegionDialog, type PlateRegionSource } from '@/components/plate-region-dialog';
import { ShortcutPreferencesProvider } from '@/components/shortcut-settings-popover';
import { KeyHint } from '@/components/key-hint';
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  formatAriaKeyShortcuts,
  formatShortcutHint,
  formatShortcutTitle,
  normalizeShortcutPreferences,
  type ShortcutPreferences,
} from '@/lib/review/shortcuts';
import { appendRegionCandidates } from '@/lib/review/plate-region';
import { atPlateTarget, plateTargetKey, type PlateTarget } from '@/lib/recognition/plate-target';
import type { PlateCandidate } from '@/lib/recognition/event-analyzer';
import type { PlateRegionResult } from '@/lib/recognition/plate-region';
import { formatReportLocation, suggestHighwayReference } from '@/lib/review/report-location';
import { resolvePostSubmitQueue } from '@/lib/review/post-submit-queue';
import { EvidenceEditor, FrameCaptureAction, type ReviewVideo } from '@/components/evidence-editor';
import { EvidenceHelpTip } from '@/components/evidence-help-tip';

type DesktopView =
  | 'materials'
  | 'exports'
  | 'settings'
  | 'submissions'
  | 'statistics'
  | 'plugins'
  | 'chain';

type TopLevelNavId = 'exports' | 'submissions' | 'chain' | 'statistics' | 'settings';

interface TopLevelNavItem {
  readonly id: TopLevelNavId;
  readonly label: string;
  readonly icon: React.ComponentType<{ className?: string }>;
  readonly isActive: (view: DesktopView) => boolean;
  readonly sidebarClassName?: string;
  readonly activeClassName?: string;
}

const TOP_LEVEL_NAV_ITEMS: readonly TopLevelNavItem[] = [
  {
    id: 'exports',
    label: '案件库',
    icon: FolderOpen,
    isActive: (view) => view === 'exports',
  },
  {
    id: 'submissions',
    label: '任务中心',
    icon: Upload,
    isActive: (view) => view === 'submissions',
  },
  {
    id: 'chain',
    label: '插件链路',
    icon: Cable,
    isActive: (view) => view === 'chain' || view === 'plugins',
  },
  {
    id: 'statistics',
    label: '举报统计',
    icon: ChartNoAxesColumn,
    isActive: (view) => view === 'statistics',
    activeClassName: 'statistics-nav-active',
  },
  {
    id: 'settings',
    label: '设置',
    icon: SlidersHorizontal,
    isActive: (view) => view === 'settings',
    sidebarClassName: 'mt-auto',
  },
];
import { useSlidingIndicator } from '@/hooks/use-sliding-indicator';
import { validateEvidence, evidenceTiming, replaceEvidenceFrame, suggestEvidence, type EvidenceRole, type EvidenceSelection } from '@/lib/review/evidence';
import {
  activeEvidenceGpsFrame,
  canResampleEvidenceGps,
  evidenceGpsCandidates,
  initialGpsReview,
  resolveReviewedGps,
  reviewEvidenceGps,
  type EvidenceGpsSamples,
  type GpsReview,
  type GpsCandidate,
} from '@/lib/review/gps';
import {
  isCurrentReviewRequest,
  resolveReviewTiming,
  type DirtyFields,
  type ReviewRequestIdentity,
} from '@/lib/review';

type EventTimeSource =
  | 'exif'
  | 'filename'
  | 'ffprobe'
  | 'overlay-ocr'
  | 'manual'
  | 'filesystem'
  | 'unknown';

type StorageSource = {directory:string; available:number; missing:number};
type StorageProgress = {phase:string; completedBytes:number; totalBytes:number; completedFolders:number; totalFolders:number};
type MigrationDialogState = {kind:'export'|'archive'; directory:string; source:string};

type GpsPosition = {
  latitude: number;
  longitude: number;
  altitudeMeters?: number;
};

type ScanStats = {
  photos: number;
  videos: number;
  matched: number;
  unmatched: number;
  newOrChanged: number;
};

type ScanEvent = {
  sourceNotice?: string;
  id: string;
  sourceKey?: string;
  ignored?: boolean;
  review?: ReviewRecord;
  relatedVideos?: ReviewVideo[];
  originalPhotoTime: string | null;
  timeOffsetSeconds: number;
  eventTime: string;
  eventTimeSource: EventTimeSource;
  gps?: GpsPosition;
  gpsSource?: 'exif' | 'gps-dat' | 'video-tag' | 'video-track';
  gpsCandidates?: GpsCandidate[];
  photo: {
    id: string;
    name: string;
    relativePath: string;
    streamUrl: string;
  };
  match?: {
    video: {
      id: string;
      fingerprint: string;
      name: string;
      relativePath: string;
      streamUrl: string;
      durationSeconds: number;
      startTime: string;
      timestampSource?: EventTimeSource;
      clockSegments?: ReviewVideo['clockSegments'];
    };
    eventOffsetSeconds: number;
    deltaSeconds: number;
    score: number;
    reasons: string[];
  };
};

type ScanResponse = {
  clockVideos?: ClockVideo[];
  anchorPlugin?: PluginRef;
  anchorStats?: { photos: number; lockedVideos: number; totalVideos: number };
  root: string;
  stats: ScanStats;
  events: ScanEvent[];
  warnings: string[];
};

type ProbeVideoItem = {
  path: string;
  relativePath: string;
  name: string;
  size: number;
  mtimeMs: number;
  locked: boolean;
};

type HealthResponse = {
  ok?: boolean;
  platform?: string;
  database?: { available?: boolean };
  tools?: {
    ffmpeg?: { available?: boolean; version?: string | null };
    ffprobe?: { available?: boolean; version?: string | null };
    exiftool?: { available?: boolean; version?: string | null };
    ocr?: { available?: boolean; version?: string | null };
  };
};

type CaseFields = {
  province: string;
  city: string;
  district: string;
  road: string;
  direction: string;
  nearbyIntersection: string;
  plate: string;
  violationType: string;
  violationCode: string;
};

type CaseExportResult = {
  summary?: import('../lib/export/case-summary').CaseSummarySnapshot;
  caseId: string;
  casePath: string;
  files: string[];
  uploadBytes: number;
  sourceSha256: string;
  warnings: string[];
};

type EventAnalysisResult =
  import('@/lib/recognition/event-analyzer').EventAnalysisResult;

type ReviewField = keyof CaseFields | 'eventTime';
type ReviewDirtyFields = DirtyFields<ReviewField>;

const emptyCaseFields: CaseFields = {
  province: '',
  city: '',
  district: '',
  road: '',
  direction: '',
  nearbyIntersection: '',
  plate: '',
  violationType: '',
  violationCode: '',
};

type HealthState =
  | { status: 'checking' }
  | { status: 'online'; details: string }
  | { status: 'degraded'; details: string }
  | { status: 'offline'; details: string };

type ScanInput = {
  directory?: string;
  files?: string[];
  timeOffsetSeconds: number;
  sourcePluginId?: string;
  anchorPluginId?: string;
  selectedFiles?: string[];
};

type ModelContextLike = {
  registerTool: (
    tool: {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations?: Record<string, boolean>;
      execute: (input: unknown) => unknown;
    },
    options?: { signal?: AbortSignal },
  ) => void | Promise<void>;
};

const PREFERENCE_KEY = 'evidence-desk:scan-preferences';
const OCR_DEGRADED_HINT =
  '本机 OCR 不可用，已降级为 GPS/人工填写；画面时间、车牌和路牌识别不会自动更新。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isScanResponse(value: unknown): value is ScanResponse {
  if (!isRecord(value) || typeof value.root !== 'string') return false;
  if (!isRecord(value.stats) || !Array.isArray(value.events)) return false;

  const stats = value.stats;
  return (
    typeof stats.photos === 'number' &&
    typeof stats.videos === 'number' &&
    typeof stats.matched === 'number' &&
    typeof stats.unmatched === 'number' &&
    typeof stats.newOrChanged === 'number'
  );
}

function getApiError(payload: unknown, fallback: string) {
  if (isRecord(payload)) {
    if (
      isRecord(payload.error) &&
      typeof payload.error.message === 'string' &&
      payload.error.message.trim()
    ) {
      return payload.error.message;
    }

    for (const key of ['error', 'message', 'detail']) {
      if (typeof payload[key] === 'string' && payload[key].trim()) {
        return payload[key];
      }
    }
  }

  return fallback;
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function parseTimeOffset(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatEventTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(date)
    .replaceAll('/', '-');
}

function seekReviewVideo(video: ReviewPlayer, seconds: number) {
  video.currentTime = Number.isFinite(video.duration)
    ? Math.min(Math.max(0, video.duration - 0.05), seconds)
    : seconds;
}

export function Dashboard() {return <SubmissionProvider><DashboardContent /></SubmissionProvider>;}
function DashboardContent() {
  const submissions=useAutomaticSubmissions();
  const violationCatalog = useViolationCatalog();
  const rollout = useReviewFeatures();
  const [features, setFeatures] = React.useState(pilotReview);
  const [localePref, setLocalePref] = React.useState<LocalePreference>('system');
  const [navLang, setNavLang] = React.useState('zh-CN');
  React.useEffect(() => {
    setLocalePref(readLocalePreference());
    setNavLang(navigator.language || 'zh-CN');
  }, []);
  const resolvedLocale = resolveAppLocale(localePref, navLang);
  const desktopChannel = typeof window !== 'undefined' ? window.evidenceDesktop?.channel : undefined;
  const brandName = appBrandName(resolvedLocale, desktopChannel);
  const [appUpdateState, setAppUpdateState] = React.useState<AppUpdateState | null>(null);
  const [updateReadyPromptOpen, setUpdateReadyPromptOpen] = React.useState(false);
  const [relaunchingUpdate, setRelaunchingUpdate] = React.useState(false);
  const [relaunchUpdateError, setRelaunchUpdateError] = React.useState('');
  const prevUpdateStatusRef = React.useRef<AppUpdateState['status'] | undefined>(undefined);
  const manualUpdateDownloadRef = React.useRef(false);
  const applyAppUpdateState = React.useCallback((next: AppUpdateState | null | undefined) => {
    if (!next) return;
    setAppUpdateState((current) => {
      if (
        current?.status === 'ready' &&
        next.status === 'downloading' &&
        current.availableVersion === next.availableVersion
      ) {
        return current;
      }
      if (
        current?.status === 'downloading' &&
        next.status === 'downloading' &&
        current.availableVersion === next.availableVersion &&
        next.downloadedBytes < current.downloadedBytes
      ) {
        return current;
      }
      return next;
    });
  }, []);
  const relaunchForUpdate = React.useCallback(async () => {
    const updater = typeof window !== 'undefined' ? window.evidenceDesktop?.appUpdater : undefined;
    if (!updater || relaunchingUpdate) return;
    setRelaunchingUpdate(true);
    setRelaunchUpdateError('');
    try {
      const started = await updater.relaunch();
      if (!started) {
        setRelaunchingUpdate(false);
      }
    } catch (error) {
      setRelaunchingUpdate(false);
      setRelaunchUpdateError(getErrorMessage(error, '无法重启应用，请手动退出后重新打开以完成更新。'));
    }
  }, [relaunchingUpdate]);
  React.useEffect(() => {
    const prev = prevUpdateStatusRef.current;
    prevUpdateStatusRef.current = appUpdateState?.status;
    if (prev === 'downloading' && appUpdateState?.status === 'ready') {
      if (manualUpdateDownloadRef.current) {
        manualUpdateDownloadRef.current = false;
        setRelaunchUpdateError('');
        setUpdateReadyPromptOpen(true);
      }
    } else if (appUpdateState?.status && appUpdateState.status !== 'downloading') {
      manualUpdateDownloadRef.current = false;
    }
  }, [appUpdateState?.status]);
  React.useEffect(() => {
    const updater = typeof window !== 'undefined' ? window.evidenceDesktop?.appUpdater : undefined;
    if (!updater) return;
    let active = true;
    let lastWakeProbeAt = 0;
    const probeIfDue = () => {
      if (!active || !updater.checkIfDue) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastWakeProbeAt < 60_000) return;
      lastWakeProbeAt = now;
      void updater.checkIfDue().then(next => {
        if (active && next) applyAppUpdateState(next);
      }).catch(() => {});
    };
    void updater.getState().then(next => {
      if (active && next) applyAppUpdateState(next);
    }).catch(() => {});
    const offState = updater.onState?.(next => {
      if (active && next) applyAppUpdateState(next);
    });
    const offOpen = updater.onOpenRequest?.(() => {
      if (active) setDesktopView('settings');
    });
    const onFocus = () => probeIfDue();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') probeIfDue();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      offState?.();
      offOpen?.();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [applyAppUpdateState]);
  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title = brandName;
    document.documentElement.lang = resolvedLocale;
  }, [brandName, resolvedLocale]);
  const [stateOwner, setStateOwner] = React.useState('');
  const workflowVersion = React.useRef<{id:string; revision:number; reviewRevision:number} | null>(null);
  const [plateReader, setPlateReader] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!rollout.features.plate && !features.plate) return;
    const controller = new AbortController();
    void fetch('/api/local/plate-reader', {signal:controller.signal, priority:'low'})
      .then(async response => {
        if (!response.ok) throw Error();
        const value = await response.json();
        if (!controller.signal.aborted) setPlateReader(isRecord(value) && value.available === true);
      }).catch(() => { if (!controller.signal.aborted) setPlateReader(null); });
    return () => controller.abort();
  }, [rollout.features.plate, features.plate]);
  const [exportStage, setExportStage] = React.useState('准备生成');
  const [exportElapsed, setExportElapsed] = React.useState(0);
  const [outputDirectoryDraft, setOutputDirectoryDraft] = React.useState('');
  const [savedOutputDirectory, setSavedOutputDirectory] = React.useState('');
  const [retentionDays, setRetentionDays] = React.useState('');
  const [archiveDirectoryDraft, setArchiveDirectoryDraft] = React.useState('');
  const [savedArchiveDirectory, setSavedArchiveDirectory] = React.useState('');
  const [archiveRetentionDays, setArchiveRetentionDays] = React.useState('');
  const [exportSources, setExportSources] = React.useState<StorageSource[]>([]);
  const [archiveSources, setArchiveSources] = React.useState<StorageSource[]>([]);
  const [migrationDialog, setMigrationDialog] = React.useState<MigrationDialogState|null>(null);
  const [migrationRunning, setMigrationRunning] = React.useState(false);
  const [migrationProgress, setMigrationProgress] = React.useState<StorageProgress|null>(null);
  const [migrationResult, setMigrationResult] = React.useState<string|null>(null);
  const [settingsError, setSettingsError] = React.useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = React.useState(false);
  const [locationDetail, setLocationDetail] = React.useState<
    EventAnalysisResult['location'] | null
  >(null);
  const [locationFor, setLocationFor] = React.useState('');
  const [framesReady, setFramesReady] = React.useState(false);
  const [directory, setDirectory] = React.useState('');
  const [timeOffsetInput, setTimeOffsetInput] = React.useState('0');
  const [, setHealth] = React.useState<HealthState>({
    status: 'checking',
  });
  const [result, setResult] = React.useState<ScanResponse | null>(null);
  const [isPicking, setIsPicking] = React.useState(false);
  const [isScanning, setIsScanning] = React.useState(false);
  const activeImportBatch = React.useRef<string | null>(null);
  const [cancellingImport, setCancellingImport] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = React.useState<ScanEvent | null>(
    null,
  );
  const [caseFields, setCaseFields] =
    React.useState<CaseFields>(emptyCaseFields);
  const [reviewedEventTime, setReviewedEventTime] = React.useState('');
  const [captureTarget,setCaptureTarget]=React.useState<{caseId:string;role:EvidenceRole}|null>(null);
  const [evidencePreview, setEvidencePreviewState] = React.useState<{
    caseId: string; videoId: string; sourceFingerprint: string; offsetSeconds: number; src: string; label: string;
  } | null>(null);
  const evidencePreviewRef = React.useRef(evidencePreview);
  const playbackIntentRef = React.useRef<ReviewPlaybackIntent | null>(null);
  const setEvidencePreview = React.useCallback((
    value: typeof evidencePreview,
  ) => {
    evidencePreviewRef.current = value;
    if (value && playbackIntentRef.current) {
      playbackIntentRef.current = markPreviewEntered(
        playbackIntentRef.current,
        playbackIntentRef.current.visit,
      );
    }
    setEvidencePreviewState(value);
  }, []);
  const leaveEvidencePreview = React.useCallback((frame: {src: string}) => {
    // A synchronous native seek can still notify the previous preview's listener.
    if (evidencePreviewRef.current === frame) setEvidencePreview(null);
  }, [setEvidencePreview]);
  const [dirtyFields, setDirtyFields] = React.useState<ReviewDirtyFields>({});
  const [analysis, setAnalysis] = React.useState<EventAnalysisResult | null>(
    null,
  );
  const [isAnalyzing, setIsAnalyzing] = React.useState(false);
  const [isReadingContext,setIsReadingContext]=React.useState(false);
  const [contextError,setContextError]=React.useState<string|null>(null);
  const contextAbortController=React.useRef<AbortController|null>(null);
  const [analysisActivity, setAnalysisActivity] = React.useState<{label:string;startedAt:number;completed?:number;total?:number}>({label:'校验素材',startedAt:0});
  const [analysisError, setAnalysisError] = React.useState<string | null>(null);
  const [plateRegion, setPlateRegion] = React.useState<PlateRegionSource | null>(null);
  const [plateTarget, setPlateTarget] = React.useState<PlateTarget | null>(null);
  const plateTargetRef = React.useRef<PlateTarget | null>(null);
  const plateReadController = React.useRef<AbortController | null>(null);
  const plateReads = React.useRef(new Set<string>());
  const [readTargetKey, setReadTargetKey] = React.useState<string | null>(null);
  const [plateReading, setPlateReading] = React.useState(false);
  const [plateReadMessage, setPlateReadMessage] = React.useState('');
  const [frontExporting, setIsExporting] = React.useState(false);
  const [reviewVisit, setReviewVisit] = React.useState(0);
  const [handoff, setHandoff] = React.useState<VisitHandoff>();
  const {job:backgroundJob, attach:attachExport} = useBackgroundExport(selectedEvent?.id, reviewVisit);
  const detachedAllowed = !frontExporting && backgroundJob?.status === 'running';
  const isExporting = frontExporting || detachedAllowed;
  const showOnFinish = React.useRef<string | null>(null);
  const [taskDetail, setTaskDetail] = React.useState<{detail:CaseHistoryDetail; exportId?:string} | null>(null);
  const fieldFocusValues = React.useRef(new WeakMap<EventTarget, string>());
  const autoPlayVisitRef = React.useRef<number | null>(null);
  const initialVideoPoseRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    evidencePreviewRef.current = evidencePreview;
    if (evidencePreview && reviewVisit) {
      autoPlayVisitRef.current = reviewVisit;
      playbackIntentRef.current = markPreviewEntered(playbackIntentRef.current, reviewVisit);
    }
  }, [evidencePreview, reviewVisit]);
  const [desktopView, setDesktopView] = React.useState<DesktopView>(() => {
    if (typeof window !== 'undefined') {
      const view = new URLSearchParams(window.location.search).get('view');
      if (view === 'chain' || view === 'plugins' || view === 'statistics' || view === 'settings') {
        return view;
      }
    }
    return 'exports';
  });
  const [pluginMarketSeed, setPluginMarketSeed] = React.useState<{
    key: number;
    category?: string;
    source?: 'all' | 'builtin' | 'local' | 'catalog';
  }>({ key: 0 });
  const { containerRef: navContainerRef, indicatorRef: navIndicatorRef } =
    useSlidingIndicator<HTMLElement>({
      enabled: !selectedEvent,
      activeKey: desktopView,
      activeSelector: '.nav-item[aria-current="page"]',
    });
  React.useEffect(() => {
    const source = desktopView === 'submissions' ? 'tasks' : desktopView === 'statistics' ? 'statistics' : desktopView === 'settings' ? 'settings' : null;
    if (source) logUsage('feature_used','desktop',{source,action:'open'});
    const feature = desktopView === 'submissions' ? 'tasks' : desktopView === 'exports' ? 'library' : desktopView;
    if (feature === 'tasks' || feature === 'library' || feature === 'statistics' || feature === 'settings')
      featureUsed(feature,'view','desktop',{source:source ?? 'library'});
  }, [desktopView]);
  const [statisticsFilter, setStatisticsFilter] = React.useState<StatisticsFilter | null>(null);
  const [statisticsSelection, setStatisticsSelection] = React.useState(() => ({ month: shanghaiMonth(new Date().toISOString())!, tab: 'violation' }));
  const [exportResult, setExportResult] =
    React.useState<CaseExportResult | null>(null);
  const [exportPreviewFallback,setExportPreviewFallback]=React.useState<ReviewExport|null>(null);
  const [exportError, setExportError] = React.useState<string | null>(null);
  const [reviewStatus, setReviewStatus] =
    React.useState<ReviewDraft['status']>('unreviewed');
  const [switchingReview, setSwitchingReview] = React.useState(false);
  const switchingRef = React.useRef(false);
  const [workflowMessage, setWorkflowMessage] = React.useState('');
  const [transitionNotice, setTransitionNotice] = React.useState('');
  const transitionTimerRef = React.useRef<number | null>(null);
  const showTransitionNotice = React.useCallback((message: string) => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    setTransitionNotice(message);
    if (message) {
      transitionTimerRef.current = window.setTimeout(() => {
        transitionTimerRef.current = null;
        setTransitionNotice('');
      }, 3200);
    }
  }, []);
  React.useEffect(() => () => {
    if (transitionTimerRef.current !== null) window.clearTimeout(transitionTimerRef.current);
  }, []);
  const [historyRefresh, setHistoryRefresh] = React.useState(0);
  const [historyDetailOpen, setHistoryDetailOpen] = React.useState(false);
  const [libraryMount, setLibraryMount] = React.useState(0);
  const [importOpen, setImportOpen] = React.useState(false);
  const [marketState, setMarketState] = React.useState<PluginMarketState>();
  const [tasksOpen, setTasksOpen] = React.useState(false);
  const [tasksCaseQuery, setTasksCaseQuery] = React.useState('');
  const tasksTriggerRef = React.useRef<HTMLButtonElement>(null);
  const mygo = typeof window !== 'undefined' && window.evidenceDesktop?.shell === 'mygo';
  const attentionCount = React.useMemo(() => mygo
    ? caseTaskCounts(caseTaskViews(taskViews(submissions.jobs, submissions.archiveJobs))).attention
    : 0, [mygo, submissions.jobs, submissions.archiveJobs]);
  React.useEffect(() => {
    if (!mygo) return;
    let current = true;
    void window.evidenceDesktop?.pluginMarketRequest?.('', 'GET').then(result => {
      if (current) setMarketState(result as PluginMarketState);
    }).catch(() => {});
    return () => {current = false;};
  }, [mygo, desktopView, selectedEvent?.id]);
  const [sourceChoice, setSourceChoice] = React.useState('');
  const [anchorChoice, setAnchorChoice] = React.useState('');
  const [importMode, setImportMode] = React.useState<'directory' | 'files'>('directory');
  const [selectedMediaFiles, setSelectedMediaFiles] = React.useState<string[]>([]);
  const [videoFilterQuery, setVideoFilterQuery] = React.useState('');
  const [onlyLockedVideos, setOnlyLockedVideos] = React.useState(false);
  const [checkedVideoPaths, setCheckedVideoPaths] = React.useState<string[]>([]);
  const [zeroPhotoPrompt, setZeroPhotoPrompt] = React.useState<{
    directory: string;
    lockedVideos: number;
    totalVideos: number;
  } | null>(null);
  const [onboardingOpen, setOnboardingOpen] = React.useState(false);
  const [onboardingSettings, setOnboardingSettings] = React.useState<OnboardingSettings>(defaultOnboardingSettings);
  const [sourceProbe, setSourceProbe] = React.useState<{
    directory: string;
    source: PluginRef;
    choices: PluginRef[];
    anchor?: PluginRef | null;
    anchorChoices?: PluginRef[];
    stats?: { photos: number; lockedVideos: number; totalVideos: number };
    videos?: ProbeVideoItem[];
  }>();
  React.useEffect(() => {
    let active = true;
    void fetch('/api/local/settings/onboarding')
      .then(async response => {
        if (!response.ok) return null;
        return (await response.json()) as {
          settings?: OnboardingSettings;
          shouldPrompt?: boolean;
        };
      })
      .then(payload => {
        if (!active || !payload) return;
        if (payload.settings) {
          setOnboardingSettings(payload.settings);
          setAnchorChoice(current => current || payload.settings!.anchorPluginId);
        }
        if (payload.shouldPrompt) setOnboardingOpen(true);
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  React.useEffect(() => {
    if (!importOpen || importMode !== 'directory' || !directory.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch('/api/local/imports/probe', {
        method: 'POST',
        signal: controller.signal,
        headers: {'content-type':'application/json'},
        body: JSON.stringify({
          directory,
          ...(anchorChoice ? { anchorPluginId: anchorChoice } : {}),
        }),
      })
        .then(async response => {
          if (!response.ok || controller.signal.aborted) return;
          const probe = await response.json() as {
            source: PluginRef;
            choices: PluginRef[];
            anchor?: PluginRef | null;
            anchorChoices?: PluginRef[];
            stats?: { photos: number; lockedVideos: number; totalVideos: number };
            videos?: ProbeVideoItem[];
          };
          if (controller.signal.aborted) return;
          setSourceProbe({...probe, directory});
          if (probe.videos && probe.videos.length > 30) {
            setCheckedVideoPaths(probe.videos.slice(0, 20).map(item => item.path));
          } else {
            setCheckedVideoPaths([]);
          }
        }).catch(() => {});
    }, 140);
    return () => {window.clearTimeout(timer); controller.abort();};
  }, [directory, anchorChoice, importMode, importOpen, marketState]);
  const activeSourceProbe = importMode === 'directory' && sourceProbe?.directory === directory ? sourceProbe : undefined;
  const activeAnchorId =
    (activeSourceProbe?.anchorChoices?.some(plugin => plugin.id === anchorChoice) ? anchorChoice : undefined) ??
    activeSourceProbe?.anchor?.id ??
    anchorChoice ??
    onboardingSettings.anchorPluginId;
  const requiresVideoPickPreview =
    importMode === 'directory' &&
    activeAnchorId === 'builtin.anchor.all-videos' &&
    (activeSourceProbe?.videos?.length ?? 0) > 30;
  const [importProgress, setImportProgress] = React.useState<{
    discovered: number;
    photos: number;
    inserted: number;
    status: string;
  } | null>(null);
  const [importMessage, setImportMessage] = React.useState('');
  const [caseState, setCaseState] = React.useState<CaseState>('unreviewed');
  const [hasCurrentExport, setHasCurrentExport] = React.useState<boolean | null>(null);
  const [workspaceTab, setWorkspaceTabValue] = React.useState('review');
  const workspaceTabRef = React.useRef(workspaceTab);
  const setWorkspaceTab = React.useCallback((tab: string) => {
    workspaceTabRef.current = tab;
    if (tab !== 'review') setEvidencePreview(null);
    setWorkspaceTabValue(tab);
  }, [setEvidencePreview]);
  const [reviewGroup, setReviewGroup] = React.useState<ReviewGroup>('evidence');
  const reviewCaseId = selectedEvent?.id;
  const refreshViolationUsage = violationCatalog.refreshUsage;
  React.useEffect(() => {
    if (!reviewCaseId || workspaceTab !== 'review' || reviewGroup !== 'behavior') return;
    const controller = new AbortController();
    void refreshViolationUsage(controller.signal);
    return () => controller.abort();
  }, [reviewCaseId, workspaceTab, reviewGroup, refreshViolationUsage]);
  const reviewSidebarRef = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => { workspaceTabRef.current = workspaceTab; }, [workspaceTab]);
  const [selectedExportId,setSelectedExportId]=React.useState('');
  const historyQueue = React.useRef<string[]>([]);
  const [queueMode, setQueueMode] = React.useState<'review' | 'browse'>(
    'review',
  );
  const [queuePosition, setQueuePosition] = React.useState({
    index: 0,
    total: 0,
  });
  const [queueIds, setQueueIds] = React.useState<string[]>([]);
  const neighbor = useReviewNeighbor(selectedEvent?.id, queueIds, queueMode, features.navigation);
  const nextPending = neighbor.event as ScanEvent | undefined;
  const onCaseState = React.useCallback((state: CaseState, revision: number, reviewRevision: number, currentExport?: boolean) => {
    const id = selectedEvent?.id ?? '';
    workflowVersion.current = {id, revision, reviewRevision};
    setCaseState(state);
    if (typeof currentExport === 'boolean') setHasCurrentExport(currentExport);
    setStateOwner(id);
  }, [selectedEvent?.id]);
  const [saveLabel, setSaveLabel] = React.useState('');
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [staleReview, setStaleReview] = React.useState(false);
  const [evidenceFrames, setEvidenceFrames] = React.useState<
    EvidenceSelection[]
  >([]);
  const [manualEvidenceSelected, setManualEvidenceSelected] =
    React.useState(false);
  const [gpsInput, setGpsReview] = React.useState<GpsReview>({
    latitude: '',
    longitude: '',
    sourceCoordinateSystem: 'WGS-84',
    source: 'manual',
    confirmed: false,
  });
  const [playerVideoId, setPlayerVideoId] = React.useState('');
  const [evidenceImagesFor, setEvidenceImagesFor] = React.useState('');
  const [uploadCodec, setUploadCodec] = React.useState<'h264' | 'hevc'>('h264');
  const [muteAudio, setMuteAudio] = React.useState(true);
  const [targetPlatformId, setTargetPlatformId] = React.useState<string>('');
  const [exportRange, setExportRange] = React.useState<ExportRange | null>(
    null,
  );
  const manualSeekRef = React.useRef<{
    videoId: string;
    offset: number;
    play?: boolean;
  } | null>(null);
  const saveQueueRef = React.useRef<ReviewSaveQueue | null>(null);
  const draftRef = React.useRef<ReviewDraft | null>(null);
  const scanSequence = React.useRef(0);
  const localAnalysisEvent = React.useRef<string | null>(null);
  const reviewGeneration = React.useRef(0);
  const reviewContext = React.useRef<ReviewRequestIdentity | null>(null);
  const analysisRequestSequence = React.useRef(0);
  const activeAnalysisRequest = React.useRef<ReviewRequestIdentity | null>(
    null,
  );
  const analysisAbortController = React.useRef<AbortController | null>(null);
  const manualEvidenceRef = React.useRef(false);
  const exportRequestSequence = React.useRef(0);
  const activeExportRequest = React.useRef<ReviewRequestIdentity | null>(null);
  const exportAbortController = React.useRef<AbortController | null>(null);
  const dirtyFieldsRef = React.useRef<ReviewDirtyFields>({});
  const reviewedEventTimeRef = React.useRef('');
  const videoRef = React.useRef<ReviewPlayer | null>(null);
  const [shortcutPreferences, setShortcutPreferences] =
    React.useState<ShortcutPreferences>(DEFAULT_SHORTCUT_PREFERENCES);
  const shortcutPreferencesDirtyRef = React.useRef(false);
  const updateShortcutPreferences = React.useCallback<
    React.Dispatch<React.SetStateAction<ShortcutPreferences>>
  >((update) => {
    shortcutPreferencesDirtyRef.current = true;
    setShortcutPreferences(update);
  }, []);
  const shortcutPreferencesContextValue = React.useMemo(
    () => ({
      preferences: shortcutPreferences,
      setPreferences: updateShortcutPreferences,
    }),
    [shortcutPreferences, updateShortcutPreferences],
  );
  const [preferencesLoaded, setPreferencesLoaded] = React.useState(false);
  const preferencesRef = React.useRef<ScanInput>({
    directory: '',
    timeOffsetSeconds: 0,
  });

  const invalidateActiveAnalysis = React.useCallback(() => {
    analysisRequestSequence.current += 1;
    activeAnalysisRequest.current = null;
    analysisAbortController.current?.abort();
    analysisAbortController.current = null;
    setIsAnalyzing(false);
    setAnalysisError(null);
  }, []);

  const invalidateActiveExport = React.useCallback(() => {
    exportRequestSequence.current += 1;
    activeExportRequest.current = null;
    exportAbortController.current?.abort();
    exportAbortController.current = null;
    setIsExporting(false);
    showOnFinish.current = null;
  }, []);

  const markDirty = React.useCallback((...fields: ReviewField[]) => {
    setReviewStatus('unreviewed');
    setExportResult(null);
    if (fields.every(field => dirtyFieldsRef.current[field])) return;
    const next = { ...dirtyFieldsRef.current };
    for (const field of fields) next[field] = true;
    dirtyFieldsRef.current = next;
    setDirtyFields(next);
  }, []);

  const resetDirtyFields = React.useCallback(() => {
    const next: ReviewDirtyFields = {};
    dirtyFieldsRef.current = next;
    setDirtyFields(next);
  }, []);

  const setReviewedTime = React.useCallback(
    (value: string, dirty: boolean) => {
      const previous = reviewedEventTimeRef.current;
      reviewedEventTimeRef.current = value;
      setReviewedEventTime(value);
      if (dirty) {
        markDirty('eventTime');
        if (previous !== value) {
          invalidateActiveAnalysis();
          // Keep the user's selected frames available, but revoke confirmations tied to the old time.
          setEvidenceFrames((frames) =>
            frames.map((frame) => ({
              ...frame,
              manualConfirmed: false,
              plateReadable: false,
            })),
          );
          setCaseFields((current) => ({
            ...current,
            ...(dirtyFieldsRef.current.violationType
              ? {}
              : { violationType: '' }),
            ...(dirtyFieldsRef.current.violationCode
              ? {}
              : { violationCode: '' }),
          }));
        }
      }
    },
    [markDirty, invalidateActiveAnalysis],
  );

  React.useEffect(() => {
    let cancelled = false;
    async function restorePreferences() {
      let parsed: unknown = null;
      try {
        parsed = window.evidenceDesktop
          ? await window.evidenceDesktop.getPreferences()
          : JSON.parse(window.localStorage.getItem(PREFERENCE_KEY) || 'null');
      } catch {
        // Preferences must never block local media access.
      }
      if (cancelled) return;
      if (isRecord(parsed)) {
        if (typeof parsed.directory === 'string')
          setDirectory(parsed.directory);
        if (
          typeof parsed.timeOffsetSeconds === 'number' &&
          Number.isFinite(parsed.timeOffsetSeconds)
        ) {
          setTimeOffsetInput(String(parsed.timeOffsetSeconds));
        }
        if (
          parsed.shortcuts !== undefined &&
          !shortcutPreferencesDirtyRef.current
        ) {
          setShortcutPreferences(normalizeShortcutPreferences(parsed.shortcuts));
        }
      }
      setPreferencesLoaded(true);
    }
    void restorePreferences();
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    const preference = {
      directory,
      timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
    };
    preferencesRef.current = preference;
    if (!preferencesLoaded) return;
    const persistedPreference = {
      ...preference,
      shortcuts: shortcutPreferences,
    };
    if (window.evidenceDesktop) {
      void window.evidenceDesktop
        .setPreferences(persistedPreference)
        .catch(() => undefined);
    } else {
      try {
        window.localStorage.setItem(
          PREFERENCE_KEY,
          JSON.stringify(persistedPreference),
        );
      } catch {
        /* Storage may be unavailable. */
      }
    }
  }, [directory, timeOffsetInput, shortcutPreferences, preferencesLoaded]);

  const checkHealth = React.useCallback(async () => {
    setHealth({ status: 'checking' });

    try {
      const response = await fetch('/api/local/health', {
        method: 'GET',
        cache: 'no-store',
      });
      const payload: unknown = await response.json().catch(() => null);

      if (!response.ok || (isRecord(payload) && payload.ok === false)) {
        throw new Error(getApiError(payload, '本地服务暂不可用'));
      }

      const data = (isRecord(payload) ? payload : {}) as HealthResponse;
      const coreTools = [
        ['FFmpeg', data.tools?.ffmpeg],
        ['FFprobe', data.tools?.ffprobe],
        ['ExifTool', data.tools?.exiftool],
      ] as const;
      const readyTools = coreTools
        .filter(([, status]) => status?.available)
        .map(([name]) => name);
      const missingTools = coreTools
        .filter(([, status]) => !status?.available)
        .map(([name]) => name);
      const ocrUnavailable = data.tools?.ocr?.available !== true;
      const ocrRequired = data.platform === 'darwin';
      const details =
        [
          readyTools.length > 0 ? `${readyTools.join(' + ')} 已就绪` : null,
          missingTools.length > 0 ? `${missingTools.join('、')} 不可用` : null,
          ocrUnavailable
            ? ocrRequired
              ? OCR_DEGRADED_HINT
              : '可选车牌识别插件未启用，支持手动填写或安装识别插件'
            : null,
        ]
          .filter((detail): detail is string => Boolean(detail))
          .join('；') || '本地扫描服务已就绪';
      setHealth({
        status:
          missingTools.length > 0 || (ocrRequired && ocrUnavailable)
            ? 'degraded'
            : 'online',
        details,
      });
    } catch (healthError) {
      setHealth({
        status: 'offline',
        details: getErrorMessage(healthError, '无法连接本地服务'),
      });
    }
  }, []);

  React.useEffect(() => {
    const frame = window.requestAnimationFrame(() => void checkHealth());
    return () => window.cancelAnimationFrame(frame);
  }, [checkHealth]);

  const performScan = React.useCallback(
    async (input: ScanInput) => {
      const hasFiles = Array.isArray(input.files) && input.files.length > 0;
      const targetDirectory = (input.directory ?? '').trim();
      if (!hasFiles && !targetDirectory) {
        const message = '请先选择视频文件或输入素材目录。';
        setError(message);
        throw new Error(message);
      }

      const requestId = ++scanSequence.current;
      const normalizedInput = {
        ...(hasFiles ? { files: input.files } : { directory: targetDirectory }),
        ...(input.sourcePluginId ? { sourcePluginId: input.sourcePluginId } : {}),
        ...(input.anchorPluginId ? { anchorPluginId: input.anchorPluginId } : {}),
        ...(input.selectedFiles?.length ? { selectedFiles: input.selectedFiles } : {}),
        timeOffsetSeconds: Number.isFinite(input.timeOffsetSeconds)
          ? input.timeOffsetSeconds
          : 0,
      };

      if (!hasFiles && targetDirectory) setDirectory(targetDirectory);
      setZeroPhotoPrompt(null);
      setTimeOffsetInput(String(normalizedInput.timeOffsetSeconds));
      setIsScanning(true);
      setError(null);
      invalidateActiveAnalysis();
      invalidateActiveExport();
      reviewGeneration.current += 1;
      reviewContext.current = null;
      localAnalysisEvent.current = null;
      manualEvidenceRef.current = false;
      setManualEvidenceSelected(false);
      setSelectedEvent(null);

      const batchId = crypto.randomUUID();
      activeImportBatch.current = batchId;
      featureUsed('import','start',batchId,{source:'library'});
      setCancellingImport(false);
      setImportProgress(null);
      const poll = setInterval(() => {
        void fetch(`/api/local/imports/${batchId}`)
          .then((r) => r.json())
          .then((value) => {
            if (requestId === scanSequence.current)
              setImportProgress(
                value as {
                  discovered: number;
                  photos: number;
                  inserted: number;
                  status: string;
                } | null,
              );
          })
          .catch(() => {});
      }, 400);
      try {
        const response = await fetch('/api/local/scan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...normalizedInput, batchId, usage:usageIdentity(batchId,'library') }),
        });
        const payload: unknown = await response.json().catch(() => null);

        if (!response.ok) {
          throw new Error(
            getApiError(payload, `扫描失败（${response.status}）`),
          );
        }
        if (!isScanResponse(payload)) {
          throw new Error('本地服务返回了无法识别的扫描结果。');
        }

        if (requestId === scanSequence.current) {
          setResult(payload);
          const usedPhotoAnchor = !normalizedInput.anchorPluginId || normalizedInput.anchorPluginId === 'builtin.anchor.photo';
          if (!hasFiles && usedPhotoAnchor && payload.events.length === 0 && payload.stats.videos > 0) {
            setZeroPhotoPrompt({
              directory: payload.root || targetDirectory,
              lockedVideos: payload.anchorStats?.lockedVideos ?? 0,
              totalVideos: payload.stats.videos,
            });
            setDirectory(payload.root || targetDirectory);
            return payload;
          }
          if (normalizedInput.timeOffsetSeconds !== 0)
            logUsage('feature_used','desktop',{source:'library',action:'calibrate',count:Math.min(payload.stats.matched,99)});
          try {
            const query = parseLibraryQuery(
              localStorage.getItem(LIBRARY_QUERY_KEY),
            );
            localStorage.setItem(
              LIBRARY_QUERY_KEY,
              JSON.stringify({
                ...query,
                search: '',
                date: '',
                toDate: '',
                status: 'all',
                submission: 'all',
                offset: 0,
                batchId,
              }),
            );
          } catch {
            /* Browsing remains usable without persistence. */
          }
          const importedQuery = localStorage.getItem(LIBRARY_QUERY_KEY);
          if (importedQuery)
            await window.evidenceDesktop?.setLibraryQuery?.(importedQuery);
          setImportMessage(
            `导入完成 · ${payload.events.length} 个案件 · 已定位到本次导入`,
          );
          setImportOpen(false);
          setDesktopView('exports');
          setHistoryDetailOpen(false);
          setLibraryMount((n) => n + 1);
          setHistoryRefresh((n) => n + 1);
          if (!hasFiles) setDirectory(payload.root || targetDirectory);
        }

        return payload;
      } catch (scanError) {
        if (requestId === scanSequence.current) {
          setError(getErrorMessage(scanError, '扫描失败，请重试。'));
        }
        throw scanError;
      } finally {
        clearInterval(poll);
        activeImportBatch.current = null;
        setCancellingImport(false);
        if (requestId === scanSequence.current) setIsScanning(false);
      }
    },
    [invalidateActiveAnalysis, invalidateActiveExport],
  );

  React.useEffect(() => {
    const documentWithContext = document as Document & {
      modelContext?: ModelContextLike;
    };
    const navigatorWithContext = navigator as Navigator & {
      modelContext?: ModelContextLike;
    };
    const modelContext =
      documentWithContext.modelContext ?? navigatorWithContext.modelContext;

    if (!modelContext || typeof modelContext.registerTool !== 'function')
      return;

    const controller = new AbortController();
    const registration = modelContext.registerTool(
      {
        name: 'scan_media_directory',
        description:
          '扫描本机行车记录仪素材目录，并按时间将事件照片与原始视频匹配。返回真实的文件统计、事件、匹配依据和警告。',
        inputSchema: {
          type: 'object',
          properties: {
            directory: {
              type: 'string',
              description: '要扫描的本地绝对目录；省略时使用页面当前目录。',
            },
            timeOffsetSeconds: {
              type: 'number',
              description:
                '照片时间校准秒数；可为负数，省略时使用页面当前设置。',
            },
          },
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: false,
          untrustedContentHint: true,
        },
        execute: async (rawInput) => {
          const input = isRecord(rawInput) ? rawInput : {};
          const current = preferencesRef.current;
          const toolDirectory =
            typeof input.directory === 'string'
              ? input.directory
              : current.directory;
          const toolOffset =
            typeof input.timeOffsetSeconds === 'number' &&
            Number.isFinite(input.timeOffsetSeconds)
              ? input.timeOffsetSeconds
              : current.timeOffsetSeconds;
          const scanResult = await performScan({
            directory: toolDirectory,
            timeOffsetSeconds: toolOffset,
          });

          return scanResult;
        },
      },
      { signal: controller.signal },
    );

    void Promise.resolve(registration).catch(() => {
      // WebMCP can be present but unavailable due to browser policy.
    });

    return () => controller.abort();
  }, [performScan]);

  const pickDirectory = React.useCallback(async () => {
    featureUsed('import','select','desktop',{source:'library'});
    setIsPicking(true);
    setError(null);

    try {
      if (window.evidenceDesktop) {
        const picked = await measuredWorkflow('import','select','desktop',() => window.evidenceDesktop!.chooseDirectory('source'),
          {source:'library'},result=>result?{}:{outcome:'cancelled'});
        if (picked) {setDirectory(picked); setSourceChoice('');}
        return;
      }
      const response = await fetch('/api/local/pick-directory', {
        method: 'POST',
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          getApiError(payload, `无法打开目录选择器（${response.status}）`),
        );
      }

      if (!isRecord(payload)) {
        throw new Error('目录选择器返回了无效结果。');
      }

      const pickedDirectory =
        typeof payload.directory === 'string'
          ? payload.directory
          : typeof payload.path === 'string'
            ? payload.path
            : null;
      if (pickedDirectory) setDirectory(pickedDirectory);
    } catch (pickError) {
      if (!window.evidenceDesktop) featureUsed('import','select','desktop',{source:'library',outcome:'failed',reason:'request_error'});
      setError(getErrorMessage(pickError, '无法选择目录。'));
    } finally {
      setIsPicking(false);
    }
  }, []);

  const pickMediaFiles = React.useCallback(async () => {
    if (!window.evidenceDesktop?.chooseMediaFiles) return;
    setIsPicking(true);
    setError(null);
    try {
      const files = await window.evidenceDesktop.chooseMediaFiles();
      if (files && files.length > 0) {
        setImportMode('files');
        setSelectedMediaFiles(files);
        setZeroPhotoPrompt(null);
        setImportOpen(true);
      }
    } catch (pickError) {
      setError(getErrorMessage(pickError, '无法选择视频文件。'));
    } finally {
      setIsPicking(false);
    }
  }, []);

  const submitScan = React.useCallback(
    (event?: React.SubmitEvent<HTMLFormElement>) => {
      event?.preventDefault();
      if (importMode === 'files') {
        void performScan({
          files: selectedMediaFiles,
          timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
          anchorPluginId: 'builtin.anchor.all-videos',
        }).catch(() => undefined);
        return;
      }
      void performScan({
        directory,
        timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
        sourcePluginId: activeSourceProbe?.choices.some(plugin => plugin.id === sourceChoice) ? sourceChoice : undefined,
        anchorPluginId: activeAnchorId || undefined,
        ...(requiresVideoPickPreview ? { selectedFiles: checkedVideoPaths } : {}),
      }).catch(() => undefined);
    },
    [
      activeAnchorId,
      activeSourceProbe?.choices,
      checkedVideoPaths,
      directory,
      importMode,
      performScan,
      requiresVideoPickPreview,
      selectedMediaFiles,
      sourceChoice,
      timeOffsetInput,
    ],
  );

  async function switchPlatform(channel: string) {
    if (!selectedEvent || switchingRef.current || isExporting) return;
    const eventId = selectedEvent.id;
    switchingRef.current = true;
    setSwitchingReview(true);
    setWorkflowMessage('');
    try {
      if (draftRef.current) saveQueueRef.current?.enqueue(draftRef.current);
      if (saveQueueRef.current && !(await saveQueueRef.current.flush())) return;
      const stateResponse = await fetch(`/api/local/history/${encodeURIComponent(eventId)}/state`);
      if (!stateResponse.ok) throw Error('无法读取最新案件状态。');
      const {revision} = await stateResponse.json() as {revision: number};
      const response = await fetch(`/api/local/history/${encodeURIComponent(eventId)}/command`, {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({revision,
          requestId:crypto.randomUUID(), command:channel === 'offline' ? 'transfer_offline' : 'offline_online',
          note:channel === 'offline' ? '已选择线下交警反馈' : undefined})});
      const result = await response.json();
      if (!response.ok) throw Error(getApiError(result, '无法切换目标平台。'));
      const updated = await fetch(`/api/local/history/${encodeURIComponent(eventId)}/state`).then(r => r.json()) as {workflowState: CaseState; revision: number; reviewRevision: number; hasCurrentExport?: boolean};
      onCaseState(updated.workflowState, updated.revision, updated.reviewRevision, updated.hasCurrentExport);
      setHistoryRefresh(n => n + 1);
    } catch (error) {setWorkflowMessage(getErrorMessage(error, '无法切换目标平台。'));}
    finally {switchingRef.current = false; setSwitchingReview(false);}
  }
  const selectedId = selectedEvent?.id;
  React.useEffect(() => {
    if ((!frontExporting && !detachedAllowed) || !selectedId) return;
    const controller = new AbortController();
    const started = backgroundJob?.startedAt ?? Date.now();
    let busy = false;
    const timer = window.setInterval(() => {
      setExportElapsed(Math.floor((Date.now() - started) / 1000));
      if (busy || detachedAllowed) return;
      busy = true;
      void fetch(`/api/local/export-progress/${selectedId}`, {
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((value) => {
          if (
            !controller.signal.aborted &&
            isRecord(value) &&
            typeof value.stage === 'string'
          )
            setExportStage(value.stage);
        })
        .catch(() => {})
        .finally(() => {
          busy = false;
        });
    }, 1000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [frontExporting, detachedAllowed, selectedId, backgroundJob?.startedAt]);
  const selectedMatch = selectedEvent?.match;
  const reviewExports=React.useMemo(()=>{
    const saved=selectedEvent?.review?.exports ?? [];
    if(!exportPreviewFallback || saved.some(item=>item.caseId===exportPreviewFallback.caseId))return saved;
    return [...saved,exportPreviewFallback];
  },[selectedEvent?.review?.exports,exportPreviewFallback]);
  const selectedExport=reviewExports.find(item=>item.caseId===selectedExportId) ?? reviewExports.at(-1);
  const relatedVideos = React.useMemo(
    () =>
      [...(selectedEvent?.relatedVideos ??
      (selectedMatch ? [selectedMatch.video] : []))].sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime)),
    [selectedEvent?.relatedVideos, selectedMatch],
  );
  const playerVideo =
    relatedVideos.find((video) => video.id === playerVideoId) ??
    selectedMatch?.video;
  const playerSourceKey = `${selectedEvent?.id ?? ''}:${playerVideo?.id ?? ''}:${playerVideo?.fingerprint ?? ''}`;
  const selectedEvidenceTiming = evidenceTiming(evidenceFrames, relatedVideos);
  const captureReady = useVideoFrameReady(videoRef, playerSourceKey);
  const captureCurrentFrame = async () => {
    const video = videoRef.current;
    if (!video || !playerVideo || video.readyState < 2 || video.seeking || video.error) return null;
    const context = reviewContext.current;
    const targetVideo = playerVideo;
    const rawOffset = await pauseReviewFrame(video);
    if (rawOffset === null || videoRef.current !== video || reviewContext.current !== context) return null;
    let offset = rawOffset;
    try {
      const offsets = await loadVideoFrameOffsets({ id: targetVideo.id, fingerprint: targetVideo.fingerprint });
      if (videoRef.current !== video || reviewContext.current !== context) return null;
      offset = displayedFrameTime(offsets, rawOffset) ?? rawOffset;
    } catch {
      // Fall back to the microsecond pause position if the frame index is temporarily unavailable.
    }
    return {videoId:targetVideo.id,offset};
  };
  const changeEvidenceFrames = (frames:EvidenceSelection[], action: 'replace' | 'adjust' | 'clear_frame', role:EvidenceRole) => {
    if (!selectedEvent) return;
    if (action === 'replace' || action === 'adjust') setEvidencePreview(null);
    logUsage('field_edit',selectedEvent.id,{field:'evidence',editMethod:'frame'});
    logUsage('evidence_action',selectedEvent.id,{action,role,feature:'evidence'});
    manualEvidenceRef.current=true;
    setManualEvidenceSelected(true);
    const sourceChanged = evidenceAnalysisKey(frames) !== evidenceAnalysisKey(evidenceFrames);
    if(sourceChanged){
      invalidateActiveAnalysis();
      frames=frames.map(f=>({...f,manualConfirmed:false}));
      setAnalysis(current=>current ? {...current,evidenceKey:undefined,plates:[],confirmedPlate:undefined,cloudJudgment:undefined,cloudAttempts:undefined} : current);
    }
    setEvidenceFrames(frames);
    if (sourceChanged) setFramesReady(false);
    setReviewStatus('unreviewed');
    setExportResult(null);
  };
  const captureEvidenceFrame = async (role: EvidenceRole) => {
    if (!captureReady || switchingReview || staleReview || isAnalyzing || isExporting) return;
    const current = await captureCurrentFrame();
    if (!current) return;
    const frames = replaceEvidenceFrame(evidenceFrames, relatedVideos, role, current.videoId, current.offset);
    if (frames) {
      setEvidencePreview(null);
      changeEvidenceFrames(frames, 'replace', role);
    }
  };
  const openPlateRegionDialog = async () => {
    if (!playerVideo || !videoRef.current || !selectedEvent?.match || !reviewContext.current) return;
    if (!captureReady || isAnalyzing || switchingReview || staleReview) return;
    const current = await captureCurrentFrame();
    if (!current || !reviewContext.current) return;
    plateReadController.current?.abort();
    setPlateReading(false);
    setPlateReadMessage('');
    setPlateRegion({
      caseId: selectedEvent.id,
      generation: reviewContext.current.generation,
      photoId: selectedEvent.photo.id,
      videoId: selectedEvent.match.video.id,
      regionVideoId: playerVideo.id,
      sourceFingerprint: playerVideo.fingerprint,
      offsetSeconds: current.offset,
      eventTime: reviewedEventTimeRef.current,
    });
  };

  React.useEffect(() => {
    void fetch('/api/local/settings')
      .then((r) => r.json())
      .then((value) => {
        if (isRecord(value) && typeof value.outputDirectory === 'string') {
          setOutputDirectoryDraft(value.outputDirectory);
          setSavedOutputDirectory(value.outputDirectory);
          setRetentionDays(typeof value.retentionDays === 'number' ? String(value.retentionDays) : '');
          if (Array.isArray(value.sources)) setExportSources(value.sources as StorageSource[]);
        }
      })
      .catch(() => setSettingsError('无法读取导出设置。'));
    void fetch('/api/local/archive-settings')
      .then(r => { if (!r.ok) throw Error(); return r.json(); })
      .then(value => {
        if (isRecord(value) && typeof value.archiveDirectory === 'string') {
          setArchiveDirectoryDraft(value.archiveDirectory);
          setSavedArchiveDirectory(value.archiveDirectory);
          setArchiveRetentionDays(typeof value.retentionDays === 'number' ? String(value.retentionDays) : '');
          if (Array.isArray(value.sources)) setArchiveSources(value.sources as StorageSource[]);
        }
      })
      .catch(() => setSettingsError('无法读取归档设置。'));
  }, []);
  React.useEffect(() => {
    if (!migrationRunning) return;
    let stopped=false;
    const poll=()=>void fetch('/api/local/storage-progress').then(r=>r.json()).then(value=>{
      if (!stopped && isRecord(value) && value.running === true && typeof value.phase === 'string' &&
        typeof value.completedBytes === 'number' && typeof value.totalBytes === 'number' &&
        typeof value.completedFolders === 'number' && typeof value.totalFolders === 'number') setMigrationProgress(value as StorageProgress);
    }).catch(()=>{});
    poll();
    const timer=window.setInterval(poll,500);
    return ()=>{stopped=true;window.clearInterval(timer);};
  },[migrationRunning]);
  const openMigrationDialog = (kind:'export'|'archive',directory:string) => {
    const sources=(kind==='export'?exportSources:archiveSources).filter(item=>item.available>0 && item.directory!==directory);
    setSettingsError(null); setMigrationResult(null); setMigrationProgress(null);
    setMigrationDialog({kind,directory,source:sources[0]?.directory??''});
  };
  const saveOutputDirectory = async (directory: string, choice?:{migrate:boolean;source?:string}) => {
    if (retentionDays && (!/^\d+$/.test(retentionDays) || Number(retentionDays) < 1 || Number(retentionDays) > 36500)) {
      setSettingsError('保存时间须为 1 至 36500 天。');
      return;
    }
    if (!choice && savedOutputDirectory && directory.trim() !== savedOutputDirectory) { openMigrationDialog('export',directory); return; }
    const migrate = choice?.migrate ?? false;
    if(migrate) { setMigrationRunning(true);setMigrationResult(null);setMigrationProgress(null); }
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      const response = await fetch('/api/local/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outputDirectory: directory, retentionDays: retentionDays ? Number(retentionDays) : null, migrate, sourceDirectory:choice?.source }),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(getApiError(value, '无法保存目录'));
      if (isRecord(value) && typeof value.outputDirectory === 'string') {
        setOutputDirectoryDraft(value.outputDirectory);
        setSavedOutputDirectory(value.outputDirectory);
        setRetentionDays(typeof value.retentionDays === 'number' ? String(value.retentionDays) : '');
        if (Array.isArray(value.sources)) setExportSources(value.sources as StorageSource[]);
        const moved = new Map<string, string>();
        if (Array.isArray(value.migrated)) for (const item of value.migrated) {
          if (isRecord(item) && typeof item.oldPath === 'string' && typeof item.newPath === 'string') moved.set(item.oldPath, item.newPath);
        }
        if (moved.size) {
          setSelectedEvent(current => current?.review ? {
            ...current,
            review: {...current.review, exports: current.review.exports.map(item => ({...item, casePath:moved.get(item.casePath) ?? item.casePath}))},
          } : current);
          setExportResult(current => current ? {...current, casePath:moved.get(current.casePath) ?? current.casePath} : current);
        }
        if (Array.isArray(value.migrated) && value.migrated.some(item => isRecord(item) && item.originalRetained === true)) {
          setSettingsError('材料已复制到新位置并更新记录，但部分原文件因变化或无法删除而保留，请检查原位置。');
        }
        if(migrate) {
          const count=Array.isArray(value.migrated)?value.migrated.length:0;
          const retained=Array.isArray(value.migrated)?value.migrated.filter(item=>isRecord(item)&&item.originalRetained===true).length:0;
          setMigrationResult(`已迁移 ${count} 个文件夹${retained ? `；${retained} 个原文件夹未能删除，请检查原位置` : ''}。`);
        } else setMigrationDialog(null);
        setLibraryMount(n => n + 1);
        setExportPreviewFallback(current => current ? {...current, casePath:moved.get(current.casePath) ?? current.casePath} : current);
      }
    } catch (e) {
      setSettingsError(getErrorMessage(e, '无法保存目录'));
    } finally {
      if(migrate) setMigrationRunning(false);
      setSettingsBusy(false);
    }
  };
  const chooseOutputDirectory = async () => {
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      if (window.evidenceDesktop) {
        const picked = await window.evidenceDesktop.chooseDirectory();
        if (picked) await saveOutputDirectory(picked);
        return;
      }
      const response = await fetch('/api/local/pick-directory', {
        method: 'POST',
      });
      const value = await response.json();
      if (!response.ok) throw new Error(getApiError(value, '无法选择目录'));
      if (
        isRecord(value) &&
        typeof value.directory === 'string' &&
        value.directory
      )
        await saveOutputDirectory(value.directory);
    } catch (e) {
      setSettingsError(getErrorMessage(e, '无法选择目录'));
    } finally {
      setSettingsBusy(false);
    }
  };
  const saveArchiveDirectory = async (directory: string, choice?:{migrate:boolean;source?:string}) => {
    if (archiveRetentionDays && (!/^\d+$/.test(archiveRetentionDays) || Number(archiveRetentionDays) < 1 || Number(archiveRetentionDays) > 36500)) {
      setSettingsError('归档保存时间须为 1 至 36500 天。');
      return;
    }
    if(!choice && savedArchiveDirectory && directory.trim()!==savedArchiveDirectory) {openMigrationDialog('archive',directory);return;}
    const migrate=choice?.migrate??false;
    if(migrate) {setMigrationRunning(true);setMigrationResult(null);setMigrationProgress(null);}
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      const response = await fetch('/api/local/archive-settings', {
        method:'PUT', headers:{'content-type':'application/json'},
        body:JSON.stringify({archiveDirectory:directory,retentionDays:archiveRetentionDays ? Number(archiveRetentionDays) : null,migrate,sourceDirectory:choice?.source}),
      });
      const value = await response.json();
      if (!response.ok) throw Error(getApiError(value,'无法保存归档设置'));
      if (isRecord(value) && typeof value.archiveDirectory === 'string') {
        setArchiveDirectoryDraft(value.archiveDirectory);
        setSavedArchiveDirectory(value.archiveDirectory);
        setArchiveRetentionDays(typeof value.retentionDays === 'number' ? String(value.retentionDays) : '');
        if(Array.isArray(value.sources)) setArchiveSources(value.sources as StorageSource[]);
        setLibraryMount(n => n + 1);
        setHistoryRefresh(n => n + 1);
        if (typeof value.retained === 'number' && value.retained > 0)
          setSettingsError(`归档已迁移并更新记录，但 ${value.retained} 份原归档因变化或无法删除而保留，请检查原位置。`);
        if(migrate) setMigrationResult(`已迁移 ${typeof value.migrated==='number'?value.migrated:0} 份归档${typeof value.retained==='number'&&value.retained>0?`；${value.retained} 份原归档未能删除，请检查原位置`:''}。`);
        else setMigrationDialog(null);
      }
    } catch (error) { setSettingsError(getErrorMessage(error,'无法保存归档设置')); }
    finally { if(migrate) setMigrationRunning(false);setSettingsBusy(false); }
  };
  const chooseArchiveDirectory = async () => {
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      if (window.evidenceDesktop) {
        const picked = await window.evidenceDesktop.chooseDirectory();
        if (picked) await saveArchiveDirectory(picked);
      } else {
        const response = await fetch('/api/local/pick-directory',{method:'POST'});
        const value = await response.json();
        if (!response.ok) throw Error(getApiError(value,'无法选择目录'));
        if (isRecord(value) && typeof value.directory === 'string' && value.directory) await saveArchiveDirectory(value.directory);
      }
    } catch (error) { setSettingsError(getErrorMessage(error,'无法选择归档目录')); }
    finally { setSettingsBusy(false); }
  };
  const readNext = async (event: ScanEvent) => {
    const next = await neighbor.resolve() as ScanEvent | null;
    if (!next || !features.navigation) return next;
    const result = await fetch(`/api/local/history/${encodeURIComponent(next.id)}/state`);
    if (result.ok) {
      const state = await result.json() as {workflowState:CaseState; reviewRevision:number};
      if (state.reviewRevision === (next.review?.revision ?? 0) && state.workflowState !== 'ignored' &&
          (queueMode === 'browse' || state.workflowState === 'unreviewed')) return next;
    } else if (result.status !== 404) throw Error('无法核对下一案，请重试。');
    const ids = historyQueue.current;
    return await findReviewNeighbor(ids.slice(ids.indexOf(event.id) + 1), queueMode, true, AbortSignal.timeout(15_000)) as ScanEvent | null;
  };
  const measuredNext = (event: ScanEvent) => measuredWorkflow(
    'navigation','next',event.id,() => readNext(event),{},
    next => next ? {count:1} : {count:0,outcome:'skipped',reason:'no_results'},
  );
  const ignoreEvent = async (event: ScanEvent) => {
    const queue = saveQueueRef.current;
    if (switchingRef.current || !queue || isExporting || staleReview) return;
    featureUsed('navigation','ignore',event.id);
    const observed = workflowVersion.current;
    switchingRef.current = true;
    setSwitchingReview(true);
    try {
      invalidateActiveAnalysis();
      plateReadController.current?.abort();
      setPlateReading(false);
      if (draftRef.current) queue.enqueue(draftRef.current);
      if (!(await queue.flush())) {
        featureUsed('navigation','ignore',event.id,{outcome:'blocked',reason:'not_ready'});
        return;
      }
      const path = `/api/local/history/${encodeURIComponent(event.id)}`;
      const stateResponse = await fetch(path + '/state');
      if (!stateResponse.ok) throw Error('案件状态读取失败，请重试。');
      const state = (await stateResponse.json()) as {revision:number; reviewRevision:number};
      if (state.reviewRevision !== queue.revision || (observed?.id === event.id &&
          state.revision - state.reviewRevision !== observed.revision - observed.reviewRevision)) {
        throw Error('案件已在其他位置更新，请重新打开后再操作。');
      }
      const requestId = crypto.randomUUID();
      const body = JSON.stringify({
        usage:usageIdentity(event.id), command:'ignore', revision:state.revision, requestId,
      });
      const update = () => fetch(path + '/command', {
        method:'POST', headers:{'content-type':'application/json'}, body, signal:AbortSignal.timeout(10_000),
      });
      const response = await update().catch(() => update());
      if (!response.ok) throw Error(getApiError(await response.json(), '操作失败'));
      logUsage('navigation', event.id, {action:'ignore', commandId:requestId, revision:state.revision});
      const next = await measuredNext(event).catch(() => null);
      saveQueueRef.current = null;
      draftRef.current = null;
      reviewContext.current = null;
      reviewGeneration.current++;
      setHistoryRefresh(n => n + 1);
      if (next) openReview(next, 'review', usageHandoff(event.id), `已忽略上一案 · 进入 ${next.review?.draft.fields.plate || formatEventTime(next.eventTime)}`);
      else {
        setSelectedEvent(null);
        setDesktopView('exports');
      }
    } catch (e) {
      featureUsed('navigation','ignore',event.id,{outcome:'failed',reason:'request_error'});
      setSaveError(getErrorMessage(e, '忽略失败'));
    } finally {
      switchingRef.current = false;
      setSwitchingReview(false);
    }
  };

  const reviewTiming =
    selectedEvent && selectedMatch
      ? resolveReviewTiming({
          eventTime: reviewedEventTime,
          videoStartTime: selectedMatch.video.startTime,
          videoDurationSeconds: selectedMatch.video.durationSeconds,
        })
      : null;

  const desktopLocation = typeof window !== 'undefined' && Boolean(window.evidenceDesktop);
  const protectedLocation = desktopLocation && ((reviewExports.length > 0 && stateOwner !== selectedId) || [
    'awaiting_review', 'approved', 'rejected', 'offline_reported',
  ].includes(caseState));
  const useFrameGps = desktopLocation && !protectedLocation && !staleReview && reviewStatus === 'unreviewed' &&
    canResampleEvidenceGps(gpsInput) && (manualEvidenceSelected || evidenceFrames.some(frame => frame.role === 'during' && frame.manualConfirmed));
  const gpsFrame = useFrameGps ? activeEvidenceGpsFrame(evidenceFrames, relatedVideos, manualEvidenceSelected) : null;
  const frameGpsRequest = gpsFrame && selectedEvent
    ? JSON.stringify({ ...gpsFrame, photoId: selectedEvent.photo.id })
    : '';
  const frameGpsKey = useFrameGps && selectedEvent ? `${reviewVisit}:${frameGpsRequest}` : '';
  const [frameGps, setFrameGps] = React.useState<{ key: string; samples: EvidenceGpsSamples | null } | null>(null);
  const frameGpsBusy = Boolean(frameGpsRequest && frameGps?.key !== frameGpsKey);
  const frameGpsSamples = frameGpsKey && frameGps?.key === frameGpsKey ? frameGps.samples : null;
  const gpsReview = React.useMemo(
    () => frameGpsKey ? reviewEvidenceGps(gpsInput, frameGpsSamples) : gpsInput,
    [frameGpsKey, frameGpsSamples, gpsInput],
  );
  const gpsCandidates = frameGpsKey ? evidenceGpsCandidates(frameGpsSamples) : selectedEvent?.gpsCandidates;
  const activeOnlinePlatforms = React.useMemo(() => {
    const all = marketState?.plugins ?? [];
    return all
      .filter(
        (plugin) =>
          plugin.status === 'active' &&
          plugin.manifest.provides.includes('platform.material@1') &&
          (plugin.platformPolicy?.channel ?? plugin.manifest.materialSpec?.channel) !== 'offline',
      )
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }, [marketState?.plugins]);
  const offlinePlatformPlugin = React.useMemo(
    () =>
      marketState?.plugins.find(
        (plugin) =>
          (plugin.platformPolicy?.channel ?? plugin.manifest.materialSpec?.channel) === 'offline',
      ),
    [marketState?.plugins],
  );
  const platformSelection = React.useMemo(() => {
    if (offlineStates.includes(caseState)) {
      return {
        id: 'offline',
        name: offlinePlatformPlugin?.name ?? '线下交警反馈',
        maxBytes: null as number | null,
        requireGps: false,
        missing: false,
      };
    }
    if (targetPlatformId === 'local-only') {
      return {
        id: 'local-only',
        name: '仅本地导出',
        maxBytes: null as number | null,
        requireGps: false,
        missing: false,
      };
    }
    if (targetPlatformId) {
      const selected = activeOnlinePlatforms.find((plugin) => plugin.id === targetPlatformId);
      if (selected) {
        const policy = selected.platformPolicy ?? selected.manifest.materialSpec;
        return {
          id: selected.id,
          name: selected.name,
          maxBytes: typeof policy?.maxBytes === 'number' && policy.maxBytes > 0 ? policy.maxBytes : null,
          requireGps: policy?.requireGps ?? true,
          missing: false,
        };
      }
      if (marketState) {
        const storedPlugin = marketState.plugins.find((plugin) => plugin.id === targetPlatformId);
        return {
          id: targetPlatformId,
          name: storedPlugin?.name ?? targetPlatformId,
          maxBytes: null as number | null,
          requireGps: true,
          missing: true,
        };
      }
    }
    if (activeOnlinePlatforms.length > 0) {
      const preferredId = marketState?.defaults?.['platform.material@1'];
      const first = (preferredId ? activeOnlinePlatforms.find((plugin) => plugin.id === preferredId) : undefined) ?? activeOnlinePlatforms[0];
      const policy = first.platformPolicy ?? first.manifest.materialSpec;
      return {
        id: first.id,
        name: first.name,
        maxBytes: typeof policy?.maxBytes === 'number' && policy.maxBytes > 0 ? policy.maxBytes : null,
        requireGps: policy?.requireGps ?? true,
        missing: false,
      };
    }
    return {
      id: 'local-only',
      name: '仅本地导出',
      maxBytes: null as number | null,
      requireGps: false,
      missing: false,
    };
  }, [activeOnlinePlatforms, caseState, marketState, offlinePlatformPlugin, targetPlatformId]);
  const platformUnavailable = mygo ? platformSelection.missing : false;
  const readiness = selectedMatch
    ? reviewIssues({
        offline: offlineStates.includes(caseState),
        requireGps: platformSelection.requireGps,
        stale: staleReview,
        fields: caseFields,
        gps: gpsReview,
        frames: evidenceFrames,
        videos: relatedVideos,
        eventTime: reviewedEventTime,
        videoStartTime: selectedMatch.video.startTime,
        videoDurationSeconds: selectedMatch.video.durationSeconds,
      })
    : [];
  const focusIssue = (id: string) => {
    if (selectedEvent) logUsage('feature_interaction',selectedEvent.id,{feature:'review_save',action:'select',issues:[id]});
    setWorkspaceTab('review');
    setReviewGroup(reviewGroupForIssue(id));
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el instanceof HTMLDetailsElement) el.open = true;
      let parent = el?.parentElement;
      while (parent) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
      const target = id === 'case-plate' || id === 'review-location' ? el?.querySelector('input') ?? el : el;
      const behavior = mygo && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
      target?.scrollIntoView({ behavior, block: 'center' });
      target?.focus({ preventScroll: true });
    });
  };
  const selectGps = (gps: GpsReview) => {
    if (selectedEvent) featureUsed('location', 'select', selectedEvent.id);
    setGpsReview({ ...gps, manualSelection: true });
    setReviewStatus('unreviewed');
    setExportResult(null);
  };
  const locationQuery = JSON.stringify(resolveReviewedGps(gpsReview));
  const locationKey = selectedId && !protectedLocation && locationQuery !== 'null'
    ? JSON.stringify([reviewVisit, frameGpsKey, locationQuery]) : '';
  const activeLocation = React.useRef({ frameGpsKey, locationKey });
  React.useLayoutEffect(() => {
    activeLocation.current = { frameGpsKey, locationKey };
  }, [frameGpsKey, locationKey]);
  const locationBusy = frameGpsBusy || Boolean(locationKey && locationFor !== locationKey);
  React.useEffect(() => {
    if (!frameGpsRequest) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && activeLocation.current.frameGpsKey === frameGpsKey &&
      reviewContext.current?.generation === reviewVisit;
    void fetch('/api/local/location/evidence-gps', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: frameGpsRequest, signal: controller.signal,
    }).then(async response => response.ok ? await response.json() as EvidenceGpsSamples : null)
      .catch(() => null)
      .then(samples => {
        if (!current()) return;
        setCaseFields(fields => {
          const next = { ...fields };
          for (const field of ['province', 'city', 'district', 'road', 'nearbyIntersection'] as const) {
            if (!dirtyFieldsRef.current[field]) next[field] = '';
          }
          return next;
        });
        setAnalysis(previous => previous ? { ...previous, location: {
          province: '', city: '', district: '', road: '', nearbyIntersection: '',
          confidence: 0, uncertainty: [], provider: 'unavailable',
        } } : previous);
        setLocationFor('');
        setFrameGps({ key: frameGpsKey, samples });
      });
    return () => controller.abort();
  }, [frameGpsKey, frameGpsRequest, reviewVisit]);

  React.useEffect(() => {
    if (!selectedId || !locationKey || locationFor === locationKey || switchingReview) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && !switchingRef.current &&
      activeLocation.current.locationKey === locationKey && reviewContext.current?.generation === reviewVisit;
    void measuredOperation(selectedId,'context',()=>fetch('/api/local/location', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({...JSON.parse(locationQuery),measurementEventId:selectedId,usage:usageIdentity(selectedId)}),
      signal: controller.signal,
    }),{},r=>({failed:!r.ok}))
      .then((r) => {
        if (!r.ok) throw new Error();
        return r.json();
      })
      .then((value) => {
        if (current()) {
          const location = value as EventAnalysisResult['location'];
          setLocationDetail(location);
          setLocationFor(locationKey);
          setAnalysis(current=>current?{...current,location}:current);
          setCaseFields((current) => {
            const next = { ...current };
            for (const field of [
              'province',
              'city',
              'district',
              'road',
              'nearbyIntersection',
            ] as const) {
              if (
                draftRef.current?.status !== 'confirmed' &&
                !dirtyFieldsRef.current[field] &&
                typeof location[field] === 'string'
              )
                next[field] = location[field];
            }
            return next;
          });
        }
      })
      .catch(() => {
        if (current()) {
          setLocationDetail(null);
          setLocationFor(locationKey);
        }
      });
    return () => controller.abort();
  }, [selectedId, locationKey, locationQuery, locationFor, reviewVisit, switchingReview]);
  const shownLocation =
    locationKey && locationFor === locationKey
      ? locationDetail
      : undefined;
  const highwayReference = suggestHighwayReference(
    caseFields,
    shownLocation?.locationChoices,
    Boolean(dirtyFields.nearbyIntersection),
  );
  React.useEffect(() => {
    if (!highwayReference || reviewStatus === 'confirmed' || staleReview) return;
    setCaseFields(current =>
      (dirtyFieldsRef.current.nearbyIntersection && current.nearbyIntersection.trim()) ||
      current.nearbyIntersection === highwayReference
        ? current
        : { ...current, nearbyIntersection: highwayReference },
    );
    // Clearing the field opts into the automatic reference again; a later GPS
    // lookup must be able to replace it without treating it as a manual edit.
    if (dirtyFieldsRef.current.nearbyIntersection && !caseFields.nearbyIntersection.trim()) {
      const next = { ...dirtyFieldsRef.current };
      delete next.nearbyIntersection;
      dirtyFieldsRef.current = next;
      setDirtyFields(next);
    }
  }, [highwayReference, caseFields.nearbyIntersection, reviewStatus, staleReview]);
  const evidenceConfirmed=evidenceFrames.length===3 && evidenceFrames.every(f=>f.manualConfirmed) && !validateEvidence(evidenceFrames,relatedVideos,false);
  const currentPlateCandidates=[
    ...(analysis?.evidenceKey===evidenceAnalysisKey(evidenceFrames) && evidenceConfirmed ? analysis.plates : []),
    ...(analysis?.regionPlates ?? []).filter(p => relatedVideos.some(v => v.id === p.sourceVideoId && v.fingerprint === p.sourceFingerprint)),
  ];
  const plateConfirmed=confirmedAnalysisPlate(analysis,evidenceFrames,caseFields.plate);
  const cloudReview = currentCloudJudgment(
    analysis?.cloudJudgment,
    caseFields.plate,
    analysis?.evidenceKey ? selectedEvidenceTiming?.eventTime ?? reviewedEventTime : reviewedEventTime,
    relatedVideos,
    evidenceFrames,
  );
  const openReview = (
    event: ScanEvent,
    intent: 'review' | 'export' = 'review',
    previous?: VisitHandoff,
    transitionHint?: string,
  ) => {
    setHandoff(previous);
    setFeatures(rollout.features);
    setStateOwner('');
    workflowVersion.current = null;
    setQueueIds(historyQueue.current);
    const nextIndex = historyQueue.current.indexOf(event.id) + 1;
    setQueuePosition({
      index: nextIndex,
      total: historyQueue.current.length,
    });
    evidencePreviewRef.current = null;
    setEvidencePreview(null);
    setWorkspaceTab(intent);
    setReviewGroup('evidence');
    reviewSidebarRef.current?.scrollTo({top: 0});
    setCaseState('unreviewed');
    setHasCurrentExport(null);
    setSelectedExportId('');
    setExportPreviewFallback(null);
    invalidateActiveAnalysis();
    invalidateActiveExport();
    const generation = reviewGeneration.current + 1;
    reviewGeneration.current = generation;
    setReviewVisit(generation);
    playbackIntentRef.current = createPlaybackIntent(
      generation,
      event.match?.video.id ?? '',
      event.match?.video.fingerprint ?? '',
      intent === 'review',
    );
    showTransitionNotice(
      transitionHint ??
        (previous
          ? `已切至 · ${event.review?.draft.fields.plate || formatEventTime(event.eventTime)}${historyQueue.current.length && nextIndex > 0 ? `（${nextIndex}/${historyQueue.current.length}）` : ''}`
          : ''),
    );
    reviewContext.current = {
      eventId: event.id,
      generation,
      requestId: 0,
    };
    const stored = event.review;
    const videos =
      event.relatedVideos ?? (event.match ? [event.match.video] : []);
    const stale = Boolean(
      stored &&
      (stored.draft.sourceKey !== event.sourceKey ||
        stored.draft.evidence?.some(
          (frame) =>
            videos.find((video) => video.id === frame.videoId)?.fingerprint !==
            frame.sourceFingerprint,
        )),
    );
    // Reopen drafts without a saved analysis; a saved analysis is already the local
    // first-pass result and should not trigger a redundant full OCR run.
    localAnalysisEvent.current = stored?.draft.analysis ? event.id : null;
    setWorkflowMessage(event.sourceNotice || (stored?.exports.length && stored.draft.evidenceOrigin === 'manual' && !stored.draft.evidence?.length
      ? '请从原片重新选择三张证据图并核对视频范围，复核后可再次提交。上一轮材料和审核记录已保留。'
      : ''));
    setSelectedEvent(event);
    setPlateRegion(null);
    plateReadController.current?.abort();
    plateTargetRef.current = null;
    plateReads.current.clear();
    setReadTargetKey(null);
    setPlateTarget(null);
    setPlateReading(false);
    setPlateReadMessage('');
    setLocationDetail(null);
    setLocationFor('');
    setContextError(null);
    setIsReadingContext(false);
    setFramesReady(false);
    setUploadCodec(stored?.draft.uploadCodec ?? 'h264');
    setMuteAudio(stored?.draft.muteAudio ?? true);
    setTargetPlatformId(stored?.draft.targetPlatformId ?? '');
    setExportRange(stored?.draft.exportRange ?? null);
    setGpsReview(initialGpsReview(stored?.draft.gps, event.gps, event.gpsSource));
    setPlayerVideoId(event.match?.video.id ?? '');
    setEvidenceImagesFor('');
    manualSeekRef.current = null;
    const storedEvidence = stored?.draft.evidence ?? [];
    // Explicit provenance wins; legacy records remain protected until the user reselects.
    const storedEvidenceOrigin = resolvedEvidenceOrigin(
      stored?.draft ?? { evidence: storedEvidence },
    );
    manualEvidenceRef.current = storedEvidenceOrigin !== 'automatic';
    setManualEvidenceSelected(manualEvidenceRef.current);
    setEvidenceFrames(
      stored?.draft.evidence ?? suggestEvidence(event.eventTime, videos),
    );
    const storedFields = { ...emptyCaseFields, ...stored?.draft.fields };
    const storedDirty = stored?.draft.dirty ?? {};
    setCaseFields(storedFields);
    resetDirtyFields();
    dirtyFieldsRef.current = storedDirty;
    setDirtyFields(dirtyFieldsRef.current);
    reviewedEventTimeRef.current = stored?.draft.eventTime ?? event.eventTime;
    setReviewedEventTime(reviewedEventTimeRef.current);
    setAnalysis((stored?.draft.analysis as EventAnalysisResult | null) ?? null);
    setReviewStatus(
      stale ? 'unreviewed' : (stored?.draft.status ?? 'unreviewed'),
    );
    setStaleReview(stale);
    setSaveError(null);
    setSaveLabel(stored ? '已恢复本地复核记录' : '正在保存草稿');
    saveQueueRef.current = new ReviewSaveQueue(
      stored?.revision ?? 0,
      stored?.draft ?? null,
      (revision, draft) => saveReviewRequest(event.id, revision, draft, undefined, usageIdentity(event.id)),
      (record) => {
        setResult((current) =>
          current
            ? {
                ...current,
                events: current.events.map((item) =>
                  item.id === event.id &&
                  item.sourceKey === record.draft.sourceKey &&
                  (item.review?.revision ?? 0) <= record.revision
                    ? { ...item, review: record }
                    : item,
                ),
              }
            : current,
        );
        if (reviewContext.current?.generation === generation) {
          setSelectedEvent((current) =>
            current?.id === event.id ? { ...current, review: record } : current,
          );
          setSaveError(null);
        }
      },
      (message) => {
        if (reviewContext.current?.generation === generation) {
          setSaveError(message);
          setSaveLabel('尚未保存');
        }
      },
    );
    setAnalysisError(null);
    setExportResult(null);
    setExportElapsed(0);
    setExportError(null);
  };

  const currentDraft: ReviewDraft | null =
    selectedEvent?.match && selectedEvent.sourceKey
      ? {
          sourceKey: selectedEvent.sourceKey,
          videoId: selectedEvent.match.video.id,
          videoStartTime: selectedEvent.match.video.startTime,
          videoDurationSeconds: selectedEvent.match.video.durationSeconds,
          originalPhotoTime: selectedEvent.originalPhotoTime,
          timeOffsetSeconds: selectedEvent.timeOffsetSeconds,
          eventTime: reviewedEventTime,
          fields: caseFields,
          dirty: dirtyFields,
          analysis: desktopLocation && analysis && shownLocation ? { ...analysis, location: shownLocation } : analysis,
          status: reviewStatus,
          evidence: evidenceFrames,
          evidenceOrigin: manualEvidenceSelected ? 'manual' : 'automatic',
          gps: frameGpsBusy ? gpsInput : gpsReview,
          gpsCandidates,
          muteAudio,
          uploadCodec,
          ...(targetPlatformId ? { targetPlatformId } : {}),
          ...(exportRange ? { exportRange } : {}),
        }
      : null;
  const fetchLatestReview = React.useCallback(async (eventId: string) => {
    const response = await fetch(
      `/api/local/reviews/${encodeURIComponent(eventId)}`,
    );
    if (response.status === 404) return null;
    const payload = await response.json();
    if (!response.ok)
      throw new Error(getApiError(payload, '读取最新记录失败。'));
    return payload as ReviewRecord | null;
  }, []);
  React.useEffect(() => {
    if (backgroundJob?.status !== 'complete' || !backgroundJob.exportId) return;
    const job = backgroundJob;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    async function refreshExport() {
      try {
        const record = await fetchLatestReview(job.caseId);
        if (!record || cancelled || reviewContext.current?.generation !== reviewVisit) return;
        setSelectedEvent(event => {
          if (event?.id !== job.caseId) return event;
          if (event.review && event.review.revision > record.revision)
            return {...event, review:{...event.review, exports:record.exports}};
          return {...event, review:record};
        });
        setHistoryRefresh(n => n + 1);
        if (showOnFinish.current !== job.requestId) return;
        showOnFinish.current = null;
        const versionMatches = record.revision === job.revision && saveQueueRef.current?.revision === job.revision &&
          !saveQueueRef.current.isPending && draftRef.current?.status === 'confirmed';
        if (!versionMatches) {
          return;
        }
        setSelectedExportId(job.exportId!);
        setHasCurrentExport(true);
        setWorkspaceTab('export');
        videoRef.current?.pause();
        void window.evidenceDesktop?.notifyExport({success:true,label:job.label || '当前案件'}).catch(()=>{});
      } catch {
        if (!cancelled) retry = setTimeout(refreshExport, 2000);
      }
    }
    void refreshExport();
    return () => {cancelled = true; clearTimeout(retry);};
  }, [backgroundJob, fetchLatestReview, reviewVisit, setWorkspaceTab]);
  const openExportTask = async (job: ReviewExportJob) => {
    const response = await fetch('/api/local/history/' + encodeURIComponent(job.caseId));
    const detail = await response.json() as CaseHistoryDetail;
    if (!response.ok || detail.case.caseId !== job.caseId)
      throw Error(getApiError(detail, '案件材料读取失败'));
    const event = detail.event as ScanEvent | null;
    if (job.exportId && !detail.review?.exports.some(item => item.caseId === job.exportId))
      throw Error('没有找到这个任务生成的材料版本。');
    if (selectedEvent && !(await closeReview())) throw Error('请先保存当前案件，再打开任务材料。');
    if (!job.exportId && event?.match && !detail.offline) {
      setQueueMode('browse');
      historyQueue.current = [];
      setTasksOpen(false);
      openReview(event, 'export');
      return;
    }
    setTasksOpen(false);
    if (mygo && job.exportId && event?.match && !detail.offline) {
      setQueueMode('browse');
      historyQueue.current = [event.id];
      openReview(event, 'export');
      setSelectedExportId(job.exportId);
      return;
    }
    setTaskDetail({detail, exportId:job.exportId});
    setHistoryDetailOpen(true);
    setLibraryMount(n => n + 1);
    setDesktopView('exports');
  };
  const restoreRecovery = async ({
    eventId,
    draft,
    latest,
  }: ReviewRecoveryRestoreInput) => {
    if (saveQueueRef.current?.isPending || saveQueueRef.current?.error)
      throw new Error('请先保存当前案件，再恢复其他草稿。');
    const response = await fetch(
      `/api/local/history/${encodeURIComponent(eventId)}`,
    );
    const detail = (await response.json()) as CaseHistoryDetail;
    if (!response.ok || detail.offline || !detail.event)
      throw new Error('请连接原存储卡后再恢复。恢复草稿仍保留在本机。');
    const event = detail.event as ScanEvent;
    if (
      !event.match ||
      event.sourceKey !== draft.sourceKey ||
      draft.evidence?.some(
        (frame) =>
          (event.relatedVideos ?? [event.match!.video]).find(
            (video) => video.id === frame.videoId,
          )?.fingerprint !== frame.sourceFingerprint,
      )
    )
      throw new Error(
        '素材已变化，不能将旧草稿覆盖到当前素材。恢复草稿仍保留。',
      );
    const saved = await fetch(
      `/api/local/reviews/${encodeURIComponent(eventId)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: latest?.revision ?? 0, draft }),
      },
    );
    const record = await saved.json();
    if (!saved.ok)
      throw new Error(
        getApiError(record, '恢复保存失败，请重新比较最新版本。'),
      );
    setHistoryRefresh((n) => n + 1);
    openReview({ ...event, review: record as ReviewRecord });
  };
  const recovery = useReviewRecovery({
    current:
      selectedEvent && currentDraft
        ? { eventId: selectedEvent.id, draft: currentDraft }
        : null,
    flush: async () => {
      if (staleReview) return false;
      if (draftRef.current) saveQueueRef.current?.enqueue(draftRef.current);
      return saveQueueRef.current ? saveQueueRef.current.flush() : true;
    },
    getSaveError: () => saveQueueRef.current?.error ?? saveError,
    fetchLatest: fetchLatestReview,
    onRestore: restoreRecovery,
  });
  const draftJson = currentDraft ? JSON.stringify(currentDraft) : '';
  React.useLayoutEffect(() => {
    draftRef.current = draftJson
      ? (JSON.parse(draftJson) as ReviewDraft)
      : null;
  }, [draftJson]);
  React.useEffect(() => {
    if (!draftJson || staleReview || switchingRef.current) return;
    const queue = saveQueueRef.current;
    const generation = reviewContext.current?.generation;
    if (!queue) return;
    setSaveLabel('正在保存');
    queue.enqueue(JSON.parse(draftJson) as ReviewDraft);
    void queue.flush().then((ok) => {
      if (
        ok &&
        generation === reviewContext.current?.generation &&
        !queue.isPending
      ) {
        setSaveLabel(`已保存 · 版本 ${queue.revision}`);
        setHistoryRefresh((n) => n + 1);
        setSaveError(null);
      }
    });
  }, [draftJson, staleReview, switchingReview]);

  React.useEffect(() => {
    const warnUnsaved = (event: BeforeUnloadEvent) => {
      if (
        !window.evidenceDesktop &&
        (saveQueueRef.current?.isPending || saveQueueRef.current?.error)
      )
        event.preventDefault();
    };
    window.addEventListener('beforeunload', warnUnsaved);
    return () => window.removeEventListener('beforeunload', warnUnsaved);
  }, []);

  const analyzeSelectedEvent = React.useCallback(
    async (enableAi: boolean, metadataOnly = false, confirmedFrames?: EvidenceSelection[]) => {
      if (!selectedEvent?.match || switchingReview || staleReview) return;
      const context = reviewContext.current;
      if (!context || context.eventId !== selectedEvent.id) return;
      if(metadataOnly){
        contextAbortController.current?.abort();
        const controller=new AbortController();contextAbortController.current=controller;
        setIsReadingContext(true);setContextError(null);
        const current=()=>!controller.signal.aborted && reviewContext.current?.eventId===context.eventId && reviewContext.current?.generation===context.generation;
        try {
          const source=selectedEvent.match.video;
          const reviewedGpsNow = resolveReviewedGps(gpsReview);
          const response=await measuredFetch('/api/local/analyze-event',{method:'POST',headers:{'content-type':'application/json'},signal:controller.signal,
            body:JSON.stringify({photoId:selectedEvent.photo.id,videoId:source.id,eventTime:reviewedEventTimeRef.current,eventOffsetSeconds:selectedEvent.match.eventOffsetSeconds,
              videoDurationSeconds:source.durationSeconds,gps:desktopLocation ? undefined : reviewedGpsNow??undefined,detectWatermarkGps:!reviewedGpsNow,metadataOnly:true,enableAi:false,
              usage:usageIdentity(selectedEvent.id)})},selectedEvent.id,'analysis',{operation:'context'});
          const value:unknown=await response.json().catch(()=>null);
          if(!response.ok||!isRecord(value)||!isRecord(value.eventTime))throw Error(getApiError(value,'地点读取失败。'));
          if(!current())return;
          const next=value as unknown as EventAnalysisResult;
          if (next.detectedGps && !reviewedGpsNow) {
            setGpsReview((prev) =>
              resolveReviewedGps(prev)
                ? prev
                : {
                    latitude: String(next.detectedGps!.latitude),
                    longitude: String(next.detectedGps!.longitude),
                    sourceCoordinateSystem: 'WGS-84',
                    source: 'watermark',
                    confirmed: false,
                  },
            );
          }
          // Desktop addresses come from the review's coordinate-keyed lookup. Context may finish after a frame or coordinate edit.
          setAnalysis(previous=>previous ? {...previous,location:desktopLocation && !next.detectedGps ? previous.location : next.location,direction:next.direction} : next);
          const suggestions = desktopLocation && !next.detectedGps ? { direction: next.direction.value } : {
            province: next.location.province, city: next.location.city, district: next.location.district,
            road: next.location.road, nearbyIntersection: next.location.nearbyIntersection, direction: next.direction.value,
          };
          setCaseFields(previous=>mergeRecognitionSuggestions<keyof CaseFields>(previous,suggestions,dirtyFieldsRef.current,[]) as CaseFields);
        }catch(error){if(current())setContextError(getErrorMessage(error,'地点读取失败。'));}
        finally{if(contextAbortController.current===controller){setIsReadingContext(false);contextAbortController.current=null;}}
        return;
      }
      const frames = confirmedFrames ?? evidenceFrames;
      const issue = selectedAnalysisIssue(frames,relatedVideos,enableAi ? caseFields.plate : undefined,enableAi);
      if(issue){setAnalysisError(issue);return;}
      const timing = evidenceTiming(frames,relatedVideos);
      const source = relatedVideos.find(v=>v.id===timing?.videoId) ?? selectedEvent.match.video;
      const eventTime = timing?.eventTime ?? reviewedEventTimeRef.current;
      {
        manualEvidenceRef.current=true;
        setManualEvidenceSelected(true);
        setEvidenceFrames(frames);
        if(enableAi)setAnalysis(current=>current ? {...current,evidenceKey:evidenceAnalysisKey(frames),confirmedPlate:caseFields.plate,cloudJudgment:undefined,cloudAttempts:undefined} : current);
      }
      const identity:ReviewRequestIdentity={eventId:selectedEvent.id,generation:context.generation,requestId:++analysisRequestSequence.current};
      reviewContext.current=identity;activeAnalysisRequest.current=identity;
      analysisAbortController.current?.abort();
      const controller=new AbortController();analysisAbortController.current=controller;
      setIsAnalyzing(true);setAnalysisActivity({label:'读取三张证据图',startedAt:Date.now()});setAnalysisError(null);
      const isCurrent=()=>isCurrentReviewRequest(identity,reviewContext.current)&&activeAnalysisRequest.current?.requestId===identity.requestId;
      const progressId=crypto.randomUUID();let polling=false;
      const timer=setInterval(async()=>{
        if(polling||!isCurrent()||controller.signal.aborted)return;polling=true;
        try {const response=await fetch(`/api/local/analysis-progress/${progressId}`,{signal:controller.signal});if(response.ok){const value=await response.json() as typeof analysisActivity | null;if(isCurrent()&&value?.label)setAnalysisActivity(value);}}
        catch{/* Main response reports errors. */}finally{polling=false;}
      },1000);
      try {
        const response=await measuredFetch('/api/local/analyze-event',{method:'POST',headers:{'content-type':'application/json'},signal:controller.signal,
          body:JSON.stringify({photoId:selectedEvent.photo.id,videoId:source.id,eventTime,eventOffsetSeconds:timing?.offsetSeconds ?? (Date.parse(eventTime)-Date.parse(source.startTime))/1000,
            videoDurationSeconds:source.durationSeconds,gps:resolveReviewedGps(gpsReview)??undefined,enableAi,targetPlate:caseFields.plate,plateConfirmed:enableAi,
            evidence:frames,progressId,usage:usageIdentity(selectedEvent.id)})},selectedEvent.id,'analysis',{operation:enableAi?'ai':'ocr',round:identity.requestId,...(!enableAi ? {action:'three_frames'} : {})});
        const payload:unknown=await response.json().catch(()=>null);
        if(!response.ok||!isRecord(payload)||!isRecord(payload.eventTime))throw Error(getApiError(payload,'识别失败，请重试。'));
        if(!isCurrent())return;
        const next=payload as unknown as EventAnalysisResult;
        setAnalysis(current=>({...next,regionPlates:current?.regionPlates,location:current?.location??next.location,direction:current?.direction??next.direction}));
        setReviewStatus('unreviewed');
        if(!enableAi && !caseFields.plate){
          const suggested=unambiguousPlateSuggestion(next.plates);
          if(suggested)setCaseFields(current=>({...current,plate:suggested}));
        }
      }catch(failure){if(isCurrent()&&!(failure instanceof DOMException&&failure.name==='AbortError'))setAnalysisError(getErrorMessage(failure,'识别失败，请重试。'));}
      finally{clearInterval(timer);if(isCurrent()){setIsAnalyzing(false);activeAnalysisRequest.current=null;if(analysisAbortController.current===controller)analysisAbortController.current=null;}}
    },
    [selectedEvent,switchingReview,staleReview,evidenceFrames,relatedVideos,caseFields.plate,gpsReview,desktopLocation],
  );

  const locationDetailsRef = React.useRef<HTMLDetailsElement | null>(null);
  const adminDetailsRef = React.useRef<HTMLDetailsElement | null>(null);
  const timeDetailsRef = React.useRef<HTMLDetailsElement | null>(null);
  const autoOpenedContextRef = React.useRef({ eventKey: '', location: false, admin: false, time: false });
  const locationNeedsInput = Boolean(
    selectedEvent &&
    !locationBusy &&
    !isReadingContext &&
    (!caseFields.road.trim() ||
      !caseFields.direction.trim() ||
      !caseFields.province.trim() ||
      !caseFields.city.trim() ||
      !caseFields.district.trim() ||
      (shownLocation?.roadAmbiguous && !dirtyFields.road) ||
      locationQuery === 'null' ||
      readiness.some((issue) => issue.id === 'case-road' || issue.id === 'review-location')),
  );
  const adminAreaNeedsInput = Boolean(
    selectedEvent &&
    !locationBusy &&
    !isReadingContext &&
    (!caseFields.province.trim() || !caseFields.city.trim() || !caseFields.district.trim()),
  );
  const timeNeedsInput = Boolean(
    selectedEvent &&
    (readiness.some((issue) => issue.id === 'reviewed-event-time') ||
      !Number.isFinite(Date.parse(reviewedEventTime))),
  );
  React.useEffect(() => {
    const eventKey = selectedEvent?.id ?? '';
    if (autoOpenedContextRef.current.eventKey !== eventKey) {
      autoOpenedContextRef.current = { eventKey, location: false, admin: false, time: false };
      if (locationDetailsRef.current) locationDetailsRef.current.open = false;
      if (adminDetailsRef.current) adminDetailsRef.current.open = false;
      if (timeDetailsRef.current) timeDetailsRef.current.open = false;
    }
    if (!eventKey) return;
    if (locationNeedsInput && !autoOpenedContextRef.current.location && locationDetailsRef.current) {
      locationDetailsRef.current.open = true;
      autoOpenedContextRef.current.location = true;
    }
    if (adminAreaNeedsInput && !autoOpenedContextRef.current.admin && adminDetailsRef.current) {
      adminDetailsRef.current.open = true;
      autoOpenedContextRef.current.admin = true;
    }
    if (timeNeedsInput && !autoOpenedContextRef.current.time && timeDetailsRef.current) {
      timeDetailsRef.current.open = true;
      autoOpenedContextRef.current.time = true;
    }
  }, [selectedEvent?.id, reviewGroup, locationNeedsInput, adminAreaNeedsInput, timeNeedsInput]);

  React.useEffect(()=>()=>{contextAbortController.current?.abort();},[selectedEvent?.id]);

  React.useEffect(() => {
    if (!selectedEvent?.match || localAnalysisEvent.current === selectedEvent.id) return;
    localAnalysisEvent.current=selectedEvent.id;
    void analyzeSelectedEvent(false,true);
  },[analyzeSelectedEvent,selectedEvent]);

  const setBehavior = (name: string, code: string) => {
    setCaseFields(current => ({...current, violationType:name, violationCode:code}));
    markDirty('violationType', 'violationCode');
  };

  const setCaseField = (field: keyof CaseFields, value: string, candidate = false) => {
    if (field === 'plate') {
      if (!candidate) {
        plateReadController.current?.abort();
        plateTargetRef.current = null;
        setPlateTarget(null);
        setPlateReading(false);
        setPlateReadMessage('');
      }
      if (caseFields.plate !== value) invalidateActiveAnalysis();
      setAnalysis(current=>current ? {...current,confirmedPlate:undefined,cloudJudgment:undefined,cloudAttempts:undefined} : current);
      // An automatic model behavior belongs to the old target. Keep a human description,
      // while clearing automatic behavior/code before any later analysis result arrives.
      setCaseFields((current) => ({
        ...current,
        plate: value,
        ...(dirtyFieldsRef.current.violationType
          ? {}
          : { violationType: '' }),
        ...(dirtyFieldsRef.current.violationCode
          ? {}
          : { violationCode: '' }),
      }));

    } else {
      setCaseFields((current) => ({ ...current, [field]: value }));
    }
    markDirty(field);
    if(candidate && selectedEvent && caseFields[field]!==value)logUsage('field_edit',selectedEvent.id,{field,editMethod:'candidate'});
  };

  React.useEffect(() => () => plateReadController.current?.abort(), [selectedEvent?.id, selectedEvent?.sourceKey]);

  const choosePlateCandidate = async (text: string, candidate: PlateCandidate, explicitRead = false) => {
    if (!explicitRead) {
      setCaseField('plate', text, true);
      if (selectedEvent) logUsage('plate_selected', selectedEvent.id, {feature:'plate',action:'select'});
    }
    const context = reviewContext.current;
    const source = relatedVideos.find(video => video.id === candidate.sourceVideoId && video.fingerprint === candidate.sourceFingerprint);
    if (!selectedEvent?.match || !context || !source || candidate.frameOffsetSeconds === null ||
        candidate.frameOffsetSeconds < 0 || candidate.frameOffsetSeconds >= source.durationSeconds) {
      plateReadController.current?.abort();
      plateTargetRef.current = null;
      setPlateTarget(null);
      setPlateReading(false);
      setPlateReadMessage('');
      return;
    }
    const primaryVideoId = selectedEvent.match.video.id;
    const target = plateTargetRef.current && atPlateTarget(candidate, plateTargetRef.current) ? plateTargetRef.current : candidate;
    const key = plateTargetKey(target);
    plateTargetRef.current = target;
    setPlateTarget(target);
    plateReadController.current?.abort();
    if (plateReads.current.has(key)) {
      setReadTargetKey(key);
      setPlateReading(false);
      setPlateReadMessage('');
      return;
    }
    const conflict = currentPlateCandidates.some(other => atPlateTarget(other, target) && !samePlateText(other.text, text));
    if (features.plate && (plateReader !== true || (!explicitRead && !conflict))) {
      setPlateReading(false);
      setPlateReadMessage(plateReader === false ? '定向补读不可用，可手填或换图。' : '');
      if (plateReader === false) logUsage('plate_read_skipped', context.eventId, {action:'target',reason:'unavailable'});
      return;
    }
    const controller = new AbortController();
    plateReadController.current = controller;
    setPlateReading(true);
    setPlateReadMessage('');
    const current = () => !controller.signal.aborted && reviewContext.current?.eventId === context.eventId &&
      reviewContext.current.generation === context.generation && plateTargetRef.current && plateTargetKey(plateTargetRef.current) === key;
    try {
      const result = await measuredOperation(context.eventId, 'ocr', async () => {
        const response = await fetch('/api/local/plate-region', {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ photoId: selectedEvent.photo.id, videoId: primaryVideoId,
            regionVideoId: source.id, sourceFingerprint: source.fingerprint, offsetSeconds: target.frameOffsetSeconds,
            eventTime: reviewedEventTimeRef.current, box: target.bbox, mode: 'target', usage:usageIdentity(context.eventId) }),
        });
        if (!response.ok) throw new UsageOperationError('定向补读请求失败。', 'request_error');
        const value = await response.json().catch(() => null) as PlateRegionResult | null;
        if (!value || value.videoId !== source.id || value.sourceFingerprint !== source.fingerprint ||
            Math.abs(value.offsetSeconds - target.frameOffsetSeconds!) > .0001 || !Array.isArray(value.candidates) ||
            value.candidates.some(candidate => !atPlateTarget(candidate, target)))
          throw new UsageOperationError('补读未完成，已保留原候选。', 'invalid_result');
        return value;
      }, { step: 'plate', field: 'plate', action:'target' }, value => ({
        failed: !value.auxiliaryAvailable,count:value.candidates.length,
        reason:!value.auxiliaryAvailable?'unavailable':value.candidates.length?undefined:'no_results',
        outcome:value.auxiliaryAvailable&&!value.candidates.length?'skipped':undefined,
      }));
      if (!current()) return;
      setAnalysis(previous => appendRegionCandidates(previous, result, relatedVideos, reviewedEventTimeRef.current));
      if (result.auxiliaryAvailable) {
        plateReads.current.add(key);
        setReadTargetKey(key);
      }
      else if (features.plate) setPlateReader(false);
      setPlateReadMessage(result.auxiliaryAvailable ? result.candidates.length ? '' : '未读到新的完整号码，已保留原候选。' : '局部补读暂不可用，已保留原候选。');
    } catch {
      if (current()) setPlateReadMessage('补读未完成，已保留原候选。');
    } finally {
      if (current()) setPlateReading(false);
    }
  };

  const closeReview = async (keepLocal = false) => {
    if (switchingRef.current || (isExporting && !detachedAllowed)) return false;
    const eventId = selectedEvent?.id;
    if (eventId) featureUsed('navigation','close',eventId);
    switchingRef.current = true;
    setSwitchingReview(true);
    try {
    if (keepLocal) {
      if (!(await recovery.persistCurrent('leave-review'))) {
        if (eventId) featureUsed('navigation','close',eventId,{outcome:'blocked',reason:'not_ready'});
        return false;
      }
    } else if (draftRef.current && !staleReview) {
      saveQueueRef.current?.enqueue(draftRef.current);
      if (saveQueueRef.current && !(await saveQueueRef.current.flush())) {
        if (eventId) featureUsed('navigation','close',eventId,{outcome:'blocked',reason:'not_ready'});
        return false;
      }
    }
    if (selectedEvent && draftRef.current?.status === 'unreviewed') logUsage('review_deferred', selectedEvent.id);
    videoRef.current?.pause();
    invalidateActiveAnalysis();
    invalidateActiveExport();
    reviewGeneration.current += 1;
    reviewContext.current = null;
    localAnalysisEvent.current = null;
    manualEvidenceRef.current = false;
    setManualEvidenceSelected(false);
    saveQueueRef.current = null;
    draftRef.current = null;
    setEvidencePreview(null);
    setSelectedEvent(null);
    setDesktopView('exports');
    setHistoryRefresh((n) => n + 1);
    return true;
    } finally { switchingRef.current = false; setSwitchingReview(false); }
  };

  const advanceReview = async (complete: boolean, goExport = false) => {
    if (switchingRef.current || (isExporting && (complete || !detachedAllowed)) || !selectedEvent) return;
    const feature = complete ? 'review_save' : 'navigation';
    const action = complete ? 'confirm' : 'next';
    featureUsed(feature,action,selectedEvent.id);
    if (complete && (readiness.length || !framesReady || isAnalyzing)) {
      logUsage('feature_interaction',selectedEvent.id,{feature,action,outcome:'blocked',reason:'not_ready',issues:readiness.map(issue=>issue.id)});
      setExportError(
        readiness.length ? '请先补齐待补项。' : '请等待图片和分析加载完成。',
      );
      if (readiness.length) focusIssue(readiness[0].id);
      return;
    }
    switchingRef.current = true;
    setSwitchingReview(true);
    videoRef.current?.pause();
    try {
      const queue = saveQueueRef.current;
      if (!queue || !draftRef.current) throw Error('复核尚未加载。');
      if (!staleReview) {
        if (complete) {
          const draft: ReviewDraft = {
            ...draftRef.current,
            status: 'confirmed',
            evidence: evidenceFrames.map((f) => ({
              ...f,
              manualConfirmed: true,
            })),
            evidenceOrigin: 'manual',
            gps: { ...gpsReview, confirmed: true },
          };
          draftRef.current = draft;
          setEvidenceFrames(draft.evidence!);
          setGpsReview(draft.gps!);
          setManualEvidenceSelected(true);
          manualEvidenceRef.current = true;
          setReviewStatus('confirmed');
        }
        queue.enqueue(draftRef.current);
        if (!(await measuredOperation(selectedEvent.id,'save',()=>queue.flush(),{revision:queue.revision},ok=>({failed:!ok,reason:ok?undefined:'not_ready'})))) {
          featureUsed(feature,action,selectedEvent.id,{outcome:'blocked',reason:'not_ready'});
          return;
        }
      }
      if (complete) {
        logUsage('review_completed', selectedEvent.id,{revision:queue.revision});
        setHistoryRefresh((n) => n + 1);
        setWorkflowMessage('研判已保存，可继续导出或返回案件库。');
        if (goExport) setWorkspaceTab('export');
        else logUsage('review_saved_later', selectedEvent.id, {revision:queue.revision});
        return;
      }
      const next = await measuredNext(selectedEvent);
      if (next) {
        logUsage('review_next', selectedEvent.id);
        logUsage('navigation', selectedEvent.id, {action:'next'});
        if (draftRef.current?.status !== 'confirmed') logUsage('review_deferred', selectedEvent.id, {action:'next'});
        const nextIdx = historyQueue.current.indexOf(next.id) + 1;
        const label = next.review?.draft.fields.plate || formatEventTime(next.eventTime);
        const backgroundNote = postSubmit.phase === 'in_progress' ? ' · 上一案后台提交中' : '';
        openReview(
          next,
          'review',
          usageHandoff(selectedEvent.id),
          `已切至下一案 · ${label}${historyQueue.current.length && nextIdx > 0 ? `（${nextIdx}/${historyQueue.current.length}）` : ''}${backgroundNote}`,
        );
      } else {
        showTransitionNotice('已到达队列末案');
        setWorkflowMessage(
          complete
            ? '已完成研判，没有下一个待审事件。'
            : '没有下一个待审事件。',
        );
      }
    } catch (e) {
      setSaveError(getErrorMessage(e, '保存失败，已留在当前事件。'));
    } finally {
      switchingRef.current = false;
      setSwitchingReview(false);
    }
  };

  const navigationReady = features.navigation
    ? Boolean(currentDraft && selectedEvent && stateOwner === selectedEvent.id)
    : framesReady;
  const latestSubmitJob = selectedEvent
    ? submissions.jobs.findLast(
        (job) =>
          job.caseId === selectedEvent.id &&
          job.action === 'submit',
      )
    : undefined;
  const submissionBlock = mygo && selectedEvent ? caseSubmissionBlock(submissions.jobs, selectedEvent.id) : undefined;
  const caseReceiptUncertain = submissionBlock?.state === 'uncertain';
  const postSubmit = resolvePostSubmitQueue({
    caseId: selectedEvent?.id ?? '',
    exportId: caseReceiptUncertain ? null : selectedExport?.caseId ?? null,
    caseState,
    latestSubmitJob: caseReceiptUncertain ? submissionBlock : latestSubmitJob,
    neighborState: neighbor.state,
    switching: switchingReview,
    navigationReady,
    isExporting,
    detachedAllowed,
    queueMode,
  });
  const seenJobStatesRef = React.useRef<Map<string, string> | null>(null);
  React.useEffect(() => {
    const previous = seenJobStatesRef.current;
    const nextMap = new Map(submissions.jobs.map(job => [job.id, job.state]));
    if (!previous) {
      seenJobStatesRef.current = nextMap;
      return;
    }
    for (const job of submissions.jobs) {
      const prevState = previous.get(job.id);
      if (prevState === job.state) continue;
      if (job.action !== 'submit' || job.caseId === selectedEvent?.id) continue;
      if (prevState && ['queued', 'preparing', 'uploading', 'submitting', 'syncing'].includes(prevState)) {
        const label = job.plate || '上一案';
        if (job.state === 'succeeded') {
          showTransitionNotice(`${label} 已完成后台提交${job.receipt ? ` · 回执 ${job.receipt}` : ''}`);
        } else if (['failed', 'expired', 'uncertain', 'auth_required'].includes(job.state)) {
          showTransitionNotice(`${label} 后台提交需处理：${job.message || '请打开后台作业查看'}`);
        }
      }
    }
    seenJobStatesRef.current = nextMap;
  }, [submissions.jobs, selectedEvent?.id, showTransitionNotice]);
  const exportSelectedCase = async () => {
    if (!selectedEvent?.match || switchingRef.current || isExporting || staleReview) return;
    if (readiness.length) {
      logUsage('export_blocked', selectedEvent.id, {feature:'export',action:'confirm',outcome:'blocked',
        reason:'not_ready',count:readiness.length,issues:readiness.map(issue=>issue.id)});
      setExportError(null);
      focusIssue(readiness[0].id);
      return;
    }
    if (!framesReady || isAnalyzing) {
      featureUsed('export','confirm',selectedEvent.id,{outcome:'blocked',reason:'not_ready'});
      setExportError('请等待证据图片和识别结果加载完成。');
      return;
    }
    const queue = saveQueueRef.current;
    if (!draftRef.current || !queue) return;
    const confirmedDraft: ReviewDraft = {
      ...draftRef.current,
      status: 'confirmed',
      evidence: evidenceFrames.map(frame => ({ ...frame, manualConfirmed: true })),
      evidenceOrigin: 'manual',
      gps: { ...gpsReview, confirmed: true },
    };
    const timing = resolveReviewTiming({
      eventTime: confirmedDraft.eventTime,
      videoStartTime: selectedEvent.match.video.startTime,
      videoDurationSeconds: selectedEvent.match.video.durationSeconds,
    });
    if (!timing.canExport || timing.eventTime === null || timing.eventOffsetSeconds === null) {
      setExportError(timing.status === 'outside-video'
        ? '人工确认的事件时间超出匹配视频范围，请修正时间或重新扫描匹配。'
        : '请填写有效的事件时间后再导出。');
      return;
    }

    const context = reviewContext.current;
    if (!context || context.eventId !== selectedEvent.id) return;
    const identity: ReviewRequestIdentity = {
      eventId: selectedEvent.id,
      generation: context.generation,
      requestId: ++exportRequestSequence.current,
    };
    activeExportRequest.current = identity;
    exportAbortController.current?.abort();
    const controller = new AbortController();
    exportAbortController.current = controller;
    const isCurrent = () => {
      const currentReview = reviewContext.current;
      return (
        currentReview !== null &&
        currentReview.eventId === identity.eventId &&
        currentReview.generation === identity.generation &&
        isCurrentReviewRequest(identity, activeExportRequest.current)
      );
    };

    switchingRef.current = true;
    setSwitchingReview(true);
    setExportStage('准备生成');
    setExportElapsed(0);
    setIsExporting(true);
    setExportError(null);
    setExportResult(null);
    try {
      draftRef.current = confirmedDraft;
      setManualEvidenceSelected(true);
      manualEvidenceRef.current = true;
      setEvidenceFrames(confirmedDraft.evidence!);
      setGpsReview(confirmedDraft.gps!);
      setReviewStatus('confirmed');
      queue.enqueue(confirmedDraft);
      const flushed = await measuredOperation(selectedEvent.id, 'save', () => queue.flush(), {revision:queue.revision}, ok => ({failed:!ok}));
      if (!flushed || !isCurrent()) return;
      logUsage('review_completed',selectedEvent.id,{revision:queue.revision});
      if (features.backgroundExport) {
        const retryOf = backgroundJob && backgroundJob.revision === queue.revision &&
          ['failed','interrupted'].includes(backgroundJob.status) ? backgroundJob.requestId : undefined;
        const job = await measuredWorkflow('export',retryOf?'retry':'confirm',selectedEvent.id,
          ()=>requestBackgroundExport(selectedEvent.id, queue.revision, 'workbench', retryOf),{revision:queue.revision},
          value=>({commandId:value.requestId,taskState:value.status==='complete'?'succeeded':value.status==='running'?'preparing':value.status}));
        if (isCurrent()) {
          showOnFinish.current = job.requestId;
          attachExport(job);
          setHistoryRefresh(n => n + 1);
        }
        return;
      }
      const response = await measuredFetch(
        '/api/local/export-case',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            photoId: selectedEvent.photo.id,
            reviewRevision: queue.revision,
            usage: usageIdentity(selectedEvent.id),
            videoId: selectedEvent.match.video.id,
            eventTime: timing.eventTime,
            eventOffsetSeconds: timing.eventOffsetSeconds,
            videoDurationSeconds: selectedEvent.match.video.durationSeconds,
            gps: selectedEvent.gps,
            gpsSource: selectedEvent.gpsSource,
            recognition: analysis,
            ...caseFields,
          }),
          signal: controller.signal,
        },
        selectedEvent.id,
        'export',
        {revision:queue.revision},
      );
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(getApiError(payload, `生成失败（${response.status}）`));
      if (!isRecord(payload) || typeof payload.casePath !== 'string') {
        throw new Error('本地服务返回了无法识别的案件包结果。');
      }
      if (isCurrent()) {
        setExportResult(payload as CaseExportResult);
        setSelectedExportId(payload.caseId as string);
        setHasCurrentExport(true);
        setExportPreviewFallback({caseId:payload.caseId as string,casePath:payload.casePath as string,revision:saveQueueRef.current?.revision ?? 0,exportedAt:new Date().toISOString()});
        videoRef.current?.pause();
        void window.evidenceDesktop?.notifyExport({success:true,label:caseFields.plate || '当前案件'}).catch(()=>{});
        setWorkspaceTab('export');
        setHistoryRefresh((n) => n + 1);
        const refreshed = (await fetch(
          `/api/local/reviews/${encodeURIComponent(selectedEvent.id)}`,
        )
          .then((response) => response.json())
          .catch(() => null)) as ReviewRecord | null;
        if (refreshed && isCurrent())
          setResult((current) =>
            current
              ? {
                  ...current,
                  events: current.events.map((item) =>
                    item.id === selectedEvent.id
                      ? { ...item, review: refreshed }
                      : item,
                  ),
                }
              : current,
          );
        if (refreshed && isCurrent())
          setSelectedEvent((current) =>
            current?.id === selectedEvent.id
              ? { ...current, review: refreshed }
              : current,
          );
      }
    } catch (exportFailure) {
      if (
        isCurrent() &&
        !(
          exportFailure instanceof DOMException &&
          exportFailure.name === 'AbortError'
        )
      ) {
        setExportError(getErrorMessage(exportFailure, '生成案件包失败。'));
        void window.evidenceDesktop?.notifyExport({success:false,label:caseFields.plate || '当前案件'}).catch(()=>{});
      }
    } finally {
      if (isCurrent()) {
        switchingRef.current = false;
        setSwitchingReview(false);
        setIsExporting(false);
        activeExportRequest.current = null;
        if (exportAbortController.current === controller) {
          exportAbortController.current = null;
        }
      }
    }
  };

  const referenceInput = (
    <label htmlFor="case-nearbyIntersection" className="grid gap-1 text-xs">路段 / 附近参照
                          <Input id="case-nearbyIntersection" maxLength={200} value={caseFields.nearbyIntersection} onChange={e => setCaseField('nearbyIntersection', e.target.value)} placeholder="近某路口 / 距某地约200米 / K16+800" title="保留一个路口或地标；高速无公里桩时自动补充附近参照。" />
                        </label>
  );
  const aiAction = (
    <Button variant="outline" className="w-full" title="主动使用时发送当前三图与车牌" disabled={!evidenceConfirmed || !caseFields.plate.trim() || isAnalyzing || switchingReview || staleReview}
                      onClick={()=>{
                        if (selectedEvent) featureUsed('ai','start',selectedEvent.id);
                        void analyzeSelectedEvent(true);
                      }}><ScanLine />{plateConfirmed ? '重新获取 AI 建议' : 'AI 辅助判断（可选）'}</Button>
  );

  const seekReviewSource = React.useCallback(
    (id: string, seconds: number, play = false) => {
      const target = {videoId: id, offset: seconds, play};
      const video = videoRef.current;
      if (playerVideo?.id !== id || !video) {
        manualSeekRef.current = target;
        setPlayerVideoId(id);
        return;
      }
      // A quick drag back to the mounted clip can supersede a queued source switch.
      if (manualSeekRef.current && manualSeekRef.current.videoId !== id) {
        setPlayerVideoId(id);
      }
      if (video instanceof HTMLVideoElement && video.readyState < 1) {
        manualSeekRef.current = target;
        return;
      }
      manualSeekRef.current = null;
      if (!play && reviewContext.current) {
        playbackIntentRef.current = markUserPaused(
          playbackIntentRef.current,
          reviewContext.current.generation,
        );
      }
      video.pause();
      video.currentTime = seconds;
      if (play) void video.play().catch(() => {});
    },
    [playerVideo?.id],
  );
  const seekExportPreview = React.useCallback(
    (id: string, seconds: number, play = false) => {
      if (reviewContext.current && !play) {
        playbackIntentRef.current = markUserPaused(
          playbackIntentRef.current,
          reviewContext.current.generation,
        );
      }
      setEvidencePreview(null);
      seekReviewSource(id, seconds, play);
    },
    [seekReviewSource, setEvidencePreview],
  );

  const reviewPlayerEventSeconds = playerVideo && reviewTiming?.eventTime
    ? videoOffsetAt(playerVideo, playerVideo.durationSeconds, reviewTiming.eventTime) ??
      (Date.parse(reviewTiming.eventTime) - Date.parse(playerVideo.startTime)) / 1000
    : 0;
  const reviewStartSeconds = playerVideo && Number.isFinite(reviewPlayerEventSeconds)
    ? Math.max(0, Math.min(playerVideo.durationSeconds - 0.05, reviewPlayerEventSeconds) - 10)
    : 0;
  const hasPendingSourceSeek = React.useCallback(
    () => manualSeekRef.current?.videoId === playerVideo?.id,
    [playerVideo?.id],
  );
  const mygoPlayback = typeof window !== 'undefined' && window.evidenceDesktop?.shell === 'mygo';
  const evidenceCaseId = selectedEvent?.id ?? '';
  const evidenceImagesAllowed = !mygoPlayback || !evidenceCaseId || evidenceImagesFor === evidenceCaseId;
  const allowEvidenceImages = React.useCallback(() => {
    if (evidenceCaseId) setEvidenceImagesFor(evidenceCaseId);
  }, [evidenceCaseId]);
  React.useEffect(() => {
    if (!mygoPlayback || !evidenceCaseId || evidenceImagesFor === evidenceCaseId) return;
    const timer = window.setTimeout(allowEvidenceImages, 250);
    return () => window.clearTimeout(timer);
  }, [mygoPlayback, evidenceCaseId, evidenceImagesFor, allowEvidenceImages]);
  const playbackPreview = mygoPlayback && playerVideo?.fingerprint
    ? {
        seconds: reviewStartSeconds,
        hasPendingSourceSeek,
        src: `/api/local/frame/${encodeURIComponent(playerVideo.id)}?offset=${reviewStartSeconds}&source=${encodeURIComponent(playerVideo.fingerprint)}&preview=playback`,
      }
    : undefined;
  const seekPlayer = React.useCallback(
    (video: ReviewPlayer) => {
      const activeVisit = reviewContext.current?.generation ?? reviewVisit;
      const videoId = playerVideo?.id ?? '';
      const fingerprint = playerVideo?.fingerprint ?? '';
      if (
        manualSeekRef.current &&
        manualSeekRef.current.videoId === videoId
      ) {
        const target = manualSeekRef.current;
        manualSeekRef.current = null;
        autoPlayVisitRef.current = reviewVisit;
        const seekIntent = createPlaybackIntent(activeVisit, videoId, fingerprint, Boolean(target.play));
        seekIntent.initialSeekDone = true;
        playbackIntentRef.current = target.play ? seekIntent : markUserPaused(seekIntent, activeVisit);
        video.currentTime = target.offset;
        if (target.play && workspaceTabRef.current === 'review' && !evidencePreviewRef.current) {
          if (playbackIntentRef.current) playbackIntentRef.current.mode = 'autoplayed';
          void video.play().then(() => {
            if (
              reviewContext.current?.generation !== activeVisit ||
              playbackIntentRef.current?.mode !== 'autoplayed' ||
              evidencePreviewRef.current ||
              workspaceTabRef.current !== 'review'
            ) {
              video.pause();
            }
          }).catch(() => {});
        } else {
          video.pause();
        }
        return;
      }

      let intent = playbackIntentRef.current;
      if (!intent || intent.visit !== activeVisit) {
        intent = createPlaybackIntent(
          activeVisit,
          videoId,
          fingerprint,
          workspaceTabRef.current === 'review' && !evidencePreviewRef.current,
        );
        playbackIntentRef.current = intent;
      } else if (intent.videoId !== videoId || intent.fingerprint !== fingerprint) {
        intent = { ...intent, videoId, fingerprint, initialSeekDone: false };
        playbackIntentRef.current = intent;
      }

      if (shouldApplyInitialSeek(intent, activeVisit, videoId, fingerprint, false)) {
        const poseKey = `${reviewVisit}:${videoId}:${fingerprint}`;
        if (initialVideoPoseRef.current !== poseKey) {
          initialVideoPoseRef.current = poseKey;
          seekReviewVideo(video, reviewStartSeconds);
        }
        intent = { ...intent, initialSeekDone: true };
        playbackIntentRef.current = intent;
      }

      if (workspaceTabRef.current === 'export' || evidencePreviewRef.current) {
        video.pause();
        return;
      }

      if (
        shouldTriggerAutoPlay(
          intent,
          activeVisit,
          videoId,
          fingerprint,
          workspaceTabRef.current,
          Boolean(evidencePreviewRef.current),
        ) &&
        autoPlayVisitRef.current !== reviewVisit
      ) {
        autoPlayVisitRef.current = reviewVisit;
        playbackIntentRef.current = { ...intent, mode: 'autoplayed' };
        void video.play().then(() => {
          const latest = playbackIntentRef.current;
          if (
            reviewContext.current?.generation !== activeVisit ||
            latest?.visit !== activeVisit ||
            latest?.mode !== 'autoplayed' ||
            evidencePreviewRef.current ||
            workspaceTabRef.current !== 'review'
          ) {
            video.pause();
          }
        }).catch(() => {
          const latest = playbackIntentRef.current;
          if (
            latest &&
            latest.visit === activeVisit &&
            latest.mode === 'autoplayed' &&
            !evidencePreviewRef.current &&
            workspaceTabRef.current === 'review'
          ) {
            autoPlayVisitRef.current = null;
            playbackIntentRef.current = { ...latest, mode: 'autoplay' };
          }
        });
      }
    },
    [playerVideo?.id, playerVideo?.fingerprint, reviewStartSeconds, reviewVisit],
  );

  React.useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video || !playerVideo?.streamUrl) return;

    const handleUserPause = () => {
      autoPlayVisitRef.current = reviewVisit;
      playbackIntentRef.current = markUserPaused(playbackIntentRef.current, reviewVisit);
    };
    const seek = () => seekPlayer(video);
    const retryAutoplayIfPending = () => {
      const intent = playbackIntentRef.current;
      if (
        shouldTriggerAutoPlay(
          intent,
          reviewVisit,
          playerVideo.id,
          playerVideo.fingerprint ?? '',
          workspaceTabRef.current,
          Boolean(evidencePreviewRef.current),
        )
      ) {
        seekPlayer(video);
      }
    };
    video.addEventListener('review-user-pause', handleUserPause);
    video.addEventListener('review-step-frame', handleUserPause);
    video.addEventListener('review-browse-source', handleUserPause);
    video.addEventListener('canplay', retryAutoplayIfPending);
    if (video.readyState >= 1 || video.canSeekBeforeMetadata) {
      seek();
    } else {
      video.addEventListener('loadedmetadata', seek, { once: true });
    }
    return () => {
      video.removeEventListener('review-user-pause', handleUserPause);
      video.removeEventListener('review-step-frame', handleUserPause);
      video.removeEventListener('review-browse-source', handleUserPause);
      video.removeEventListener('canplay', retryAutoplayIfPending);
      video.removeEventListener('loadedmetadata', seek);
    };
  }, [selectedEvent?.id, playerVideo?.id, playerVideo?.streamUrl, playerVideo?.fingerprint, reviewVisit, seekPlayer]);

  const showTasks = (plate = '') => {
    if (!mygo) {
      setDesktopView('submissions');
      return;
    }
    videoRef.current?.pause();
    featureUsed('tasks', 'view', 'desktop', { source: 'tasks' });
    setTasksCaseQuery(plate);
    setTasksOpen(true);
  };
  const goToMyGoView = async (view: 'exports' | 'chain' | 'plugins' | 'settings' | 'statistics') => {
    if (selectedMatch && !(await closeReview())) return;
    if (view === 'exports' && historyDetailOpen) {
      setTaskDetail(null);
      setHistoryDetailOpen(false);
      setLibraryMount(value => value + 1);
    }
    setDesktopView(view);
  };
  const openPluginSettingsRef = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    openPluginSettingsRef.current = () => {
      if (!mygo) {
        setDesktopView('settings');
        return;
      }
      setPluginMarketSeed((prev) => ({ key: prev.key + 1, category: '平台', source: 'all' }));
      void goToMyGoView('plugins');
    };
  });
  const { registerPluginSettingsOpener } = submissions;
  React.useEffect(
    () => registerPluginSettingsOpener(() => openPluginSettingsRef.current()),
    [registerPluginSettingsOpener],
  );
  const exportStageText = detachedAllowed ? backgroundJob.stage : exportStage;
  const currentExportError = exportError ?? (!isExporting && backgroundJob &&
    ['failed', 'interrupted'].includes(backgroundJob.status) && backgroundJob.revision === selectedEvent?.review?.revision
    ? backgroundJob.stage : null);
  const latestExport = reviewExports.at(-1);
  const isHistoricalExport = Boolean(selectedExport && selectedExport.caseId !== latestExport?.caseId);
  const caseNavigationDisabled = switchingReview || (isExporting && !detachedAllowed);

  return (
    <ShortcutPreferencesProvider value={shortcutPreferencesContextValue}>
    <div className={`desk-app h-dvh overflow-hidden bg-background text-foreground ${mygo ? 'mygo-workspace' : ''}`}>
      {mygo ? <header className="mygo-titlebar">
        <div className="mygo-brand"><Image src="/app-icon.png" width={19} height={19} alt="" unoptimized /> {brandName}</div>
        <nav aria-label="主导航" className="mygo-primary-nav">
          <Button variant="ghost" size="sm" aria-current={!selectedMatch && desktopView === 'exports' ? 'page' : undefined}
            disabled={caseNavigationDisabled} onClick={() => void goToMyGoView('exports')}><FolderKanban /><span>案件库</span></Button>
          <Button variant="ghost" size="sm" aria-current={!selectedMatch && (desktopView === 'chain' || desktopView === 'plugins') ? 'page' : undefined}
            disabled={caseNavigationDisabled} onClick={() => void goToMyGoView('chain')}><Cable /><span>插件链路</span></Button>
          <Button variant="ghost" size="sm" aria-current={!selectedMatch && desktopView === 'statistics' ? 'page' : undefined}
            disabled={caseNavigationDisabled} onClick={() => void goToMyGoView('statistics')}><ChartNoAxesColumn /><span>举报统计</span></Button>
          <Button variant="ghost" size="sm"
            title={appUpdateState?.status === 'ready'
              ? (resolvedLocale === 'en' ? 'Settings · Restart to Update' : '设置 · 新版本已就绪，点击查看')
              : appUpdateState?.status === 'available'
                ? `设置 · 发现新版本 v${appUpdateState.availableVersion}`
                : '设置'}
            aria-current={!selectedMatch && desktopView === 'settings' ? 'page' : undefined}
            disabled={caseNavigationDisabled} onClick={() => void goToMyGoView('settings')}>
            <SlidersHorizontal />
            <span>设置</span>
            {appUpdateState?.status === 'available' || appUpdateState?.status === 'ready'
              ? <i className="mygo-status-dot" data-tone="attention" aria-hidden="true" />
              : null}
          </Button>
        </nav>
        <div className="mygo-title-actions">
          {appUpdateState?.status === 'ready' ? (
            <Button
              size="sm"
              variant="outline"
              disabled={relaunchingUpdate}
              title={appUpdateState.availableVersion ? `重启并更新到 v${appUpdateState.availableVersion}` : '重启并更新'}
              onClick={() => void relaunchForUpdate()}
            >
              <i className="mygo-status-dot" data-tone="attention" aria-hidden="true" />
              <span>
                {relaunchingUpdate
                  ? '正在重启…'
                  : appUpdateState.availableVersion
                    ? `重启更新 v${appUpdateState.availableVersion}`
                    : '重启并更新'}
              </span>
            </Button>
          ) : null}
          <Button ref={tasksTriggerRef} size={attentionCount > 0 ? 'sm' : 'icon-sm'} variant="ghost"
            className="mygo-tasks-icon-btn"
            title={attentionCount > 0 ? `后台任务（${attentionCount} 项待处理）` : '后台任务'}
            aria-label={attentionCount > 0 ? `后台任务（${attentionCount} 项待处理）` : '后台任务'}
            aria-haspopup="dialog" aria-expanded={tasksOpen} onClick={() => showTasks()}>
            <ListTodo />
            {attentionCount > 0 && <span className="mygo-task-count">{attentionCount}</span>}
          </Button>
        </div>
      </header> : null}
      {plateRegion && plateRegion.caseId === selectedEvent?.id && (
        <PlateRegionDialog key={`${plateRegion.caseId}:${plateRegion.generation}:${plateRegion.regionVideoId}:${plateRegion.offsetSeconds}`}
          source={plateRegion}
          currentPlate={caseFields.plate}
          onClose={() => setPlateRegion(null)}
          onResult={result => {
            if (reviewContext.current?.eventId !== plateRegion.caseId || reviewContext.current.generation !== plateRegion.generation) return;
            setAnalysis(current => appendRegionCandidates(current, result, relatedVideos, reviewedEventTimeRef.current));
            // A broad manual rectangle can contain several cars. Only focus a single
            // localized plate; otherwise keep each position available for the user.
            const first = result.candidates[0];
            const target = first && result.candidates.every(candidate => atPlateTarget(candidate, first)) ? first : null;
            plateTargetRef.current = target;
            setPlateTarget(target);
          }}
          onApplyPlate={(plateText, candidate) => {
            if (reviewContext.current?.eventId !== plateRegion.caseId || reviewContext.current.generation !== plateRegion.generation) return;
            setCaseField('plate', plateText, true);
            if (candidate) {
              plateTargetRef.current = candidate;
              setPlateTarget(candidate);
            }
            setPlateRegion(null);
          }} />
      )}
      <div hidden={Boolean(selectedMatch)} className={mygo ? "mygo-desktop-body" : "h-full"}>
        {!mygo ? <header className="desk-toolbar border-b border-border">
          <div className="mx-auto flex h-[52px] max-w-[1920px] items-center justify-between gap-4 px-4">
            <div className="flex min-w-0 items-center gap-3">
              <Image
                src="/app-icon.png"
                alt=""
                width={36}
                height={36}
                unoptimized
                className="size-7 shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold tracking-tight text-foreground">
                  {brandName}
                </p>
              </div>
            </div>
          </div>
        </header> : null}

        <div className={mygo ? "mygo-desktop-grid" : "mx-auto grid h-[calc(100dvh-52px)] min-h-0 max-w-[1920px] lg:grid-cols-[184px_minmax(0,1fr)]"}>
          {!mygo ? <aside className="desk-sidebar hidden min-h-0 flex-col border-r border-border bg-sidebar p-3 lg:flex">
            <nav ref={navContainerRef} aria-label="主导航" className="flex min-h-0 flex-1 flex-col gap-1">
              <span
                ref={navIndicatorRef}
                aria-hidden="true"
                hidden
                className="nav-sliding-indicator"
              />
              {TOP_LEVEL_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = item.isActive(desktopView);
                return (
                  <Button
                    key={item.id}
                    variant="ghost"
                    aria-current={active ? 'page' : undefined}
                    className={`nav-item ${item.sidebarClassName ? `${item.sidebarClassName} ` : ''}w-full justify-start ${active ? `nav-item-active${item.activeClassName ? ` ${item.activeClassName}` : ''}` : ''}`}
                    onClick={() => setDesktopView(item.id)}
                  >
                    <Icon />
                    {item.label}
                  </Button>
                );
              })}
            </nav>
          </aside> : null}

          <main
            id={selectedMatch ? undefined : 'main-content'}
            tabIndex={selectedMatch ? undefined : -1}
            className={`desk-content min-h-0 min-w-0 p-4 focus:outline-none lg:p-5 ${desktopView === 'exports' ? 'flex flex-col overflow-hidden [&>div]:shrink-0' : desktopView==='submissions' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'}`}
          >
            <div
              className={`${(desktopView === 'exports' && (historyDetailOpen || mygo)) || desktopView === 'statistics' || desktopView === 'plugins' || desktopView === 'chain' ? 'hidden' : 'flex'} mb-4 items-center justify-between gap-4`}
            >
              <div>
                <h1 className="text-xl font-semibold tracking-tight">
                  {desktopView === 'materials'
                    ? '导入素材'
                    : desktopView === 'exports'
                      ? '案件库'
                      : desktopView==='submissions'?'任务中心':desktopView==='statistics'?'举报统计':'设置'}
                </h1>
                {desktopView === 'materials' && result ? <p className="mt-1 text-xs text-muted-foreground">{result.stats.photos} 张照片 · {result.stats.videos} 段视频</p> : null}
              </div>
              <Button
                hidden={desktopView !== 'exports'}
                onClick={() => {
                  setZeroPhotoPrompt(null);
                  setImportOpen(true);
                  setError(null);
                }}
              >
                <FolderOpen />
                导入素材
              </Button>
            </div>
            {!mygo ? (
              <nav aria-label="主导航" className="mb-4 flex shrink-0 flex-wrap gap-2 lg:hidden">
                {TOP_LEVEL_NAV_ITEMS.map((item) => {
                  const active = item.isActive(desktopView);
                  return (
                    <Button
                      key={item.id}
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setDesktopView(item.id)}
                    >
                      {item.label}
                    </Button>
                  );
                })}
              </nav>
            ) : null}
            <Dialog
              open={importOpen}
              onOpenChange={(open) => {
                if (!isScanning) {
                  setImportOpen(open);
                  if (!open) setZeroPhotoPrompt(null);
                }
              }}
            >
              <DialogContent className={requiresVideoPickPreview ? 'sm:max-w-2xl' : undefined}>
                <DialogTitle>导入素材</DialogTitle>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={importMode === 'directory' ? 'default' : 'outline'}
                    disabled={isScanning}
                    onClick={() => { setImportMode('directory'); setError(null); }}
                  >
                    导入文件夹
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={importMode === 'files' ? 'default' : 'outline'}
                    disabled={isScanning || !window.evidenceDesktop?.chooseMediaFiles}
                    onClick={() => { setImportMode('files'); setError(null); setZeroPhotoPrompt(null); }}
                  >
                    选择视频文件
                  </Button>
                </div>
                <form onSubmit={submitScan} className="space-y-4">
                  {importMode === 'directory' ? (
                    <>
                      <div className="flex gap-2">
                        <Input
                          aria-label="素材目录"
                          value={directory}
                          disabled={isScanning}
                          onChange={(e) => {setDirectory(e.target.value); setSourceChoice(''); setZeroPhotoPrompt(null);}}
                          placeholder="选择存储卡或素材文件夹"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          disabled={isScanning || isPicking}
                          onClick={() => void pickDirectory()}
                        >
                          选择目录
                        </Button>
                      </div>
                      {activeSourceProbe && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-3 text-sm">
                            <label className="flex items-center gap-2">
                              素材来源
                              <select className="h-8 min-w-0 rounded-md border bg-background px-2" disabled={isScanning}
                                value={activeSourceProbe.choices.some(plugin => plugin.id === sourceChoice) ? sourceChoice : activeSourceProbe.source.id}
                                onChange={event => setSourceChoice(event.target.value)}>
                                {activeSourceProbe.choices.map(plugin => <option key={plugin.id} value={plugin.id}>{plugin.name}</option>)}
                              </select>
                            </label>
                            {activeSourceProbe.anchorChoices?.length ? (
                              <label className="flex items-center gap-2">
                                锚点方式
                                <select className="h-8 min-w-0 rounded-md border bg-background px-2" disabled={isScanning}
                                  value={activeAnchorId}
                                  onChange={event => {
                                    setAnchorChoice(event.target.value);
                                    setZeroPhotoPrompt(null);
                                  }}>
                                  {activeSourceProbe.anchorChoices.map(plugin => (
                                    <option key={plugin.id} value={plugin.id}>{plugin.name}</option>
                                  ))}
                                </select>
                              </label>
                            ) : null}
                          </div>
                          {activeSourceProbe.stats ? (
                            <p className="text-xs text-muted-foreground">
                              {activeSourceProbe.stats.photos} 张照片 · {activeSourceProbe.stats.lockedVideos} 段锁定 · {activeSourceProbe.stats.totalVideos} 段视频
                            </p>
                          ) : null}
                        </div>
                      )}
                      {requiresVideoPickPreview && activeSourceProbe?.videos ? (
                        <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              aria-label="筛选视频文件名"
                              value={videoFilterQuery}
                              onChange={e => setVideoFilterQuery(e.target.value)}
                              placeholder="筛选文件名…"
                              className="h-8 min-w-32 flex-1"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant={onlyLockedVideos ? 'default' : 'outline'}
                              onClick={() => setOnlyLockedVideos(prev => !prev)}
                            >
                              仅看锁定
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setCheckedVideoPaths(activeSourceProbe.videos!.map(item => item.path))}
                            >
                              全选
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setCheckedVideoPaths([])}
                            >
                              清空
                            </Button>
                          </div>
                          <div className="max-h-52 space-y-1 overflow-y-auto pr-1 text-xs">
                            {activeSourceProbe.videos
                              .filter(item => (!onlyLockedVideos || item.locked) && (!videoFilterQuery.trim() || item.relativePath.toLowerCase().includes(videoFilterQuery.trim().toLowerCase())))
                              .map(item => {
                                const checked = checkedVideoPaths.includes(item.path);
                                return (
                                  <label key={item.path} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-muted">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={event => {
                                        const isChecked = event.target.checked;
                                        setCheckedVideoPaths(prev =>
                                          isChecked ? [...new Set([...prev, item.path])] : prev.filter(p => p !== item.path),
                                        );
                                      }}
                                    />
                                    <span className="truncate font-mono">{item.relativePath}</span>
                                    {item.locked ? <span className="ml-auto shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">锁定</span> : null}
                                  </label>
                                );
                              })}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            已选 {checkedVideoPaths.length} / {activeSourceProbe.videos.length} 段
                          </p>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <div className="space-y-3">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isScanning || isPicking}
                        onClick={() => void pickMediaFiles()}
                        className="w-full"
                      >
                        {selectedMediaFiles.length ? `重新选择文件（已选 ${selectedMediaFiles.length} 个）` : '选择视频文件…'}
                      </Button>
                      {selectedMediaFiles.length ? (
                        <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border bg-muted/20 p-2 text-xs">
                          {selectedMediaFiles.map(filePath => (
                            <li key={filePath} className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono">{filePath.split(/[\\/]/u).at(-1)}</span>
                              <button
                                type="button"
                                className="shrink-0 text-muted-foreground hover:text-foreground"
                                onClick={() => setSelectedMediaFiles(prev => prev.filter(p => p !== filePath))}
                              >
                                移除
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  )}
                  <details>
                    <summary className="text-xs text-muted-foreground">
                      时间校准
                    </summary>
                    <Input
                      aria-label="照片时间校准秒数"
                      type="number"
                      value={timeOffsetInput}
                      disabled={isScanning}
                      onChange={(e) => setTimeOffsetInput(e.target.value)}
                    />
                  </details>
                  {isScanning ? (
                    <TaskFeedback label={cancellingImport?'正在停止导入':'正在导入素材'} detail={importProgress
                      ? `已发现 ${importProgress.discovered} 个文件 · ${importProgress.photos} 张照片 · 新增 ${importProgress.inserted} 张`
                      : '读取素材目录'} />
                  ) : null}
                  {isScanning ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={cancellingImport}
                      onClick={async () => {
                        const batch = activeImportBatch.current;
                        if (!batch) return;
                        featureUsed('import','cancel',batch,{source:'library'});
                        setCancellingImport(true);
                        try {
                          const response = await fetch(
                            `/api/local/imports/${batch}`,
                            { method: 'DELETE' },
                          );
                          if (!response.ok) throw Error('停止导入失败');
                        } catch (error) {
                          setError(getErrorMessage(error, '停止导入失败'));
                          setCancellingImport(false);
                        }
                      }}
                    >
                      {cancellingImport ? '正在停止…' : '停止导入'}
                    </Button>
                  ) : null}
                  {zeroPhotoPrompt ? (
                    <div className="space-y-2.5 rounded-lg border bg-muted/30 p-3 text-sm">
                      <p>未发现抓拍照片，检测到 {zeroPhotoPrompt.lockedVideos} 段锁定视频 · {zeroPhotoPrompt.totalVideos} 段视频</p>
                      <div className="flex flex-wrap gap-2">
                        {zeroPhotoPrompt.lockedVideos > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isScanning}
                            onClick={() => {
                              setAnchorChoice('builtin.anchor.locked-video');
                              void performScan({
                                directory: zeroPhotoPrompt.directory,
                                timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
                                sourcePluginId: activeSourceProbe?.choices.some(plugin => plugin.id === sourceChoice) ? sourceChoice : undefined,
                                anchorPluginId: 'builtin.anchor.locked-video',
                              }).catch(() => undefined);
                            }}
                          >
                            按锁定视频导入（{zeroPhotoPrompt.lockedVideos} 段）
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant={zeroPhotoPrompt.lockedVideos > 0 ? 'outline' : 'default'}
                          disabled={isScanning}
                          onClick={() => {
                            setAnchorChoice('builtin.anchor.all-videos');
                            setZeroPhotoPrompt(null);
                            if (zeroPhotoPrompt.totalVideos <= 30) {
                              void performScan({
                                directory: zeroPhotoPrompt.directory,
                                timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
                                sourcePluginId: activeSourceProbe?.choices.some(plugin => plugin.id === sourceChoice) ? sourceChoice : undefined,
                                anchorPluginId: 'builtin.anchor.all-videos',
                              }).catch(() => undefined);
                            }
                          }}
                        >
                          {zeroPhotoPrompt.totalVideos > 30
                            ? `勾选要导入的视频（共 ${zeroPhotoPrompt.totalVideos} 段）`
                            : `导入全部视频（${zeroPhotoPrompt.totalVideos} 段）`}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {error ? (
                    <p role="alert" className="text-sm text-destructive">
                      {error}
                    </p>
                  ) : null}
                  <Button
                    type="submit"
                    disabled={
                      isScanning ||
                      isPicking ||
                      (importMode === 'directory'
                        ? !directory.trim() || (requiresVideoPickPreview && checkedVideoPaths.length === 0)
                        : selectedMediaFiles.length === 0)
                    }
                    className="w-full"
                  >
                    {isScanning ? '正在导入…' : importMode === 'files' && selectedMediaFiles.length ? `确认导入（${selectedMediaFiles.length} 个文件）` : '确认导入'}
                  </Button>
                </form>
                {result?.clockVideos?.length ? (
                  <VideoClockEditor
                    key={`dialog:${result.root}`}
                    videos={result.clockVideos}
                    unmatchedCount={result.stats.unmatched}
                    disabled={isScanning}
                    className="mt-3 mb-0"
                    onSaved={() => performScan({
                      directory: result.root,
                      timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
                    })}
                  />
                ) : null}
              </DialogContent>
            </Dialog>
            {desktopView==='submissions' ? <><BackgroundExportTasks className="mb-4" onOpen={openExportTask}/><SubmissionTasks/></> : null}
            {desktopView === 'chain' ? (
              <PluginPedalboardPage
                initialState={marketState}
                onChange={setMarketState}
                onOpenMarket={(options) => {
                  setPluginMarketSeed((prev) => ({
                    key: prev.key + 1,
                    category: options?.category ?? '全部',
                    source: options?.source ?? 'all',
                  }));
                  setDesktopView('plugins');
                }}
              />
            ) : null}
            {desktopView === 'plugins' ? (
              <PluginMarket
                key={pluginMarketSeed.key}
                initialCategory={pluginMarketSeed.category}
                initialSource={pluginMarketSeed.source}
                onChange={setMarketState}
                onOpenPedalboard={() => setDesktopView('chain')}
              />
            ) : null}
            {desktopView === 'statistics' ? <React.Suspense fallback={<output className="text-sm text-muted-foreground">载入统计…</output>}><StatisticsPage animateTabs={mygo} selection={statisticsSelection} onSelectionChange={setStatisticsSelection} onFilter={filter => { featureUsed('statistics','drill_down','desktop',{source:'statistics'}); setStatisticsFilter(filter); setLibraryMount(n => n + 1); setDesktopView('exports'); }} /></React.Suspense> : null}
            <section hidden={desktopView !== 'settings'} className="mx-auto w-full max-w-5xl py-2">
              <div className="grid items-start gap-6 lg:grid-cols-2">
                <div className="space-y-6">
                  <section className="space-y-4 rounded-lg border border-border bg-card p-4">
                    <div className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">导出材料</h2><Button variant="ghost" size="sm" disabled={settingsBusy} onClick={() => openMigrationDialog('export',outputDirectoryDraft)}>迁移已有材料</Button></div>
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2">
                        <Input aria-label="导出位置" value={outputDirectoryDraft} onChange={event=>setOutputDirectoryDraft(event.target.value)} className="min-w-48 flex-1" />
                        <Button variant="outline" disabled={settingsBusy} onClick={()=>void chooseOutputDirectory()}>选择位置</Button>
                      </div>
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-muted-foreground">保存期限</span>
                          <select aria-label="导出材料保存期限" className="h-9 rounded-md border border-input bg-background px-3 text-sm" value={retentionDays?'custom':'forever'} onChange={event=>setRetentionDays(event.target.value==='forever'?'':'30')}>
                            <option value="forever">永久</option><option value="custom">自定义</option>
                          </select>
                          {retentionDays?<><Input aria-label="导出保存天数" type="number" min="1" max="36500" value={retentionDays} onChange={event=>setRetentionDays(event.target.value||'0')} className="w-24"/><span className="text-sm">天</span></>:null}
                          <Button className="ml-auto" size="sm" disabled={settingsBusy} onClick={()=>void saveOutputDirectory(outputDirectoryDraft)}>保存</Button>
                        </div>
                      </div>
                    </div>
                  </section>
                  <section className="space-y-4 rounded-lg border border-border bg-card p-4">
                    <div className="flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">归档材料</h2><Button variant="ghost" size="sm" disabled={settingsBusy} onClick={()=>openMigrationDialog('archive',archiveDirectoryDraft)}>迁移已有材料</Button></div>
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2">
                        <Input aria-label="归档位置" value={archiveDirectoryDraft} onChange={event=>setArchiveDirectoryDraft(event.target.value)} className="min-w-48 flex-1" />
                        <Button variant="outline" disabled={settingsBusy} onClick={()=>void chooseArchiveDirectory()}>选择位置</Button>
                      </div>
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-muted-foreground">保存期限</span>
                          <select aria-label="归档材料保存期限" className="h-9 rounded-md border border-input bg-background px-3 text-sm" value={archiveRetentionDays?'custom':'forever'} onChange={event=>setArchiveRetentionDays(event.target.value==='forever'?'':'30')}>
                            <option value="forever">永久</option><option value="custom">自定义</option>
                          </select>
                          {archiveRetentionDays?<><Input aria-label="归档保存天数" type="number" min="1" max="36500" value={archiveRetentionDays} onChange={event=>setArchiveRetentionDays(event.target.value||'0')} className="w-24"/><span className="text-sm">天</span></>:null}
                          <Button className="ml-auto" size="sm" disabled={settingsBusy} onClick={()=>void saveArchiveDirectory(archiveDirectoryDraft)}>保存</Button>
                        </div>
                        {archiveRetentionDays?<p className="text-xs text-muted-foreground">到期后删除归档；归档可能是材料的唯一副本。</p>:null}
                      </div>
                    </div>
                  </section>
                  {retentionDays || archiveRetentionDays?<p className="text-xs text-muted-foreground">期限从导出或归档当天开始计算，到期后自动清理。</p>:null}
                  {settingsError && !migrationDialog?<p role="alert" className="text-sm text-destructive">{settingsError}</p>:null}
                  {desktopView === 'settings' && !mygo ? <AmapSettings /> : null}
                </div>
                <div className="space-y-6">
                  {mygo ? (
                    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
                      <div className="space-y-1">
                        <h2 className="text-sm font-semibold">插件设置</h2>
                        <p className="text-xs text-muted-foreground">提交通道等插件的登录与参数在对应插件中管理</p>
                      </div>
                      <Button type="button" variant="outline" size="sm" onClick={() => openPluginSettingsRef.current()}>
                        打开插件设置
                      </Button>
                    </section>
                  ) : null}
                  <OfflineReporterSettingsCard active={desktopView === 'settings'} />
                  <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold">违章与举报类别</h2>
                      <p className="text-xs text-muted-foreground">已载入 {violationCatalog.entries.length} 条违章代码与自定义映射</p>
                    </div>
                    <ViolationCatalogManager catalog={violationCatalog} />
                  </section>
                  <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold">初始化引导</h2>
                      <p className="text-xs text-muted-foreground">
                        {onboardingSettings.region === 'shenzhen' ? '深圳' : '全国通用'}
                        {onboardingSettings.platePrefix ? ` · ${onboardingSettings.platePrefix}` : ''}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setOnboardingOpen(true)}
                    >
                      重新配置引导
                    </Button>
                  </section>
                  <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
                    <label htmlFor="app-locale-select" className="text-sm font-semibold">界面语言</label>
                    <NativeSelect
                      id="app-locale-select"
                      value={localePref}
                      onChange={event => {
                        const next = event.target.value as LocalePreference;
                        setLocalePref(next);
                        saveLocalePreference(next);
                      }}
                    >
                      <option value="system">跟随系统（{resolvedLocale === 'en' ? 'Dashcam Desk' : '证据台'}）</option>
                      <option value="zh-CN">简体中文（证据台）</option>
                      <option value="en">English (Dashcam Desk)</option>
                    </NativeSelect>
                  </section>
                  <AppUpdateCard
                    locale={resolvedLocale}
                    state={appUpdateState}
                    relaunching={relaunchingUpdate}
                    relaunchError={relaunchUpdateError}
                    onCheck={() => {
                      setRelaunchUpdateError('');
                      void window.evidenceDesktop?.appUpdater?.check().then(applyAppUpdateState).catch(() => {});
                    }}
                    onDownload={() => {
                      manualUpdateDownloadRef.current = true;
                      setRelaunchUpdateError('');
                      void window.evidenceDesktop?.appUpdater?.download().then(applyAppUpdateState).catch(() => {
                        manualUpdateDownloadRef.current = false;
                      });
                    }}
                    onCancel={() => {
                      manualUpdateDownloadRef.current = false;
                      void window.evidenceDesktop?.appUpdater?.cancel().then(applyAppUpdateState).catch(() => {});
                    }}
                    onRelaunch={() => {
                      void relaunchForUpdate();
                    }}
                    onToggleAutoCheck={(enabled) => {
                      void window.evidenceDesktop?.appUpdater?.setAutoCheck(enabled).then(applyAppUpdateState).catch(() => {});
                    }}
                  />
                </div>
              </div>
              <Dialog open={Boolean(migrationDialog)} onOpenChange={open=>{if(!open&&!migrationRunning){setMigrationDialog(null);setSettingsError(null);}}}>
                <DialogContent showCloseButton={!migrationRunning}>
                  <DialogTitle>{migrationDialog?.kind==='archive'?'迁移归档':'迁移导出材料'}</DialogTitle>
                  {migrationResult ? <div className="space-y-5"><output className="block text-sm">{migrationResult}</output><Button onClick={()=>{setMigrationDialog(null);setMigrationResult(null);}}>完成</Button></div> : <div className="space-y-5">
                    <div className="space-y-2"><label htmlFor="migration-source" className="text-sm font-medium">从哪里迁移</label>
                      <select id="migration-source" disabled={migrationRunning} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={migrationDialog?.source??''} onChange={event=>setMigrationDialog(current=>current?{...current,source:event.target.value}:current)}>
                        <option value="">选择原位置</option>
                        {(migrationDialog?.kind==='archive'?archiveSources:exportSources).filter(item=>item.available>0 && item.directory!==migrationDialog?.directory).map(item=><option key={item.directory} value={item.directory}>{item.directory}（{item.available} 份可迁移）</option>)}
                      </select>
                      {!migrationDialog?.source?<p className="text-xs text-muted-foreground">没有找到其他位置的可迁移材料。</p>:null}
                      {(()=>{const item=(migrationDialog?.kind==='archive'?archiveSources:exportSources).find(source=>source.directory===migrationDialog?.source);return item && item.missing>0 && migrationDialog?.kind==='export'?<p className="text-xs text-muted-foreground">另有 {item.missing} 条记录的原文件不在该位置，不会迁移。</p>:null;})()}
                    </div>
                    <div className="space-y-1"><p className="text-sm font-medium">迁移到</p><p className="break-all text-sm text-muted-foreground">{migrationDialog?.directory}</p></div>
                    {migrationRunning?<output aria-live="polite" className="block space-y-2 rounded-lg bg-muted/50 p-4"><div className="flex justify-between gap-4 text-sm"><span>{migrationProgress?.phase??'准备迁移'}</span><span>{migrationProgress?.totalBytes ? `${Math.min(100,Math.floor(migrationProgress.completedBytes/migrationProgress.totalBytes*100))}%` : '正在检查'}</span></div><progress aria-label="迁移进度" className="h-2 w-full accent-primary" max={migrationProgress?.totalBytes||1} value={migrationProgress?.totalBytes?Math.min(migrationProgress.completedBytes,migrationProgress.totalBytes):undefined}/>{migrationProgress?.totalFolders?<p className="text-xs text-muted-foreground">{migrationProgress.completedFolders} / {migrationProgress.totalFolders} 个文件夹</p>:null}<p className="text-xs text-muted-foreground">请保持应用和存储设备连接。</p></output>:null}
                    {settingsError?<p role="alert" className="text-sm text-destructive">{settingsError}</p>:null}
                    <div className="flex flex-wrap justify-end gap-2">
                      {!migrationRunning && migrationDialog && migrationDialog.directory !== (migrationDialog.kind==='archive'?savedArchiveDirectory:savedOutputDirectory)?<Button variant="outline" onClick={()=>void (migrationDialog.kind==='archive'?saveArchiveDirectory(migrationDialog.directory,{migrate:false}):saveOutputDirectory(migrationDialog.directory,{migrate:false}))}>只更改位置</Button>:null}
                      <Button disabled={settingsBusy||!migrationDialog?.source} onClick={()=>{if(migrationDialog)void (migrationDialog.kind==='archive'?saveArchiveDirectory(migrationDialog.directory,{migrate:true,source:migrationDialog.source}):saveOutputDirectory(migrationDialog.directory,{migrate:true,source:migrationDialog.source}));}}>{migrationRunning?'正在迁移…':'开始迁移'}</Button>
                    </div>
                  </div>}
                </DialogContent>
              </Dialog>
            </section>
            {desktopView === 'exports' ? (
              <ReviewRecoveryPanel controller={recovery} className="mb-4" />
            ) : null}
            {desktopView === 'exports' && importMessage ? (
              <output className={`${mygo ? 'w-full ' : ''}mb-3 block text-sm text-primary`}>
                {importMessage}
              </output>
            ) : null}
            {desktopView === 'exports' && !historyDetailOpen && shouldPromptVideoClockCalibration(result?.clockVideos, result?.stats.unmatched) && result ? (
              <VideoClockEditor
                key={result.root}
                videos={result.clockVideos ?? []}
                unmatchedCount={result.stats.unmatched}
                disabled={isScanning}
                className={mygo ? 'w-full' : undefined}
                onSaved={() => performScan({
                  directory: result.root,
                  timeOffsetSeconds: parseTimeOffset(timeOffsetInput),
                })}
              />
            ) : null}
            {desktopView === 'exports' ? (
              <CaseLibrary
                key={libraryMount}
                mygo={mygo}
                compactActions={rollout.features.catalog}
                backgroundExport={rollout.features.backgroundExport}
                refreshKey={historyRefresh+submissions.version}
                statisticsFilter={statisticsFilter}
                onClearStatistics={() => { setStatisticsFilter(null); setLibraryMount(n => n + 1); }}
                initialDetail={taskDetail?.detail}
                initialExportId={taskDetail?.exportId}
                onDetailChange={open => {setHistoryDetailOpen(open); if (!open) setTaskDetail(null);}}
                onTasks={() => showTasks()}
                onImport={() => {
                  setImportMode('directory');
                  setZeroPhotoPrompt(null);
                  setImportOpen(true);
                  setError(null);
                }}
                onImportFiles={mygo && window.evidenceDesktop?.chooseMediaFiles ? () => void pickMediaFiles() : undefined}
                onReview={(event, intent, queue, mode) => {
                  setQueueMode(mode ?? 'review');
                  historyQueue.current = queue ?? [];
                  const value = event as ScanEvent;
                  if (value?.id && value.match) openReview(value, intent);
                }}
              />
            ) : null}
          </main>
        </div>
      </div>
      <OnboardingWizard
        open={onboardingOpen}
        locale={resolvedLocale}
        initialSettings={onboardingSettings}
        canChooseFiles={Boolean(mygo && window.evidenceDesktop?.chooseMediaFiles)}
        onOpenChange={setOnboardingOpen}
        onComplete={(nextSettings, nextAction) => {
          setOnboardingSettings(nextSettings);
          setAnchorChoice(nextSettings.anchorPluginId);
          if (nextAction === 'files') {
            void pickMediaFiles();
          } else if (nextAction === 'directory') {
            setImportMode('directory');
            setZeroPhotoPrompt(null);
            setImportOpen(true);
            setError(null);
          }
        }}
      />
      {selectedMatch ? (
        <main
          id="main-content"
          tabIndex={-1}
          aria-label="事件研判"
          onFocusCapture={(e) => {
            const input = e.target as HTMLInputElement;
            if (typeof input.value === 'string')
              fieldFocusValues.current.set(e.target, input.value);
          }}
          onBlurCapture={(e) => {
            const input = e.target as HTMLInputElement;
            if (
              selectedEvent &&
              (input.id?.startsWith('case-') || input.id === 'manual-target-plate') &&
              fieldFocusValues.current.has(e.target) &&
              fieldFocusValues.current.get(e.target) !== input.value
            )
              logUsage('field_edit', selectedEvent.id, {
                field: input.id === 'manual-target-plate' ? 'plate' : input.id.slice(5),
                editMethod:'typing',
              });
          }}
          className="review-workspace flex h-dvh flex-col overflow-hidden bg-background text-foreground focus:outline-none"
        >
          {selectedEvent && selectedMatch ? (
            <>
              <ReviewUsage eventId={selectedEvent.id} ready={framesReady} interactive={navigationReady} group={workspaceTab === 'export' ? 'export' : reviewGroup} featureBits={reviewFeatureBits(features)} handoff={handoff}
                step={workspaceTab==='export'?'export':!evidenceConfirmed?'evidence':!caseFields.plate?'plate':'behavior'} />
              <header className="review-toolbar flex min-h-[54px] shrink-0 items-center border-b border-border px-4 py-2">
                <div className="flex w-full min-w-0 items-center gap-4">
                  <Button
                    variant="ghost"
                    size="sm"
                    title="返回案件库"
                    aria-label="返回案件库"
                    disabled={switchingReview || (isExporting && !detachedAllowed)}
                    onClick={() => void closeReview()}
                  >
                    <ArrowLeft />
                    返回案件库
                  </Button>
                  <h1 className="shrink-0 text-[15px] font-semibold tabular-nums">
                    {caseFields.plate || '事件研判'}
                  </h1>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">

                    <span title="队列位置">
                      {queuePosition.index} / {queuePosition.total}
                    </span>
                  </div>
                  <Tabs
                    value={workspaceTab}
                    onValueChange={(value) => {videoRef.current?.pause();setWorkspaceTab(String(value));}}
                  >
                    <TabsList animateIndicator={mygo}>
                      <TabsTrigger value="review">研判</TabsTrigger>
                      <TabsTrigger value="export">{offlineStates.includes(caseState) ? '线下材料' : selectedExport ? '导出成品' : '导出准备'}{!mygo && reviewExports.length ? ` · ${reviewExports.length}` : ''}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <span className="review-toolbar-time truncate text-xs tabular-nums text-muted-foreground">
                    {formatEventTime(selectedEvidenceTiming?.eventTime ?? reviewedEventTime)}
                  </span>
                  {mygo && transitionNotice ? (
                    <output data-case-transition-banner aria-live="polite" className="mygo-transition-pill">
                      {transitionNotice}
                    </output>
                  ) : null}
                  {mygo && isExporting ? <output className="mygo-case-progress" title={exportStageText}>
                    <LoaderCircle className="size-3.5 animate-spin" /> <span>{exportStageText} · {exportElapsed} 秒</span>
                  </output> : null}
                  <output
                    className="mygo-save-state ml-auto flex items-center gap-2 text-xs text-muted-foreground"
                    title={saveLabel}
                    aria-label={saveLabel}
                  >
                    {saveError ? (
                      <AlertCircle className="size-4 text-destructive" />
                    ) : saveLabel.includes('正在') ? (
                      <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
                    ) : (
                      <CircleCheck className="size-3.5 text-muted-foreground" />
                    )}
                    <span>
                      {saveError
                        ? '尚未保存'
                        : saveLabel.includes('正在')
                          ? '保存中'
                          : '草稿已保存'}
                    </span>
                  </output>
                </div>
              </header>
              {saveError ? (
                <div
                  role="alert"
                  className="flex shrink-0 flex-wrap items-center gap-3 border-b border-amber-200 bg-amber-50 px-5 py-2 text-sm"
                >
                  <span className="min-w-0 flex-1">
                    尚未保存：{recovery.error ?? saveError}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void saveQueueRef.current?.flush().then((ok) => {
                        if (ok) {
                          setSaveError(null);
                          setSaveLabel('已保存');
                        }
                      });
                    }}
                  >
                    重试保存
                  </Button>
                  {recovery.isDesktop ? (
                    <Button size="sm" onClick={() => void closeReview(true)}>
                      保留本地草稿并返回
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <div className="review-columns min-h-0 flex-1 overflow-y-auto lg:grid">
                <section
                  hidden={workspaceTab==='export' && Boolean(selectedExport)}
                  className="review-media min-w-0 space-y-2 p-3 lg:space-y-0 lg:overflow-y-auto"
                  aria-label="视频与证据"
                >
                  {!mygo || relatedVideos.length > 1 ? <SourceVideoNavigation videos={relatedVideos} videoId={playerVideo?.id ?? ''}
                    disabled={switchingReview || staleReview}
                    onSeek={(id, offset) => {
                      featureUsed('source_video','seek',selectedEvent.id);
                      videoRef.current?.dispatchEvent(new Event('review-browse-source'));
                      seekExportPreview(id, offset);
                    }} /> : null}
                  {selectedEvent.sourceNotice ? <output className="block rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">{selectedEvent.sourceNotice}</output> : null}
                  <div className="review-evidence-layout space-y-2 lg:space-y-0">
                  <div className="review-player-column min-w-0 space-y-2 lg:space-y-0">
                  <ReviewVideoViewport
                    videoRef={videoRef}
                    src={playerVideo?.streamUrl}
                    sourceKey={playerVideo?.id ?? ''}
                    eventId={selectedEvent.id}
                    sourceFingerprint={playerVideo?.fingerprint}
                    playbackPreview={playbackPreview}
                    compact
                    selectedFrame={
                      evidencePreview?.caseId === selectedEvent.id &&
                      evidencePreview.videoId === playerVideo?.id &&
                      evidencePreview.sourceFingerprint === playerVideo?.fingerprint &&
                      evidenceFrames.some(frame => frame.videoId === evidencePreview.videoId &&
                        frame.sourceFingerprint === evidencePreview.sourceFingerprint &&
                        frame.offsetSeconds === evidencePreview.offsetSeconds)
                        ? evidencePreview : undefined
                    }
                    onLeaveSelectedFrame={leaveEvidencePreview}
                    onFirstFrameReady={mygoPlayback ? allowEvidenceImages : undefined}
                    actionSlot={<FrameCaptureAction role={captureTarget?.caseId===selectedEvent.id?captureTarget.role:'during'} onRoleChange={role=>setCaptureTarget({caseId:selectedEvent.id,role})}
                      ready={captureReady && !switchingReview && !staleReview && !isAnalyzing && !isExporting} onCapture={captureEvidenceFrame} />}
                  >
                    {cloudReview?.targetTrack &&
                    cloudReview.target.videoId === playerVideo?.id ? (
                      <TargetTrackOverlay
                        videoRef={videoRef}
                        track={cloudReview.targetTrack}
                        sourceKey={playerSourceKey}
                      />
                    ) : null}
                  </ReviewVideoViewport>
                  <ExportRangeEditor
                    key={selectedEvent.id}
                    compact
                    disabled={switchingReview || staleReview || isExporting || isAnalyzing}
                    shortcutsEnabled={workspaceTab === 'review' && !plateRegion}
                    captureReady={captureReady && !switchingReview && !staleReview && !isAnalyzing && !isExporting}
                    onCapture={() => captureEvidenceFrame(captureTarget?.caseId===selectedEvent.id ? captureTarget.role : 'during')}
                    onRegion={() => void openPlateRegionDialog()}
                    captureAction={<FrameCaptureAction role={captureTarget?.caseId===selectedEvent.id?captureTarget.role:'during'} onRoleChange={role=>setCaptureTarget({caseId:selectedEvent.id,role})}
                      ready={captureReady && !switchingReview && !staleReview && !isAnalyzing && !isExporting} onCapture={captureEvidenceFrame} />}
                    muteAudio={muteAudio}
                    onMuteAudioChange={muted => {featureUsed('source_video','mute',selectedEvent.id);setMuteAudio(muted);setReviewStatus('unreviewed');setExportResult(null);}}
                    maxVideoBytes={mygo ? platformSelection.maxBytes : undefined}
                    platformName={mygo ? platformSelection.name : undefined}
                    videoRef={videoRef}
                    videoId={playerVideo?.id ?? ''}
                    onSeek={seekExportPreview}
                    videos={relatedVideos}
                    mainId={selectedEvent.match!.video.id}
                    frames={evidenceFrames}
                    value={exportRange}
                    onChange={(range, options) => {
                      setExportRange(range);
                      if (!options?.preserveReview) featureUsed('source_video','range',selectedEvent.id);
                      if (!options?.preserveReview) {
                        setReviewStatus('unreviewed');
                        setExportResult(null);
                      }
                    }}
                  />
                  </div>
                  <section
                    id="review-evidence"
                    tabIndex={-1}
                    className="space-y-2"
                  >
                    {mygo ? <h3 className="sr-only">证据截图</h3> : <div className="flex items-center justify-between">
                      <h3 className="text-sm font-medium">证据截图 <span className="text-muted-foreground">· 3 张</span></h3>
                      <EvidenceHelpTip />
                    </div>}
                    <EvidenceEditor
                      eventId={selectedEvent.id}
                      compact
                      wideRail={mygo}
                      animateSelection={mygo}
                      deferImages={!evidenceImagesAllowed}
                      activeRole={captureTarget?.caseId === selectedEvent.id ? captureTarget.role : 'during'}
                      onActiveRoleChange={role => setCaptureTarget({caseId:selectedEvent.id, role})}
                      targetPlate={caseFields.plate}
                      videos={relatedVideos}
                      frames={evidenceFrames}
                      onReady={setFramesReady}
                      onChange={changeEvidenceFrames}
                      capture={captureCurrentFrame}
                      captureReady={captureReady && !switchingReview && !staleReview && !isAnalyzing && !isExporting}
                      onSeek={(id, offset) => {
                        const frame = evidenceFrames.find(item => item.videoId === id && item.offsetSeconds === offset);
                        if (frame) setEvidencePreview({caseId: selectedEvent.id, videoId: id, sourceFingerprint: frame.sourceFingerprint, offsetSeconds: offset,
                          src: `/api/local/frame/${encodeURIComponent(id)}?offset=${offset}&source=${encodeURIComponent(frame.sourceFingerprint)}`,
                          label: {before: '事发前', during: '关键画面', after: '事发后'}[frame.role]});
                        const viewport = videoRef.current?.closest('[data-review-video-viewport]') as HTMLElement | null;
                        viewport?.scrollIntoView(mygo ? {block: 'nearest'} : {behavior: 'smooth', block: 'start'});
                        viewport?.focus({ preventScroll: true });
                        seekReviewSource(id, offset);
                      }}
                    />
                    <div className="flex items-center justify-end gap-2">
                      {mygo ? <EvidenceHelpTip /> : null}
                      <Button size="sm" variant="outline" disabled={!framesReady || isAnalyzing || switchingReview || staleReview || Boolean(validateEvidence(evidenceFrames,relatedVideos,false))}
                        aria-label={evidenceConfirmed ? '重新识别三图车牌' : '确认三图并识别车牌'}
                        title={evidenceConfirmed ? '重新识别三图车牌' : '确认三图并识别车牌'}
                        onClick={()=>void analyzeSelectedEvent(false,false,evidenceFrames.map(f=>({...f,manualConfirmed:true})))}>
                        {evidenceConfirmed ? <RefreshCw /> : <CircleCheck />}{evidenceConfirmed ? '重新识别' : '使用三图并识别'}
                      </Button>
                    </div>
                  </section>
                  </div>
                  <details className="shrink-0 text-xs text-muted-foreground">
                    <summary>播放定位</summary>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (videoRef.current) {
                            videoRef.current.currentTime = 0;
                            void videoRef.current.play().catch(() => {});
                          }
                        }}
                      >
                        从头播放完整原片
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (videoRef.current) {
                            seekReviewVideo(videoRef.current, reviewStartSeconds);
                            void videoRef.current.play().catch(() => {});
                          }
                        }}
                      >
                        回到事发前 10 秒
                      </Button>
                    </div>
                  </details>
                </section>
                {workspaceTab==='export' && selectedExport ? <ReviewExportPreview
                  record={{caseId:selectedEvent.id,eventId:selectedEvent.id,eventTime:reviewedEventTime,violationType:caseFields.violationType,road:caseFields.road,nearbyIntersection:caseFields.nearbyIntersection,workflowState:caseState}}
                  exports={reviewExports} selected={selectedExport} onSelect={setSelectedExportId} offline={offlineStates.includes(caseState)}
                  mygo={mygo} /> : null}
                <div ref={reviewSidebarRef} className="review-sidebar review-inspector min-h-0 min-w-0 border-l border-border bg-card lg:overflow-y-auto" aria-label="案件信息与流程">
                  <section aria-label="案件流程" className="shrink-0 space-y-2 border-b border-border p-3">
                    {submissionBlock ? <output className="mygo-submission-status" data-tone={caseReceiptUncertain ? 'attention' : 'success'}>
                      <i className="mygo-status-dot" data-tone={caseReceiptUncertain ? 'attention' : 'success'} aria-hidden="true" />
                      {caseReceiptUncertain ? '提交结果待核对' : submissionBlock.receipt ? `回执 ${submissionBlock.receipt}` : '已提交'}
                    </output> : null}
                    <CaseLifecycle
                      hideState={caseReceiptUncertain}
                      quiet={mygo}
                      compact
                      disabled={isExporting || switchingReview || !framesReady}
                      restoreDisabled={isExporting || switchingReview}
                      additionalCaseDisabled={isExporting || switchingReview || staleReview}
                      key={selectedEvent.id} eventId={selectedEvent.id} refresh={historyRefresh+submissions.version}
                      onState={onCaseState} onChanged={()=>setHistoryRefresh(n=>n+1)}
                      onReselect={detail=>{if(detail.event)openReview(detail.event as ScanEvent,'review');}}
                      onAdditionalCase={detail=>{if(detail.event){setHistoryRefresh(n=>n+1);historyQueue.current=[detail.case.caseId];openReview(detail.event as ScanEvent,'review');}}}
                      beforeCommand={async()=>{if(draftRef.current)saveQueueRef.current?.enqueue(draftRef.current);return (await saveQueueRef.current?.flush())??false;}}
                      onRestored={async()=>{if(draftRef.current)saveQueueRef.current?.enqueue(draftRef.current);if(await saveQueueRef.current?.flush()){setSaveError(null);setSaveLabel('已保存');}}} />
                  </section>
                {workspaceTab === 'review' ? (
                  <ReviewGroupNavigation
                    value={reviewGroup}
                    issues={readiness}
                    animateSelection={mygo}
                    onChange={(group) => {
                      setReviewGroup(group);
                      reviewSidebarRef.current?.scrollTo({ top: 0 });
                    }}
                  />
                ) : null}
                <section
                  className={`${workspaceTab === 'export' ? 'hidden' : ''} min-w-0 space-y-4 p-3`}
                  aria-label="案件信息"
                >
                  {readiness.some(issue => reviewGroupForIssue(issue.id) === reviewGroup) ? <section aria-label="本栏待补信息" className="flex flex-wrap gap-x-3 gap-y-1 rounded-md bg-amber-50 px-2 py-1.5">
                    {readiness.filter(issue => reviewGroupForIssue(issue.id) === reviewGroup).map(issue => <button key={issue.id} type="button" className="cursor-pointer text-left text-xs text-amber-800 underline underline-offset-2" onClick={() => focusIssue(issue.id)}>{issue.label}</button>)}
                  </section> : null}
                  {isAnalyzing && reviewGroup !== 'evidence' ? <TaskFeedback label={analysisActivity.label} startedAt={analysisActivity.startedAt} /> : null}
                  <div id="review-group-evidence" role="tabpanel" aria-labelledby="review-tab-evidence" hidden={reviewGroup !== 'evidence'} className="space-y-4">
                  <section id="case-plate" tabIndex={-1} className="space-y-3">
                    <label htmlFor="manual-target-plate" className="grid gap-2 text-sm font-medium">
                      目标车牌
                      <Input id="manual-target-plate" aria-label="手动输入目标车牌" className="font-mono" value={caseFields.plate} placeholder="输入完整车牌"
                        disabled={isAnalyzing || switchingReview || staleReview} onChange={e=>setCaseField('plate',e.target.value)} />
                    </label>
                    {offlineStates.includes(caseState) ? <p className="text-xs text-muted-foreground">线下材料可留空</p> : null}
                    <Button size="sm" variant="outline"
                      title={formatShortcutTitle('框选当前画面补识别', 'region', shortcutPreferences)}
                      aria-keyshortcuts={formatAriaKeyShortcuts('region', shortcutPreferences)}
                      disabled={!playerVideo || !captureReady || isAnalyzing || switchingReview || staleReview}
                      onClick={() => void openPlateRegionDialog()}><ScanLine />框选当前画面补识别 <KeyHint>{formatShortcutHint('region', shortcutPreferences)}</KeyHint></Button>
                    {isAnalyzing ? <div className="flex items-center gap-2"><TaskFeedback label={analysisActivity.label} startedAt={analysisActivity.startedAt}
                      detail={analysisActivity.total ? `${analysisActivity.completed ?? 0} / ${analysisActivity.total} 张` : undefined} /><Button size="sm" variant="ghost" onClick={invalidateActiveAnalysis}>取消</Button></div> : null}
                    <PlateCandidates key={selectedEvent.id} candidates={currentPlateCandidates} videos={relatedVideos} photoUrl={selectedEvent.photo.streamUrl}
                      selectedPlate={caseFields.plate} disabled={isAnalyzing || switchingReview || staleReview}
                      target={plateTarget} reading={plateReading} message={plateReadMessage}
                      allowRead={features.plate && plateReader === true}
                      unavailable={features.plate && (plateReader !== true || (plateTarget !== null && readTargetKey === plateTargetKey(plateTarget)))}
                      onSelect={(text, candidate)=>void choosePlateCandidate(text, candidate)}
                      onRetry={() => { const candidate = currentPlateCandidates.find(value => plateTarget && atPlateTarget(value, plateTarget));
                        if (candidate) { if (!features.plate) plateReads.current.delete(plateTargetKey(plateTarget!)); void choosePlateCandidate(caseFields.plate, candidate, true); } }} />
                    {analysis?.warnings?.some(warning => /Vision|HyperLPR3|车牌识别暂不可用/u.test(warning)) && <p className="text-xs text-muted-foreground">
                      {analysis.warnings.filter(warning => /Vision|HyperLPR3|车牌识别暂不可用/u.test(warning)).join(' ')}
                      {' '}<button type="button" className="underline" onClick={() => void (mygo ? goToMyGoView('plugins') : setDesktopView('settings'))}>插件设置</button>
                    </p>}
                    {evidenceConfirmed && !isAnalyzing && !currentPlateCandidates.length && !offlineStates.includes(caseState) ? <p className="text-xs text-muted-foreground">未找到可识别车牌，可换图或手动输入。</p> : null}
                    {!features.catalog && aiAction}

                    {analysisError ? <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">{analysisError}</p> : null}
                  </section>
                  </div>
                  <div id="review-group-location" role="tabpanel" aria-labelledby="review-tab-location" hidden={reviewGroup !== 'location'} className="space-y-4">
                  <section
                    id="review-location"
                    tabIndex={-1}
                    className="space-y-3 border-b border-border pb-4"
                  >
                    {isReadingContext ? <TaskFeedback label="读取地点与方向" /> : null}
                    {contextError ? <p role="alert" className="text-xs text-destructive">{contextError}</p> : null}
                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                      事发位置{' '}
                      {locationBusy ? (
                        <LoaderCircle
                          className="size-4 animate-spin text-primary"
                          aria-label="查询地址中"
                        />
                      ) : null}
                    </h3>
                    <p aria-label="提交位置预览" className="text-sm leading-5">
                      {formatReportLocation(caseFields) || '待补充事发位置'}
                    </p>
                    {locationQuery === 'null' && !frameGpsBusy ? <div className="rounded-md border border-amber-300/50 p-2">
                      <p className="mb-2 text-xs text-amber-800">缺少 GPS，搜索并选择事发位置。</p>
                      <LocationSearch key={selectedEvent.id} inputId="review-location-search" compact initialQuery={[caseFields.road, caseFields.nearbyIntersection].filter(Boolean).join(' ')}
                        onCoordinates={selectGps} />
                    </div> : null}
                    {features.catalog && referenceInput}
                    <details ref={locationDetailsRef}>
                      <summary className="cursor-pointer py-1 text-sm text-primary">修改位置</summary>
                      <div className="mt-2 space-y-2">
                        <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-2">
                          <label className="grid gap-1 text-xs" htmlFor="case-road">事发道路
                            <Input id="case-road" value={caseFields.road} onChange={e => setCaseField('road', e.target.value)} placeholder="填写或选择道路" className={!caseFields.road ? 'border-amber-300/50' : ''} />
                          </label>
                          <label className="grid gap-1 text-xs" htmlFor="case-direction">方向
                            <Input id="case-direction" value={caseFields.direction} onChange={e => setCaseField('direction', e.target.value)} placeholder="如南行" />
                          </label>
                        </div>
                        {shownLocation?.providerTrace && <output className="block text-xs text-muted-foreground">
                          {[shownLocation.providerName ?? (shownLocation.provider === 'unavailable' ? '地址服务不可用' : ''),
                            ...(shownLocation.uncertainty ?? []).slice(0, 3)].filter(Boolean).join(' · ')}
                        </output>}
                        {shownLocation?.roadAmbiguous && !dirtyFields.road ? <p className="text-xs text-amber-800">请选择实际行驶道路。</p> : null}
                        {shownLocation?.roadAlternatives?.length ? <div className="flex flex-wrap gap-1">
                          {shownLocation.roadAlternatives.map(c => <Button key={c.road} size="sm" variant={caseFields.road === c.road ? 'default' : 'outline'} onClick={() => setCaseField('road', c.road, true)}>{c.road} · {Math.round(c.distanceMeters)}米</Button>)}
                        </div> : null}
                        {!features.catalog && referenceInput}
                        {shownLocation?.locationChoices?.some(choice => choice.type !== 'road') ? <details>
                          <summary className="cursor-pointer text-xs text-primary">选择附近参照</summary>
                          <LocationReferencePicker mode="references" road={caseFields.road}
                            key={`${selectedEvent.id}:${gpsReview.latitude}:${gpsReview.longitude}:${gpsReview.sourceCoordinateSystem}`}
                            choices={shownLocation.locationChoices} gps={gpsReview}
                            onReference={text => setCaseField('nearbyIntersection', text, true)}
                            onCoordinates={selectGps} />
                        </details> : null}
                        <details ref={adminDetailsRef}>
                          <summary className="cursor-pointer text-xs text-muted-foreground">
                            坐标与行政区
                          </summary>
                          <div className="mt-2 grid grid-cols-3 gap-2">
                            <div className="col-span-3"><LocationReferencePicker
                              mode="coordinates"
                              showSearch={locationQuery !== 'null'}
                              road={caseFields.road}
                              key={`${selectedEvent.id}:${gpsReview.latitude}:${gpsReview.longitude}:${gpsReview.sourceCoordinateSystem}`}
                              choices={shownLocation?.locationChoices}
                              gps={gpsReview}
                              onReference={(text) =>
                                    setCaseField('nearbyIntersection', text,true)
                              }
                              onCoordinates={selectGps}
                            /></div>
                            <div className="col-span-3 flex flex-wrap gap-1">
                              {gpsCandidates?.map((c, i) => (
                                <Button
                                  key={i}
                                  size="sm"
                                  variant="outline"
                                  onClick={() => selectGps({
                                    latitude: String(c.gps.latitude),
                                    longitude: String(c.gps.longitude),
                                    sourceCoordinateSystem: 'WGS-84',
                                    source: c.source,
                                    confirmed: false,
                                  })}
                                >
                                  {c.source}
                                </Button>
                              ))}
                            </div>
                            {(['province', 'city', 'district'] as const).map(
                              (field, i) => (
                                <label
                                  className="grid gap-1 text-xs"
                                  key={field}
                                >
                                  {['省', '市', '区'][i]}
                                  <Input
                                    id={`case-${field}`}
                                    value={caseFields[field]}
                                    onChange={(e) =>
                                      setCaseField(field, e.target.value)
                                    }
                                  />
                                </label>
                              ),
                            )}
                          </div>
                        </details>
                      </div>
                    </details>
                  </section>
                  <section aria-label="时间核对" className="space-y-3">
                    <h3 className="text-sm font-semibold">事发时间</h3>
                          <div className="grid gap-1">
                            <output className="font-medium">{selectedEvidenceTiming ? formatEventTime(selectedEvidenceTiming.eventTime) : '选定前、中、后三张截图后确定'}</output>
                          </div>
                          <details ref={timeDetailsRef}>
                            <summary className="cursor-pointer text-xs text-primary">调整匹配时间</summary>
                          <label className="mt-2 grid gap-1 text-xs" htmlFor="reviewed-event-time">
                            素材匹配时间
                            <Input
                              id="reviewed-event-time"
                              type="datetime-local"
                              step="1"
                              value={
                                Number.isFinite(Date.parse(reviewedEventTime))
                                  ? new Date(
                                      Date.parse(reviewedEventTime) -
                                        new Date(
                                          reviewedEventTime,
                                        ).getTimezoneOffset() *
                                          60000,
                                    )
                                      .toISOString()
                                      .slice(0, 19)
                                  : ''
                              }
                              onChange={(e) =>
                                setReviewedTime(
                                  e.target.value
                                    ? new Date(e.target.value).toISOString()
                                    : '',
                                  true,
                                )
                              }
                            />
                          </label>
                          </details>
                  </section>
                  </div>
                  <div id="review-group-behavior" role="tabpanel" aria-labelledby="review-tab-behavior" hidden={reviewGroup !== 'behavior'} className="space-y-4 pt-2">
                  <section className="border-b border-border pb-5">
                    <BehaviorChoice
                      catalog={violationCatalog}
                      name={caseFields.violationType}
                      code={caseFields.violationCode}
                      compact={features.catalog}
                      onSearch={() => logUsage('behavior_search', selectedEvent.id, {feature:'behavior',action:'search'})}
                      onType={text => setBehavior(text, '')}
                      onClear={() => {featureUsed('behavior','clear',selectedEvent.id);setBehavior('', '');}}
                      onSelect={(entry, method) => {
                        setBehavior(entry.name, entry.code);
                        logUsage('behavior_selected', selectedEvent.id, {feature:'behavior',action:method,editMethod:'candidate'});
                      }}
                    />
                    {features.catalog && (
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer py-1">AI 辅助判断</summary>
                        {aiAction}
                      </details>
                    )}
                  </section>
                  {cloudReview ? <details
                    className="review-ai-details border-b border-border pb-4"
                    aria-label="三图 AI 研判"
                    open={Boolean(cloudReview) || undefined}
                  >
                    <summary className="flex min-h-10 items-center justify-between text-sm font-medium">
                      分析依据
                      <span className="text-[13px] text-muted-foreground">
                        {cloudReview ? (cloudReview.status==='supported' ? '已有建议' : '需核对') : '等待三图研判'}
                      </span>
                    </summary>
                    <div className="mt-3 space-y-3">
                      <h3 className="flex items-center gap-2 text-lg font-semibold">
                        研判建议{' '}
                        <span className="ml-auto rounded-full bg-amber-100 px-2 py-1 text-xs font-normal text-amber-800">
                          {cloudReview?.status === 'no-event'
                            ? '未发现明确事件'
                            : '待核对'}
                        </span>
                      </h3>
                      {cloudReview ? (
                        <>
                          <p className="text-sm">
                            {cloudReview.status === 'supported'
                              ? '已形成疑似行为建议'
                              : cloudReview.status === 'no-event'
                                ? '模型未发现明确事件，仍需核对'
                                : '证据不足'}{' '}
                            · {cloudReview.explanation}
                          </p>
                          <details className="rounded-lg bg-muted p-2">
                            <summary className="cursor-pointer text-xs text-muted-foreground">
                              查看分析依据、轨迹和费用
                            </summary>
                            <div className="mt-3 space-y-3">
                              {cloudReview.identityAudit?.some(
                                (a) => a.leftMarking,
                              ) ? (
                                <details>
                                  <summary className="cursor-pointer text-sm">
                                    道路与身份复核依据
                                  </summary>
                                  <ul className="space-y-2 text-xs text-foreground">
                                    {cloudReview.identityAudit.map((a) => (
                                      <li key={a.observationIndex}>
                                        证据 {a.observationIndex + 1}：
                                        {a.reason}
                                      </li>
                                    ))}
                                  </ul>
                                </details>
                              ) : null}
                              {cloudReview.targetTrack?.sampling ? (
                                <p className="text-xs text-muted-foreground">
                                  已定向补采{' '}
                                  {
                                    cloudReview.targetTrack.sampling
                                      .sampledSeconds.length
                                  }{' '}
                                  帧 · 本地耗时{' '}
                                  {(
                                    cloudReview.targetTrack.sampling.elapsedMs /
                                    1000
                                  ).toFixed(1)}{' '}
                                  秒
                                  {cloudReview.targetTrack.sampling.warnings
                                    .length
                                    ? ' · ' +
                                      cloudReview.targetTrack.sampling.warnings.join(
                                        '；',
                                      )
                                    : ''}
                                  。补采不代表已找回目标。
                                </p>
                              ) : null}
                              {cloudReview.targetTrack ? (
                                <details>
                                  <summary className="cursor-pointer text-sm">
                                    目标连续轨迹 ·{' '}
                                    {
                                      cloudReview.targetTrack.samples.filter(
                                        (s) => s.state !== 'uncertain',
                                      ).length
                                    }{' '}
                                    / {cloudReview.targetTrack.samples.length}{' '}
                                    个采样点关联
                                  </summary>
                                  <p className="text-xs text-muted-foreground">
                                    基于车牌锚点的局部光流与外观校验，关联中断后不自动接续旁车；不是完整车辆检测。
                                  </p>
                                  <div className="flex flex-wrap gap-1">
                                    {cloudReview.targetTrack.samples
                                      .filter(
                                        (s, i, all) =>
                                          i % 10 === 0 ||
                                          s.state !== all[i - 1]?.state,
                                      )
                                      .map((s, i) => (
                                        <Button
                                          key={i}
                                          size="sm"
                                          variant="outline"
                                          onClick={() => {
                                            if (
                                              videoRef.current &&
                                              playerVideo?.id ===
                                                cloudReview.target.videoId
                                            ) {
                                              videoRef.current.currentTime =
                                                s.seconds;
                                              videoRef.current.pause();
                                            } else {
                                              manualSeekRef.current = {
                                                videoId:
                                                  cloudReview.target.videoId,
                                                offset: s.seconds,
                                              };
                                              setPlayerVideoId(
                                                cloudReview.target.videoId,
                                              );
                                            }
                                          }}
                                        >
                                          {s.seconds.toFixed(1)}秒 ·{' '}
                                          {s.state === 'uncertain'
                                            ? '关联中断'
                                            : '目标关联'}
                                        </Button>
                                      ))}
                                  </div>
                                </details>
                              ) : null}
                              {cloudReview.missing.map((item, i) => (
                                <p key={i} className="text-sm text-amber-800">
                                  待补证：{item}
                                </p>
                              ))}
                              <div className="flex flex-wrap gap-2">
                                {cloudReview.observations.map((item, i) => {
                                  const chosen=cloudReview.evidenceKey ? evidenceFrames.find(f=>f.role===['before','during','after'][i]) : undefined;
                                  const videoId=chosen?.videoId ?? cloudReview.target.videoId;
                                  const offset=chosen?.offsetSeconds ?? cloudReview.startSeconds+item.seconds;
                                  return <Button key={i} size="sm" variant="outline" onClick={()=>{
                                    manualSeekRef.current={videoId,offset};setPlayerVideoId(videoId);
                                    if(videoRef.current && playerVideo?.id===videoId){videoRef.current.currentTime=offset;videoRef.current.pause();}
                                  }}>{cloudReview.evidenceKey ? ['事发前','关键画面','事发后'][i] : `${item.seconds.toFixed(1)}秒`}：{item.fact}</Button>;
                                })}
                              </div>

                              <p className="text-xs text-muted-foreground">
                                分析 {analysis?.cloudAttempts?.length ?? 1} 轮；
                                {analysis?.cloudAttempts?.every(
                                  (a) => a.usage.estimatedUsd !== null,
                                )
                                  ? `估算 $${analysis.cloudAttempts.reduce((sum, a) => sum + (a.usage.estimatedUsd ?? 0), 0).toFixed(4)}`
                                  : '部分用量未返回，费用暂不可估算'}
                                。模型判断尚未等同于人工验收。
                              </p>
                            </div>
                          </details>
                          {cloudReview.status === 'supported' ? (
                            <Button
                              variant="outline"
                              onClick={() =>
                                setCaseField(
                                  'violationType',
                                  analysis?.violation.displayName ?? '',
                                  true,
                                )
                              }
                            >
                              核对后采用行为描述
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  </details> : null}
                  </div>
                      {staleReview ? (
                        <div id="review-source" tabIndex={-1}>
                          <Button
                            onClick={() => {
                              manualEvidenceRef.current = false;
                              setManualEvidenceSelected(false);
                              localAnalysisEvent.current = null;
                              setStaleReview(false);
                              setReviewStatus('unreviewed');
                              setReviewedTime(selectedEvent.eventTime, true);
                              setEvidenceFrames(
                                suggestEvidence(
                                  selectedEvent.eventTime,
                                  relatedVideos,
                                ),
                              );
                            }}
                          >
                            按当前素材重新复核
                          </Button>
                        </div>
                      ) : null}
                  {saveError ? (
                    <p
                      role="alert"
                      className="rounded-xl border border-rose-300/30 p-3 text-sm text-destructive"
                    >
                      {saveError}
                    </p>
                  ) : null}
                </section>
                {workspaceTab === 'export' ? (
                  <section
                    aria-label="导出与提交"
                    className="min-w-0 space-y-3 p-3"
                  >
                    {mygo && selectedExport ? <div className="mygo-export-version">
                      <ExportVersionPicker exports={reviewExports} selected={selectedExport} onSelect={setSelectedExportId} />
                    </div> : null}
                    {!selectedExport && !mygo ? <h2 className="text-base font-semibold">导出准备</h2> : null}
                    {readiness.length && !selectedExport ? (
                      <div className="space-y-2">
                        <p className="text-sm">
                          还有 {readiness.length} 项待核对
                        </p>
                        {readiness.map((issue) => (
                          <Button
                            key={issue.id}
                            variant="outline"
                            className="w-full justify-start"
                            onClick={() => {
                              setWorkspaceTab('review');
                              requestAnimationFrame(() => focusIssue(issue.id));
                            }}
                          >
                            {issue.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    {selectedExport && selectedExport.caseId!==exportResult?.caseId ? (
                      <HistoricalExportSummary
                        key={`summary:${selectedExport.caseId}`}
                        eventId={selectedEvent.id}
                        caseId={selectedExport.caseId}
                        review
                      />
                    ) : null}
                    {selectedExport?.caseId===exportResult?.caseId && exportResult?.summary ? (
                      <CaseSummary snapshot={exportResult.summary} review />
                    ) : null}
                    {mygo && isHistoricalExport && caseState === 'awaiting_submission' ? (
                      <p className="text-xs text-muted-foreground">切换到最新成品后可提交审核。</p>
                    ) : null}
                  </section>
                ) : null}
                </div>
              </div>
              {workflowMessage ? (
                <output className="border-t border-border px-5 py-2 text-sm text-primary">
                  {workflowMessage}
                </output>
              ) : null}
              <ExportFeedback
                busy={!mygo && isExporting}
                stage={exportStageText}
                elapsed={exportElapsed}
                error={currentExportError}
              />
              {platformUnavailable && <output className="flex flex-wrap items-center gap-3 border-t px-5 py-2 text-xs text-muted-foreground">
                <span>所选平台（{platformSelection.name}）已停用或卸载，当前未应用其限额。</span>
                <button type="button" className="underline" onClick={() => { setTargetPlatformId('local-only'); setReviewStatus('unreviewed'); setExportResult(null); }}>改为仅本地导出</button>
                <button type="button" className="underline" onClick={() => void (mygo ? goToMyGoView('plugins') : setDesktopView('settings'))}>插件设置</button>
              </output>}
              <footer aria-label="研判操作" className="review-actionbar flex min-h-14 h-auto shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-background px-4 py-2 lg:gap-3 lg:px-5">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {mygo && (canTransferOffline(caseState) || offlineStates.includes(caseState)) && <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs sm:flex-nowrap">
                    <span className="shrink-0">目标平台</span>
                    <select aria-label="目标平台" className="h-8 min-w-0 max-w-full rounded-md border bg-background px-2" value={platformSelection.id}
                      disabled={isExporting || switchingReview || stateOwner !== selectedEvent.id || postSubmit.phase === 'in_progress'} onChange={event => {
                        const value = event.target.value;
                        if (value === 'offline') {
                          void switchPlatform('offline');
                          return;
                        }
                        setTargetPlatformId(value);
                        setReviewStatus('unreviewed');
                        setExportResult(null);
                        if (offlineStates.includes(caseState)) {
                          void switchPlatform('online');
                        }
                      }}>
                      {activeOnlinePlatforms.map(plugin => {
                        const bytes = plugin.platformPolicy?.maxBytes ?? plugin.manifest.materialSpec?.maxBytes;
                        return <option key={plugin.id} value={plugin.id}>{plugin.name}{typeof bytes === 'number' && bytes > 0 ? `（${formatVideoLimitMb(bytes)}）` : '（不限体积）'}</option>;
                      })}
                      <option value="local-only">仅本地导出（不限大小）</option>
                      <option value="offline">线下交警反馈</option>
                      {platformSelection.missing ? <option value={platformSelection.id} disabled>{platformSelection.name}（未启用）</option> : null}
                    </select>
                  </label>}
                  {!offlineStates.includes(caseState) ?
                  <Button
                    variant="outline"
                    disabled={
                      isExporting || staleReview ||
                      switchingReview ||
                      !navigationReady ||
                      postSubmit.phase === 'in_progress' ||
                      ![
                        'unreviewed',
                        'awaiting_export',
                        'awaiting_submission',
                      ].includes(caseState)
                    }
                    onClick={() => void ignoreEvent(selectedEvent)}
                  >
                    忽略并下一个
                  </Button> : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={
                        (isExporting && !detachedAllowed) ||
                        switchingReview ||
                        !navigationReady ||
                        queuePosition.index <= 1
                      }
                      onClick={async () => {
                        if (switchingRef.current) return;
                        const ids = historyQueue.current;
                        const position = ids.indexOf(selectedEvent.id);
                        if (position <= 0) return;
                        featureUsed('navigation','previous',selectedEvent.id);
                        switchingRef.current = true;
                        setSwitchingReview(true);
                        try {
                          if (draftRef.current)
                            saveQueueRef.current?.enqueue(draftRef.current);
                          if (!(await saveQueueRef.current?.flush())) {
                            featureUsed('navigation','previous',selectedEvent.id,{outcome:'blocked',reason:'not_ready'});
                            return;
                          }
                          const previous = await measuredWorkflow('navigation','previous',selectedEvent.id,async () => {
                            const response = await fetch(`/api/local/history/${encodeURIComponent(ids[position-1])}`);
                            if (!response.ok) throw Error('上一案件读取失败。');
                            const detail = await response.json() as CaseHistoryDetail;
                            return detail.offline ? null : detail.event as ScanEvent | null;
                          },{},event => event?.match ? {count:1} : {outcome:'blocked',reason:'unavailable'});
                          if (previous?.match) {
                            logUsage('navigation', selectedEvent.id, {action:'previous'});
                            const prevIdx = position;
                            openReview(
                              previous,
                              'review',
                              usageHandoff(selectedEvent.id),
                              `已切至上一案 · ${previous.review?.draft.fields.plate || formatEventTime(previous.eventTime)}${ids.length ? `（${prevIdx}/${ids.length}）` : ''}`,
                            );
                          } else
                            setWorkflowMessage(
                              '上一案件原片离线，请从案件库查看材料。',
                            );
                        } catch (error) {
                          setWorkflowMessage(
                            getErrorMessage(error, '无法打开上一案件'),
                          );
                        } finally {
                          switchingRef.current = false;
                          setSwitchingReview(false);
                        }
                      }}
                    >
                      上一案
                    </Button>
                  <Button
                    variant={postSubmit.phase === 'confirmed' || postSubmit.phase === 'in_progress' ? 'default' : 'ghost'}
                    disabled={postSubmit.nextButtonDisabled}
                    onClick={(event) => { if (event.detail <= 1) void advanceReview(false); }}
                  >
                    {detachedAllowed ? '继续下一案' : postSubmit.nextButtonLabel}
                  </Button>
                  {postSubmit.showRetryNeighbor ? <Button size="sm" variant="outline" onClick={() => {
                    featureUsed('navigation','retry',selectedEvent.id);
                    neighbor.retry();
                  }}>重试查找下一案</Button> : null}
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          disabled={
                            isExporting || switchingReview || !framesReady
                          }
                        />
                      }
                    >
                      更多
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      {selectedEvent.review?.exports.length ? (
                        <DropdownMenuItem
                          disabled={isAnalyzing || !framesReady}
                          onClick={() => void exportSelectedCase()}
                        >
                          重新导出证据包
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        disabled={isAnalyzing || !framesReady}
                        onClick={() => void advanceReview(true)}
                      >
                        保存，稍后导出
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={settingsBusy || isExporting} onClick={()=>void chooseOutputDirectory()}>更改导出位置…</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {settingsError ? (
                    <p role="alert" className="text-xs text-destructive">
                      {settingsError}
                    </p>
                  ) : null}
                </div>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  {(() => {
                    if (caseReceiptUncertain) return <>
                      {caseState === 'awaiting_submission' ? <Button variant="ghost" disabled>提交审核</Button> : null}
                      <Button onClick={() => showTasks(submissionBlock.plate || caseFields.plate)}>核对提交结果</Button>
                    </>;
                    if (selectedExport && (caseState === 'awaiting_submission' || postSubmit.phase === 'in_progress' || postSubmit.phase === 'confirmed')) {
                      return (
                        <>
                          <AutomaticCaseActions
                            key={selectedEvent.id}
                            caseId={selectedEvent.id}
                            reviewedExportId={mygo ? selectedExport.caseId : undefined}
                            submit={caseState === 'awaiting_submission'}
                            sync={false}
                            hidePrimarySubmit={postSubmit.phase === 'in_progress' || postSubmit.phase === 'confirmed'}
                            showCompletedFeedback={postSubmit.phase !== 'in_progress' && postSubmit.phase !== 'confirmed'}
                            disabled={isExporting || switchingReview || Boolean(readiness.length) ||
                              (mygo && isHistoricalExport)}
                            beforeAction={async () => {if (draftRef.current) saveQueueRef.current?.enqueue(draftRef.current);return (await saveQueueRef.current?.flush()) ?? false;}}
                          />
                          {postSubmit.showEmptyQueueHint ? (
                            <Button variant="outline" disabled={switchingReview} onClick={() => void closeReview()}>
                              返回案件库
                            </Button>
                          ) : null}
                        </>
                      );
                    }
                    return null;
                  })()}
                  {(() => {
                    const isOffline = offlineStates.includes(caseState);
                    if (isOffline && selectedEvent) {
                      const savePending =
                        Boolean(saveQueueRef.current?.isPending) ||
                        saveLabel === '正在保存' ||
                        (stateOwner === selectedEvent.id &&
                          workflowVersion.current?.id === selectedEvent.id &&
                          saveQueueRef.current !== null &&
                          workflowVersion.current.reviewRevision !==
                            saveQueueRef.current.revision);
                      const offlineAction = resolveOfflineFooterAction({
                        caseState,
                        hasExport: Boolean(selectedExport),
                        hasCurrentExport:
                          stateOwner === selectedEvent.id
                            ? hasCurrentExport
                            : null,
                        reviewStatus,
                        savePending,
                        readinessCount: readiness.length,
                        isExporting,
                      });
                      if (offlineAction.kind === 'open_offline_report') {
                        return (
                          <OfflineReportButton
                            key={`footer-offline:${selectedEvent.id}`}
                            caseId={selectedEvent.id}
                            label={offlineAction.label}
                            variant={offlineAction.variant}
                            className={
                              offlineAction.variant === 'default'
                                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                                : undefined
                            }
                            disabled={isExporting || switchingReview}
                            beforeOpen={async () => {
                              if (draftRef.current)
                                saveQueueRef.current?.enqueue(draftRef.current);
                              return (await saveQueueRef.current?.flush()) ?? false;
                            }}
                            canRecordReported={caseState === 'offline_pending'}
                            onReported={() => setHistoryRefresh((n) => n + 1)}
                          />
                        );
                      }
                      return (
                        <Button
                          disabled={
                            isExporting ||
                            settingsBusy ||
                            platformUnavailable ||
                            switchingReview ||
                            (!readiness.length && (!framesReady || isAnalyzing))
                          }
                          onClick={() => void exportSelectedCase()}
                          className="bg-primary text-primary-foreground hover:bg-primary/90"
                        >
                          {offlineAction.kind === 'exporting'
                            ? mygo
                              ? '生成中…'
                              : `${exportStageText} · ${exportElapsed} 秒`
                            : offlineAction.label}
                        </Button>
                      );
                    }
                    if (!['unreviewed', 'awaiting_export'].includes(caseState)) {
                      return null;
                    }
                    return (
                      <Button
                        disabled={
                          isExporting ||
                          settingsBusy ||
                          platformUnavailable ||
                          switchingReview ||
                          (!readiness.length && (!framesReady || isAnalyzing)) ||
                          !selectedEvent
                        }
                        onClick={() => void exportSelectedCase()}
                        className="bg-primary text-primary-foreground hover:bg-primary/90"
                      >
                        {isExporting
                          ? mygo ? '生成中…' : `${exportStageText} · ${exportElapsed} 秒`
                          : readiness.length
                            ? `补齐 ${readiness.length} 项信息`
                            : workspaceTab === 'review'
                              ? '确认资料并生成成品'
                              : '生成证据包'}
                      </Button>
                    );
                  })()}
                </div>
              </footer>
            </>
          ) : null}
        </main>
      ) : null}
      {mygo ? (
        <Dialog
          open={updateReadyPromptOpen && appUpdateState?.status === 'ready'}
          onOpenChange={(open) => {
            if (!relaunchingUpdate) setUpdateReadyPromptOpen(open);
          }}
        >
          <DialogContent showCloseButton={!relaunchingUpdate}>
            <DialogTitle>
              {resolvedLocale === 'en'
                ? `Update v${appUpdateState?.availableVersion ?? ''} Ready`
                : `新版本 v${appUpdateState?.availableVersion ?? ''} 已准备就绪`}
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {resolvedLocale === 'en'
                ? 'The update has been downloaded and verified. Restart now to complete installation.'
                : '更新包已下载并校验完成，重启应用后将自动完成安装并打开新版本。'}
            </p>
            {relaunchUpdateError ? (
              <p role="alert" className="text-xs text-destructive">
                {relaunchUpdateError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={relaunchingUpdate}
                onClick={() => setUpdateReadyPromptOpen(false)}
              >
                {resolvedLocale === 'en' ? 'Later' : '稍后重启'}
              </Button>
              <Button
                disabled={relaunchingUpdate}
                onClick={() => void relaunchForUpdate()}
              >
                {relaunchingUpdate
                  ? resolvedLocale === 'en'
                    ? 'Restarting…'
                    : '正在重启并安装…'
                  : resolvedLocale === 'en'
                    ? 'Restart Now'
                    : '立即重启并更新'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {mygo ? <Sheet open={tasksOpen} onOpenChange={setTasksOpen}>
        <SheetContent className="mygo-task-sheet" finalFocus={() => tasksTriggerRef.current ?? false} showCloseButton={false}>
          <div className="mygo-sheet-heading">
            <SheetTitle>后台作业</SheetTitle>
            <Button size="sm" variant="ghost" onClick={() => setTasksOpen(false)}>关闭</Button>
          </div>
          <BackgroundExportTasks onOpen={openExportTask} />
          <ManualArchiveProgress allowRetry />
          <SubmissionTasks compact initialFilter={attentionCount ? 'attention' : 'all'} initialQuery={tasksCaseQuery} />
        </SheetContent>
      </Sheet> : null}
    </div>
    </ShortcutPreferencesProvider>
  );
}

export default Dashboard;
