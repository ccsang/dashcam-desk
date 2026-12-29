import type { GeoPoint } from '../media/types.ts';
import type { GpsTrackPoint } from '../media/gps-dat.ts';
import type { NormalizedBox } from '../recognition/ocr-geometry.ts';
import type { EventAnalysisResult, VisionResult } from '../recognition/event-analyzer.ts';
import type { LocationSearchChoice } from '../recognition/location-fields.ts';
import type { ReviewDraft } from '../review/document.ts';
import type { SubmissionJob, SubmissionSession } from '../submission/types.ts';
import type { MediaIndex } from '../storage/media-index.ts';

export interface PlatformTransportClient {
  readonly session: SubmissionSession;
  post(path: string, body: Record<string, unknown> | FormData, upload?: boolean, deadline?: number): Promise<unknown>;
}

export const extensionPoints = [
  'source.device@1', 'event.anchor@1', 'platform.material@1', 'platform.transport@1', 'geo.provider@1',
  'plate.recognizer@1', 'analysis.judgment@1',
] as const;
export type DesktopExtensionPoint = typeof extensionPoints[number];
export type PluginStatus = 'disabled' | 'pending' | 'active' | 'error' | 'draining' | 'unsupported_os';
export const plateStages = ['full-frame', 'scene-ocr', 'region-crop', 'target-refine'] as const;
export type PlateStage = typeof plateStages[number];
export const geoCapabilities = ['reverse-geocode', 'place-search'] as const;
export type GeoCapability = typeof geoCapabilities[number];
export const coordinateSystems = ['WGS-84', 'GCJ-02', 'BD-09'] as const;
export type CoordinateSystem = typeof coordinateSystems[number];
export type ConfigValue = string | boolean | number;
export type PluginConfig = Record<string, ConfigValue>;
export interface ConfigField {
  type: 'string' | 'integer' | 'number' | 'boolean';
  title: string;
  default?: ConfigValue;
  enum?: ConfigValue[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}
export interface ConfigSchema {
  type: 'object';
  properties: Record<string, ConfigField>;
  additionalProperties: false;
  required?: string[];
}
export const emptyConfig: ConfigSchema = {type: 'object', properties: {}, additionalProperties: false};
export interface PlatformMaterialSpec {
  channel: string;
  requireReadablePlate: boolean;
  requireGps?: boolean;
  maxBytes?: number | null;
  maxFps: number;
  maxDurationSeconds?: number;
  minDurationSeconds?: number;
  minVideoBitrate1080p?: number;
  ssimFloor?: number;
  audioBitrate?: number;
  codecs: Array<'h264' | 'hevc'>;
  coordinates: CoordinateSystem;
  deadlineMs?: number;
  reportFooter?: string;
}
export interface SecretBinding {
  slot: string;
  origin: string;
  in: 'header' | 'query';
  name: string;
  prefix?: string;
}
export interface TransportOnboardingStep {
  title: string;
  detail: string;
  emphasis?: string;
}
export interface TransportOnboardingPathHint {
  platform: 'darwin' | 'win32';
  label: string;
  path: string;
  pasteShortcut?: string;
  note?: string;
}
export interface TransportOnboardingSpec {
  prereqTitle?: string;
  prereqSteps: TransportOnboardingStep[];
  prereqWarnings?: string[];
  pathHints?: TransportOnboardingPathHint[];
  postSuccessTips?: string[];
  supportsDirectoryPick?: boolean;
  supportsAutoProfile?: boolean;
}
export const binaryPlatformKeys = ['darwin-arm64', 'darwin-x64', 'win32-x64'] as const;
export type BinaryPlatformKey = typeof binaryPlatformKeys[number];
export type PluginAccessKind = 'public' | 'licensed';

export interface DesktopPluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  hostApi: '^1.0';
  platforms?: Array<'darwin' | 'win32'>;
  runtime: 'builtin' | 'quickjs-wasm' | 'trusted-local' | 'trusted-signed';
  access?: PluginAccessKind;
  licenseUrl?: string;
  binary?: Partial<Record<BinaryPlatformKey, string>>;
  provides: DesktopExtensionPoint[];
  requires?: Record<string, string>;
  defaultPriority?: number;
  allowedOrigins?: string[];
  secretSlots?: Array<{key: string; label: string; required?: boolean}>;
  secretBindings?: SecretBinding[];
  imageAccess?: {scope: 'selected-crops-only'; maxBytesPerFrame: number};
  configSchema: ConfigSchema;
  entry?: string;
  minHostVersion?: string;
  publisher?: {id: string; keyId?: string};
  signature?: string;
  capabilities?: GeoCapability[];
  coordinateSystem?: CoordinateSystem;
  needsNetwork?: boolean;
  stages?: PlateStage[];
  acceptsTargetBoxes?: boolean;
  supportsRangeScan?: boolean;
  consumesImage?: boolean;
  materialSpec?: PlatformMaterialSpec;
  onboarding?: TransportOnboardingSpec;
}
export interface PluginRef {id: string; version: string; contentHash: string; name: string}
export interface CasePlugins {
  source?: PluginRef;
  anchor?: PluginRef;
  material?: PluginRef;
  transport?: PluginRef;
  geo?: PluginRef[];
  plate?: PluginRef[];
  judgment?: PluginRef[];
}
export interface PluginHealth {ok: boolean; message: string; status?: 'ready' | 'pending_secret' | 'unavailable'; versionTag?: string}
export interface PluginPermissions {
  allowedOrigins: string[];
  secretSlots: NonNullable<DesktopPluginManifest['secretSlots']>;
  secretBindings?: SecretBinding[];
  imageAccess?: DesktopPluginManifest['imageAccess'];
}
export interface PluginPackagePreview extends PluginRef {
  manifest: DesktopPluginManifest;
  sourceKind: 'builtin' | 'local' | 'registry';
  permissions: PluginPermissions;
}
export interface PluginLicenseSummary {
  activated: boolean;
  tokenExpired?: boolean;
  expiresAt?: string;
  licenseExpiresAt?: string;
  codePrefix?: string;
  sourceId?: string;
  maxDevices?: number;
}

