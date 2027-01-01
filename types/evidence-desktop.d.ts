import type {
  CloseRequest,
  CloseRendererResponse,
  RecoveryDraftEnvelope,
  ReviewDraft,
} from '@/lib/review/recovery';
import type { NativeReviewBridge } from '@/lib/review/mygo-native-player';
import type { ShortcutPreferences } from '@/lib/review/shortcuts';

export interface AppUpdateState {
  currentVersion: string;
  enabled: boolean;
  unavailableReason?: 'dev' | 'readonly' | 'unsupported';
  automaticChecks: boolean;
  status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';
  availableVersion?: string;
  releaseNotes?: string;
  publishedAt?: string;
  downloadedBytes: number;
  totalBytes: number;
  lastCheckedAt?: string;
  error?: string;
}

export interface AppUpdaterBridge {
  getState: () => Promise<AppUpdateState>;
  check: () => Promise<AppUpdateState>;
  checkIfDue?: () => Promise<AppUpdateState>;
  download: () => Promise<AppUpdateState>;
  cancel: () => Promise<AppUpdateState>;
  relaunch: () => Promise<boolean>;
  setAutoCheck: (enabled: boolean) => Promise<AppUpdateState>;
  onState: (handler: (state: AppUpdateState) => void) => () => void;
  onOpenRequest: (handler: (open: boolean) => void) => () => void;
}

export interface EvidenceDesktopApi {
  readonly channel?: 'production' | 'test';
  readonly shell?: 'mygo';
  readonly platform?: 'darwin' | 'win32';
  readonly canOpenPrivacySettings?: boolean;
  readonly appUpdater?: AppUpdaterBridge;
  pluginMarketRequest?: (path: string, method: string, body?: unknown) => Promise<unknown>;
  choosePluginPackage?: (kind: 'zip' | 'directory') => Promise<string | null>;
  openExternalUrl?: (url: string) => Promise<void>;
  readonly nativeReviewPlayer?: NativeReviewBridge;
  getAmapSettings?: () => Promise<{ configured: boolean }>;
  saveAmapSettings?: (key: string) => Promise<{ configured: boolean }>;
  getLibraryQuery: () => Promise<string|null>;
  setLibraryQuery: (value:string) => Promise<unknown>;
  readClipboardImage: () => Promise<{mimeType:string;base64:string}|null>;
  saveCaseArchive: (ids:{caseId:string;exportId:string}) => Promise<{canceled:boolean;path?:string;cleanup?:{deletedBytes:number;deletedFiles:number;retained:string[]};cleanupError?:string}>;
  chooseDirectory: (purpose?: 'source' | 'credentials') => Promise<string | null>;
  chooseMediaFiles?: () => Promise<string[]>;
  openPrivacySettings: () => Promise<void>;
  getPreferences: () => Promise<{
    directory?: string;
    timeOffsetSeconds?: number;
    shortcuts?: ShortcutPreferences;
  } | null>;
  setPreferences: (value: {
    directory?: string;
    timeOffsetSeconds?: number;
    shortcuts?: ShortcutPreferences;
  }) => Promise<unknown>;
  notifyExport: (value: {success: boolean; label: string}) => Promise<boolean>;
  revealExportFolder: (path: string) => Promise<void>;
  onCloseRequested: (
    handler: (request: CloseRequest) => CloseRendererResponse | Promise<CloseRendererResponse>,
  ) => () => void;
  onCloseAccepted: (
    handler: (value: { status: 'saved' | 'recovery' | 'discarded'; recoveryId?: string }) => void,
  ) => () => void;
  cacheRecoveryDraft: (
    value: { eventId: string; draft: ReviewDraft } | null,
  ) => Promise<boolean>;
  persistRecoveryDraft: (value: {
    eventId: string;
    draft: ReviewDraft;
    reason?: string;
  }) => Promise<RecoveryDraftEnvelope>;
  listRecoveryDrafts: () => Promise<RecoveryDraftEnvelope[]>;
  readRecoveryDraft: (id: string) => Promise<RecoveryDraftEnvelope>;
  deleteRecoveryDraft: (id: string) => Promise<boolean>;
}

declare global {
  interface Window {
    evidenceDesktop?: EvidenceDesktopApi;
  }
}