export interface PluginListItem extends PluginPackagePreview {
  enabled: boolean;
  priority: number;
  config: PluginConfig;
  configRevision: number;
  status: PluginStatus;
  reason?: string;
  fixed: boolean;
  configuredSecrets: string[];
  platformPolicy?: PlatformMaterialSpec;
  previousHash?: string;
  revoked?: boolean;
  revokedReason?: string;
  isDefault?: boolean;
  license?: PluginLicenseSummary;
  versions: PluginPackagePreview[];
}
export type Awaitable<T> = T | Promise<T>;
export interface SourceProbe {entries: string[]}
export interface SourceFile {name: string; relativePath: string}
export interface SourceSidecar {relativePath: string}
export interface SourceDevice {
  detect(probe: SourceProbe, signal?: AbortSignal): Awaitable<boolean>;
  filenameTime(file: SourceFile, timeZone?: string): Awaitable<Date | null>;
  contextKey(file: SourceFile): Awaitable<string>;
  clock: {needsCheck(fileName: string, conflicting: boolean): boolean; watermarkCrop: NormalizedBox};
  sidecars?(file: SourceFile, at: Date, timeZone?: string): Awaitable<SourceSidecar[]>;
  parseTrack?(text: string, timeZone?: string): Awaitable<GpsTrackPoint[]>;
}
export interface AnchorMediaFile {
  id: string;
  name: string;
  relativePath: string;
  extension: string;
  kind: 'photo' | 'video';
  size: number;
  mtimeMs: number;
  durationSeconds?: number;
  capturedAt?: string | null;
}
export interface EventAnchorCandidate {
  kind: 'photo' | 'video';
  mediaId: string;
  eventOffsetSeconds?: number;
  reason: string;
  label?: string;
}
export interface EventAnchorDetector {
  detectAnchors(input: {
    files: readonly AnchorMediaFile[];
    selectedIds?: readonly string[];
  }, signal?: AbortSignal): Awaitable<EventAnchorCandidate[]>;
}
export interface PlatformMaterial {
  channel: string;
  requireReadablePlate: boolean;
  requireGps?: boolean;
  evidenceRoles: readonly ['before', 'during', 'after'];
  maxBytes?: number | null;
  maxFps: number;
  maxDurationSeconds?: number;
  minDurationSeconds?: number;
  minVideoBitrate1080p?: number;
  ssimFloor?: number;
  audioBitrate?: number;
  codecs: readonly ('h264' | 'hevc')[];
  coordinates: CoordinateSystem;
  deadlineMs?: number;
  renderReport(summary: import('../export/case-summary.ts').CaseSummarySnapshot, note?: string): string;
}
export type LocalTokenUserProfile = Record<string, unknown>;

export interface LocalTokenCandidate {
  token: string;
  sequence?: number | null;
  profile?: string | null;
  sourcePath?: string | null;
  updatedAtMs?: number | null;
  userInfo?: LocalTokenUserProfile | null;
}

export interface LocalTokenReadResult {
  status: 'found' | 'missing' | 'deleted';
  token: string | null;
  sequence?: number | null;
  profile?: string | null;
  sourcePath?: string | null;
  updatedAtMs?: number | null;
  userInfo?: LocalTokenUserProfile | null;
  candidates?: LocalTokenCandidate[];
  logs?: string[];
  message?: string;
}

export interface PlatformTransport {
  materialId: string;
  displayName?: string;
  channel?: string;
  maxBytes?: number | null;
  profileNamespace?: string;
  onboarding?: TransportOnboardingSpec;
  client(session: SubmissionSession, request?: typeof fetch): PlatformTransportClient;
  upload(index: MediaIndex, job: SubmissionJob, draft: ReviewDraft, client: PlatformTransportClient,
    progress: (value: number, message: string) => void): Promise<Record<string, unknown>>;
  readLocalToken?(options?: { profilesRoot?: string }): Promise<LocalTokenReadResult>;
  clearLocalToken?(options?: { profilesRoot?: string; requireWeChatStopped?: boolean }): Promise<{ removed: number }>;
}
export interface ProviderTrace {
  pluginId: string;
  outcome: 'hit' | 'empty' | 'error' | 'skipped';
  reason?: string;
}
export interface GeoProvider {
  reverseGeocode?(input: {point: GeoPoint; radiusMeters?: number}): Promise<EventAnalysisResult['location']>;
  placeSearch?(input: {query: string}): Promise<LocationSearchChoice[]>;
}
export interface HostImageRef {
  frameId: string;
  cropBox?: NormalizedBox;
  width?: number;
  height?: number;
  tempPath: string;
  getJpegBytes?: () => Promise<Uint8Array>;
}
export interface HostTransport {
  request(input: {url: string; method?: 'GET' | 'POST'; body?: string; includesCrop?: boolean}, signal: AbortSignal): Promise<{status: number; body: string}>;
}
export interface PlateRecognizer {
  recognize(request: {stage: PlateStage; frames: HostImageRef[]; targetBoxes?: NormalizedBox[]; signal?: AbortSignal; onStats?: (stats: import('../recognition/ocr-cache.ts').OcrCacheStats) => void}): Promise<{results: VisionResult[]; partialErrors?: string[]}>;
}
export interface JudgmentResult {
  phenomenonId?: string;
  confidence?: number;
  explanation?: string;
  evidence?: import('../recognition/semantic-evidence.ts').SemanticEvidence | null;
}
export interface JudgmentAdapter {
  judgeFrames(framePaths: readonly string[], phenomena: Record<string, string>, proxyPath?: string): Promise<JudgmentResult | null>;
  judgeEvidence: typeof import('../recognition/cloud-judgment.ts').judgeCloudEvidence;
  judgeVideo: typeof import('../recognition/cloud-judgment.ts').judgeCloudVideo;
}
export interface PluginExtensions {
  'source.device@1': SourceDevice;
  'event.anchor@1': EventAnchorDetector;
  'platform.material@1': PlatformMaterial;
  'platform.transport@1': PlatformTransport;
  'geo.provider@1': GeoProvider;
  'plate.recognizer@1': PlateRecognizer;
  'analysis.judgment@1': JudgmentAdapter;
}
export interface PluginContext {
  config: Readonly<PluginConfig>;
  configHash: string;
  ref: PluginRef;
  secret(key: string): string | undefined;
}
export interface PluginActivation {
  extensions: Partial<PluginExtensions>;
  onDispose?(): Awaitable<void>;
}
export interface PluginDefinition {
  manifest: DesktopPluginManifest;
  fixed?: boolean;
  apply(context: PluginContext): Awaitable<PluginActivation>;
  healthCheck?(context: PluginContext): Awaitable<PluginHealth>;
}
