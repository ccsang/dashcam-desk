import { GeoRouter } from '../lib/plugins/geo-router.ts';
import { PlateRecognitionCoordinator } from '../lib/plugins/plate-coordinator.ts';
import { amapPluginId, amapSecretSlot } from '../lib/plugins/legacy-geo.ts';
import type { CasePlugins, SourceDevice, PluginRef, DesktopExtensionPoint, LocalTokenReadResult, EventAnchorDetector } from '../lib/plugins/contracts.ts';
import { verifyLocalTokenCandidates } from '../lib/submission/local-token-candidates.ts';
import { photoAnchorId, photoAnchorDetector } from '../plugins/builtin/anchor-photo/index.ts';
import { ONBOARDING_PREFERENCE_KEY, readOnboardingSettings } from '../lib/onboarding/settings.ts';
import { commonDirectoryForFiles, quickProbeMediaStats, readOnboardingState, saveOnboardingState, selectAnchorProvider } from '../lib/onboarding/probe.ts';
import type { PluginRegistry } from '../lib/plugins/registry.ts';
import { PluginCatalogService } from '../lib/plugins/catalog.ts';
import type { PluginSnapshot } from '../lib/plugins/reconciler.ts';
import { resolveSourceForCase, sourceCandidates } from '../lib/plugins/source-router.ts';
import { ID_PATTERN } from '../lib/plugins/manifest.ts';
import type { ReviewExportJob } from '../lib/export/review-job.ts';
import type { ReviewRecord } from '../lib/review/document.ts';
import {rangeSegments} from '../lib/recognition/plate-range.ts';
import { statisticsService } from '../lib/statistics/server.ts';
import { statisticsCaseIds, validStatisticsMonth, type StatisticsDimension } from '../lib/statistics/model.ts';
import {ManualArchiveQueue, type ManualArchiveTarget} from '../lib/history/archive-queue.ts';
import { assertDesktopTestPath, DesktopTestAccessError, isDesktopTest } from '../lib/runtime/desktop-test.ts';
import { cleanupExpiredExports, exportSourceDirectories, migrateExports, type TransferProgress } from '../lib/storage/export-settings.ts';
import { archiveSourceDirectories, changeArchiveSettings, cleanupExpiredArchives } from '../lib/storage/archive-settings.ts';
import { viewSubmissionToken } from '../lib/submission/token-view.ts';
import {
  defaultOfflineReporterSettings,
  isPlainPhoneNumber,
  parseOfflineReporterSettings,
  type OfflineReporterSettings,
} from '../lib/export/case-summary.ts';
import {SubmissionQueue,localSubmissionAdapter} from '../lib/submission/queue.ts';
import {
  PROVIDER_SWITCHED_DURING_CHECK_MESSAGE,
  type SubmissionTransportTarget,
} from '../lib/submission/transport-target.ts';
import {
  createTransportCapture,
  localReadEntry,
  loginEntry,
} from '../lib/submission/transport-capture.ts';
import {sendScheduledSubmissionNotice} from '../lib/submission/desktop-notice.ts';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readViolationCatalog, parseViolationCatalog, serializeViolationCatalog, violationCatalogKey } from '../lib/review/violation-catalog.ts';
import { LocalTokenMonitor } from '../lib/submission/local-token-monitor.ts';
import {LocalSubmissionProfileStore} from '../lib/submission/profile-store.ts';
import { activeExport, contentFingerprint } from '../lib/history/lifecycle-server.ts';
import { caseStates } from '../lib/history/lifecycle.ts';
import { resolveExportDirectory, archiveSummary, deleteCaseArchive, cleanupArchivedExport, archiveCaseExport, getCaseArchive, openCaseArchive, caseArchiveStorageRoot, hasActiveArchiveOperations, CaseArchiveError } from '../lib/history/archive.ts';
import { decodeBase64Image, persistSubmissionAttachment, openSubmissionAttachment, SubmissionAttachmentError } from '../lib/history/submissions';
import {videoKeyframes} from '../lib/export/range-info';
import {ExportRangeEvidenceError, narrowExportRangeToUsedSources} from '../lib/export/selected-range';
import { classicReview, pilotReview, readReviewFeatures, reviewFeatureLabels, type ReviewFeature } from '../lib/review/rollout.ts';
import { auxiliaryPlateAvailable } from '../lib/recognition/plate-aux.ts';
import {observeLocalService} from '../lib/telemetry/service.ts';
import {observeManualArchive, observeReviewedExport, observeSubmission, recordOutcome as recordUsageOutcome} from '../lib/telemetry/job-events.ts';
import type {UsageEvent,UsageAction} from '../lib/telemetry/schema.ts';
import {parseUsageIdentity, recordTelemetry} from '../lib/telemetry/local';
import {saveRegressionCase} from '../lib/storage/regression-library';
import {UploadQualityError} from '../lib/export/upload-video';
import {saveManualVideoClock} from '../lib/media/manual-video-clock';
import { readWatermarkGpsFromImage, readWatermarkGpsFromVideoFrame } from '../lib/media/watermark-gps.ts';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { URL } from 'node:url';

import type { Plugin } from 'vite';

import {streamUpload,uploadReviewStatus,confirmUploadReview} from '../lib/export/upload-review';
import { exportCase, neutralPlatformMaterial, type CaseExportInput } from '../lib/export/case-exporter';
import { reverseGeocode, analyzeEvent, recognizePlateRange, type EventAnalysisInput } from '../lib/recognition/event-analyzer';
import { playbackPreviewFrame, previewFrame, verifyVideo } from '../lib/export/frame-preview';
import { parseImageDimensionsFromHeader } from '../lib/recognition/hyperlpr-onnx.ts';
import { videoFrameOffsets } from '../lib/export/exact-frame';
import {contextChain} from '../lib/recognition/context-chain';
import { recognizePlateRegion, regionBox, regionFrameOffset } from '../lib/recognition/plate-region.ts';
import { upscaleFrameRegionWithHelper } from '../plugins/builtin/plate-videotoolbox-sr/index.ts';
import { evidenceGpsTime, resolveReviewedGps } from '../lib/review/gps';
import { sampleEvidenceGps } from '../lib/media/event-gps';
import { searchEventLocation } from '../lib/recognition/location-search';
import { LocalAmapSettingsStore, normalizeAmapKey } from '../lib/recognition/amap-settings-store.ts';
import { MediaScanner } from '../lib/scanner/media-scanner';
import { MediaIndex, normalizeAbsolutePath } from '../lib/storage/media-index';
import { reconstructHistoryEvent } from '../lib/history/event';
import { additionalCaseDraft, sourceDraftForAdditionalCase } from '../lib/history/additional-case';
import { discardLocalReselection, prepareLocalReselection, type PreparedReselection } from '../lib/history/reselection';
import { caseHistoryDetail, listCaseHistory } from '../lib/history/store';
import { readOfflineReport } from '../lib/history/offline-report.ts';
import { openExportEvidence, openExportMetadata, openHistoryPreviewOrVideoFrame, previewStream } from '../lib/history/preview';
import type { HistoryListQuery, HistoryStorageRow } from '../lib/history/types';
import { buildScanApiResponse, type ScanApiResponse, type ScanEvent } from './scan-events';

const MAX_JSON_BODY_BYTES = 64 * 1024;
const execFileAsync = promisify(execFile);
const upscalePreviewCache = new Map<string, { jpeg: Buffer; backend: string; scale: string; size: string; darkEnhanced: boolean; luminance: string }>();
// Full cloud traces are persisted with reviews; keep ordinary endpoints small.
const MAX_REVIEW_BODY_BYTES = 2 * 1024 * 1024;
const TOOL_CHECK_TIMEOUT_MS = 2_500;
const OCR_PROBE_TIMEOUT_MS = 15_000;
const OCR_HEALTH_CACHE_MS = 30_000;
const DIRECTORY_PICKER_CANCELLED = '__LOCAL_MEDIA_PICKER_CANCELLED__';
const OPAQUE_ID_PATTERN = /^[a-zA-Z0-9_-]{16,128}$/;
const HISTORY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const VISION_OCR_SCRIPT = 'scripts/vision-text-json.swift';
const VISION_OCR_PROBE = 'import AppKit\nimport Foundation\nimport Vision\nprint("vision-ocr-ready")';
let ocrHealthCache: {
  scriptPath: string;
  expiresAt: number;
  status: LocalToolStatus;
} | null = null;

const DIRECTORY_PICKER_SCRIPT = `
try
  set selectedFolder to choose folder with prompt "选择行车记录仪 SD 卡或素材目录"
  return POSIX path of selectedFolder
on error number -128
  return "${DIRECTORY_PICKER_CANCELLED}"
end try
`;

export interface LocalMediaPluginOptions {
  /** Defaults to <Vite root>/.data/media-index.sqlite. */
  databasePath?: string;
  /** Filename timestamps without an explicit offset are interpreted here. */
  timeZone?: string;
  /** Event-to-video candidate window; defaults to 90 seconds. */
  matchWindowSeconds?: number;
  /** Defaults to <Vite root>/.data/output/cases. */
  outputRoot?: string;
  /** Internal token used by the Electron shell to validate export reveals. */
  desktopToken?: string;
  /** Private to the MyGo shell and its local child process. */
  mygoNativePlayerToken?: string;
  /** Separate private identity store for isolated local runtimes. */
  submissionProfilePath?: string;
  /** Private settings file supplied only by the production MyGo server. */
  amapSettingsPath?: string;
  plugins?: PluginRegistry;
  webSession?: string;
  submissionRequest?: typeof fetch;
}

export interface LocalToolStatus {
  available: boolean;
  version: string | null;
}

export interface LocalHealthResponse {
  ok: true;
  platform: NodeJS.Platform;
  database: { available: true };
  tools: {
    ffmpeg: LocalToolStatus;
    ffprobe: LocalToolStatus;
    exiftool: LocalToolStatus;
    ocr: LocalToolStatus;
  };
}

interface ScanRequestBody {
  directory?: unknown;
  root?: unknown;
  path?: unknown;
  timeOffsetSeconds?: unknown;
}

class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    statusCode: number,
    code: string,
    message: string,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.name = 'HttpError';
  }
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (response.headersSent || response.destroyed) return;
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function decodeRouteSegment(value: string, label: string): string {
  try {
    const decoded = decodeURIComponent(value);
    if (!decoded || decoded.length > 256 || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
      throw new Error('invalid');
    }
    return decoded;
  } catch {
    throw new HttpError(400, `invalid_${label}`, `${label} is malformed.`);
  }
}

function historyId(value: string, label: string): string {
  const decoded = decodeRouteSegment(value, label);
  if (!HISTORY_ID_PATTERN.test(decoded)) {
    throw new HttpError(400, `invalid_${label}`, `${label} is malformed.`);
  }
  return decoded;
}

/** Turn a filesystem/history error into an HTTP error without exposing paths. */
function historyRouteError(error: unknown, fallbackCode = 'history_not_found'): HttpError {
  if (error instanceof HttpError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/(?:不存在|not found|no such file|ENOENT|不可用|不可读取|未记录|失效)/iu.test(message)) {
    return new HttpError(404, fallbackCode, 'The requested history resource was not found.');
  }
  if (/变化|changed|stale/u.test(message)) {
    return new HttpError(409, 'history_source_changed', 'The historical source has changed.');
  }
  return new HttpError(500, 'history_unavailable', 'The local history resource is unavailable.');
}

function queryBoolean(value: string | null, label: string): boolean | undefined {
  if (value === null || value === '') return undefined;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new HttpError(400, `invalid_${label}`, `${label} must be true or false.`);
}

function queryInteger(value: string | null, label: string, maximum: number): number | undefined {
  if (value === null || value === '') return undefined;
  if (!/^\d+$/u.test(value)) throw new HttpError(400, `invalid_${label}`, `${label} must be a non-negative integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > maximum) throw new HttpError(400, `invalid_${label}`, `${label} is outside the supported range.`);
  return parsed;
}

function historyQueryFromUrl(url: URL, index: MediaIndex): HistoryListQuery {
  const dimension = url.searchParams.get('statisticsDimension');
  let caseIds: string[] | undefined;
  if (dimension) {
    const key = url.searchParams.get('statisticsKey') ?? '';
    const month = url.searchParams.get('statisticsMonth') ?? 'all';
    if (!['violation', 'road', 'plate', 'outcome', 'case'].includes(dimension) || !key || key.length > 250 || !validStatisticsMonth(month))
      throw new HttpError(400, 'invalid_statistics_filter', '统计筛选无效。');
    caseIds = statisticsCaseIds(index.statisticsRecords(), { dimension: dimension as StatisticsDimension, key, month });
  }
  const sort = url.searchParams.get('sort');
  const direction = url.searchParams.get('direction');
  if (sort && !['eventTime','plate','road','violationType'].includes(sort)) throw new HttpError(400,'invalid_sort','排序字段无效。');
  if (direction && !['asc','desc'].includes(direction)) throw new HttpError(400,'invalid_direction','排序方向无效。');
  const stage = url.searchParams.get('stage');
  if (stage && !(caseStates as readonly string[]).includes(stage)) throw new HttpError(400,'invalid_stage','案件状态无效。');
  const rawStatus = url.searchParams.get('status') ?? undefined;
  const allowedStatuses = new Set(['all', 'ignored', 'unreviewed', 'confirmed', 'awaiting_export', 'skipped', 'exported']);
  if (rawStatus !== undefined && !allowedStatuses.has(rawStatus)) {
    throw new HttpError(400, 'invalid_status', 'History status is invalid.');
  }
  const from = url.searchParams.get('from') ?? undefined;
  const to = url.searchParams.get('to') ?? undefined;
  const before = url.searchParams.get('before') ?? undefined;
  for (const [label, value] of [['from', from], ['to', to], ['before', before]] as const) {
    if (value !== undefined && (value.length > 100 || !Number.isFinite(Date.parse(value)))) {
      throw new HttpError(400, `invalid_${label}`, `${label} must be a valid date.`);
    }
  }
  const limit = queryInteger(url.searchParams.get('limit'), 'limit', 100);
  const offset = queryInteger(url.searchParams.get('offset'), 'offset', 10_000_000);
  const ignored = queryBoolean(url.searchParams.get('ignored'), 'ignored');
  const submitted = queryBoolean(url.searchParams.get('submitted'), 'submitted');
  return {
    ...(caseIds ? { caseIds } : {}),
    ...(sort ? {sort: sort as HistoryListQuery['sort']} : {}),
    ...(direction ? {direction: direction as HistoryListQuery['direction']} : {}),
    ...(stage ? { stage: stage as HistoryListQuery['stage'] } : {}),
    ...(url.searchParams.get('batchId') ? {batchId: url.searchParams.get('batchId')!} : {}),
    ...(url.searchParams.get('search') ? { search: url.searchParams.get('search')!.slice(0, 200) } : {}),
    ...(rawStatus ? { status: rawStatus as HistoryListQuery['status'] } : {}),
    ...(ignored === undefined ? {} : { ignored }),
    ...(submitted === undefined ? {} : { submitted }),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(before ? {before} : {}),
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
}

async function streamHistoryFile(
  request: IncomingMessage,
  response: ServerResponse,
  file: { path: string; mimeType: string; sizeBytes: number; mtimeMs: number },
): Promise<void> {
  const etag = `"history-${file.sizeBytes}-${Math.trunc(file.mtimeMs)}"`;
  const headers: Record<string, string | number> = {
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'Content-Length': file.sizeBytes,
    'Content-Type': file.mimeType,
    ETag: etag,
    'Last-Modified': new Date(file.mtimeMs).toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  };
  if (request.headers['if-none-match'] === etag) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  response.writeHead(200, headers);
  if (request.method?.toUpperCase() === 'HEAD') {
    response.end();
    return;
  }
  await new Promise<void>((resolvePromise, reject) => {
    const stream = previewStream(file);
    request.once('aborted', () => stream.destroy());
    stream.once('error', reject);
    stream.once('end', resolvePromise);
    stream.pipe(response);
  }).catch((error: unknown) => {
    if (!response.destroyed) response.destroy(error instanceof Error ? error : undefined);
  });
}

async function readJsonBody(request: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<unknown> {
  const declaredLength = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HttpError(413, 'body_too_large', 'Request body is too large.');
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) {
      throw new HttpError(413, 'body_too_large', 'Request body is too large.');
    }
    chunks.push(buffer);
  }

  if (bytes === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(
      400,
      'invalid_json',
      'Request body must be valid JSON.',
    );
  }
}

function recordBody(value: unknown): ScanRequestBody {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(
      400,
      'invalid_body',
      'Request body must be a JSON object.',
    );
  }
  return value as ScanRequestBody;
}

function scanFilesFromBody(body: Record<string, unknown>): string[] | undefined {
  if (body.files === undefined) return undefined;
  if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > 500) {
    throw new HttpError(400, 'invalid_files', '请选择 1 至 500 个有效媒体文件。');
  }
  const normalized: string[] = [];
  for (const item of body.files) {
    if (typeof item !== 'string' || !isAbsolute(item) || item.length > 4096 || item.includes('\0')) {
      throw new HttpError(400, 'invalid_files', '所选文件路径无效。');
    }
    normalized.push(item);
  }
  return normalized;
}

function scanRootFromBody(body: ScanRequestBody): string {
  const value = body.directory ?? body.root ?? body.path;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpError(
      400,
      'directory_required',
      'A non-empty directory string is required.',
    );
  }
  return value;
}

function timeOffsetFromBody(body: ScanRequestBody): number {
  if (body.timeOffsetSeconds === undefined) return 0;
  if (
    typeof body.timeOffsetSeconds !== 'number' ||
    !Number.isFinite(body.timeOffsetSeconds) ||
    Math.abs(body.timeOffsetSeconds) > 24 * 60 * 60
  ) {
    throw new HttpError(
      400,
      'invalid_time_offset',
      'timeOffsetSeconds must be a finite number within one day.',
    );
  }
  return body.timeOffsetSeconds;
}

function runTextCommand(
  executable: string,
  args: readonly string[],
  timeout = TOOL_CHECK_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      executable,
      [...args],
      { encoding: 'utf8', maxBuffer: 1024 * 1024, timeout, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolvePromise(stdout);
      },
    );
  });
}

function defaultOutputDirectory(): string {
  const portableProfile = process.env.ACCIDANT_MYGO_PROFILE;
  if (process.env.ACCIDANT_PORTABLE_DATA === '1' && portableProfile && isAbsolute(portableProfile)) {
    return resolve(portableProfile, 'exports');
  }
  return resolve(homedir(), 'Downloads', '行车举报素材');
}

async function pickDirectory(): Promise<string | null> {
  if (process.platform !== 'darwin') {
    throw new HttpError(
      501,
      'directory_picker_unavailable',
      'The native directory picker currently requires macOS.',
    );
  }

  const stdout = await runTextCommand(
    '/usr/bin/osascript',
    ['-e', DIRECTORY_PICKER_SCRIPT],
    0,
  );
  const selectedPath = stdout.replace(/[\r\n]+$/, '');
  if (selectedPath === DIRECTORY_PICKER_CANCELLED) return null;
  if (!selectedPath) {
    throw new Error('The native directory picker returned an empty path.');
  }
  return normalizeAbsolutePath(selectedPath);
}

async function checkTool(
  command: string,
  args: readonly string[],
): Promise<LocalToolStatus> {
  try {
    const output = await runTextCommand(command, args);
    const version = output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean);
    return { available: true, version: version ?? null };
  } catch {
    return { available: false, version: null };
  }
}

export async function checkOcr(
  scriptPath = resolve(process.cwd(), VISION_OCR_SCRIPT),
): Promise<LocalToolStatus> {
  const cacheable = scriptPath === resolve(process.cwd(), VISION_OCR_SCRIPT);
  if (
    cacheable &&
    ocrHealthCache?.scriptPath === scriptPath &&
    ocrHealthCache.expiresAt > Date.now()
  ) {
    return ocrHealthCache.status;
  }

  let status: LocalToolStatus;
  try {
    const scriptInfo = await lstat(scriptPath);
    if (!scriptInfo.isFile()) throw new Error('OCR script is not a file.');

    const swift = await checkTool('/usr/bin/swift', ['--version']);
    if (!swift.available) {
      status = swift;
    } else {
      // Import the same native frameworks used by vision-text-json.swift without
      // opening or processing a media file. This catches a missing Vision SDK,
      // which a plain Swift version check cannot detect.
      await runTextCommand('/usr/bin/swift', ['-e', VISION_OCR_PROBE], OCR_PROBE_TIMEOUT_MS);
      status = swift;
    }
  } catch {
    status = { available: false, version: null };
  }

  if (cacheable) {
    ocrHealthCache = {
      scriptPath,
      expiresAt: Date.now() + OCR_HEALTH_CACHE_MS,
      status,
    };
  }
  return status;
}

async function healthResponse(plugins?: PluginRegistry): Promise<LocalHealthResponse> {
  const ocrPromise = plugins
    ? (async (): Promise<LocalToolStatus> => {
        const activePlates = plugins.list().filter(
          entry => entry.status === 'active' && entry.manifest.provides.includes('plate.recognizer@1'),
        );
        if (!activePlates.length) return { available: false, version: null };
        const checks = await Promise.all(activePlates.map(entry => plugins.health(entry.id).catch(() => ({ ok: false, versionTag: undefined }))));
        const ok = checks.some(result => result.ok);
        const tag = checks.find(result => result.ok)?.versionTag ?? null;
        return { available: ok, version: tag };
      })()
    : checkOcr();
  const [ffmpeg, ffprobeRaw, exiftoolRaw, ocr] = await Promise.all([
    checkTool('ffmpeg', ['-version']),
    checkTool('ffprobe', ['-version']),
    process.env.EXIFTOOL_PATH
      ? checkTool(process.env.EXIFTOOL_PATH, ['-ver'])
      : Promise.resolve<LocalToolStatus>({ available: true, version: 'built-in-exif' }),
    ocrPromise,
  ]);
  const ffprobe = ffprobeRaw.available
    ? ffprobeRaw
    : { available: true, version: 'built-in-mp4' };
  const exiftool = exiftoolRaw;
  return {
    ok: true,
    platform: process.platform,
    database: { available: true },
    tools: { ffmpeg, ffprobe, exiftool, ocr },
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function exportInputFromBody(value: unknown): CaseExportInput {
  const body = recordBody(value) as Record<string, unknown>;
  if (typeof body.photoId !== 'string' || typeof body.videoId !== 'string') {
    throw new HttpError(400, 'media_ids_required', 'Photo and video identifiers are required.');
  }
  if (typeof body.eventTime !== 'string') {
    throw new HttpError(400, 'event_time_required', 'Event time is required.');
  }
  if (typeof body.eventOffsetSeconds !== 'number' || typeof body.videoDurationSeconds !== 'number') {
    throw new HttpError(400, 'event_timing_required', 'Event offset and video duration are required.');
  }
  let gps: CaseExportInput['gps'];
  if (body.gps !== undefined) {
    if (!body.gps || typeof body.gps !== 'object' || Array.isArray(body.gps)) {
      throw new HttpError(400, 'invalid_gps', 'GPS must be a coordinate object.');
    }
    const point = body.gps as Record<string, unknown>;
    if (
      typeof point.latitude !== 'number' || !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 ||
      typeof point.longitude !== 'number' || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180 ||
      (point.altitudeMeters !== undefined && (typeof point.altitudeMeters !== 'number' || !Number.isFinite(point.altitudeMeters)))
    ) {
      throw new HttpError(400, 'invalid_gps', 'GPS coordinates are invalid.');
    }
    gps = {
      latitude: point.latitude,
      longitude: point.longitude,
      ...(typeof point.altitudeMeters === 'number' ? { altitudeMeters: point.altitudeMeters } : {}),
    };
  }
  return {
    photoId: body.photoId,
    videoId: body.videoId,
    eventTime: body.eventTime,
    eventOffsetSeconds: body.eventOffsetSeconds,
    videoDurationSeconds: body.videoDurationSeconds,
    ...(gps ? { gps } : {}),
    gpsSource: optionalString(body.gpsSource),
    road: optionalString(body.road),
    direction: optionalString(body.direction),
    nearbyIntersection: optionalString(body.nearbyIntersection),
    plate: optionalString(body.plate),
    violationType: optionalString(body.violationType),
    violationCode: optionalString(body.violationCode),
    recognition:
      body.recognition && typeof body.recognition === 'object' && !Array.isArray(body.recognition)
        ? body.recognition
        : undefined,
  };
}

function parseSelectedAnalysisEvidence(value:unknown):import('../lib/review/evidence.ts').EvidenceSelection[] {
  if(!Array.isArray(value)||value.length!==3)throw new HttpError(400,'invalid_evidence','请确认三张证据图。');
  return value.map(f=>{
    if(!f||typeof f!=='object'||!['before','during','after'].includes(f.role)||typeof f.videoId!=='string'||typeof f.sourceFingerprint!=='string'||!Number.isFinite(f.offsetSeconds)||typeof f.manualConfirmed!=='boolean'||typeof f.plateReadable!=='boolean')throw new HttpError(400,'invalid_evidence','证据图内容无效。');
    return {role:f.role,videoId:f.videoId,sourceFingerprint:f.sourceFingerprint,offsetSeconds:f.offsetSeconds,manualConfirmed:f.manualConfirmed,plateReadable:f.plateReadable};
  });
}

async function analysisInputFromBody(value: unknown, index: MediaIndex, device?: SourceDevice): Promise<EventAnalysisInput> {
  const body = recordBody(value) as Record<string, unknown>;
  if (typeof body.photoId !== 'string' || typeof body.videoId !== 'string') {
    throw new HttpError(400, 'media_ids_required', 'Photo and video identifiers are required.');
  }
  const photo = index.getMediaById(body.photoId);
  const video = index.getMediaById(body.videoId);
  if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video') || !video || video.kind !== 'video') {
    throw new HttpError(404, 'media_not_found', 'Indexed photo or video was not found.');
  }
  if (typeof body.eventTime !== 'string' || Number.isNaN(new Date(body.eventTime).getTime())) {
    throw new HttpError(400, 'event_time_required', 'A valid event time is required.');
  }
  if (
    typeof body.eventOffsetSeconds !== 'number' || !Number.isFinite(body.eventOffsetSeconds) ||
    typeof body.videoDurationSeconds !== 'number' || !Number.isFinite(body.videoDurationSeconds)
  ) {
    throw new HttpError(400, 'event_timing_required', 'Event offset and video duration are required.');
  }
  let gps: EventAnalysisInput['gps'];
  if (body.gps && typeof body.gps === 'object' && !Array.isArray(body.gps)) {
    const point = body.gps as Record<string, unknown>;
    if (
      typeof point.latitude === 'number' && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
      typeof point.longitude === 'number' && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180
    ) {
      gps = {
        latitude: point.latitude,
        longitude: point.longitude,
        ...(typeof point.altitudeMeters === 'number' && Number.isFinite(point.altitudeMeters)
          ? { altitudeMeters: point.altitudeMeters }
          : {}),
      };
    }
  }
  if(photo.rootPath!==video.rootPath)throw new HttpError(400,'media_mismatch','照片与视频不属于同一目录。');
  const verified = await verifyVideo(video);
  const offset=(Date.parse(body.eventTime)-Date.parse(verified.startTime))/1000;
  if(offset<0||offset>=verified.durationSeconds)throw new HttpError(400,'event_outside_video','事件时间超出原片。');
  const contextVideos=await contextChain(video,verified,body.eventTime,index.listMediaByRoot(video.rootPath),verifyVideo,file=>index.fingerprint(file),device);
  return {
    contextVideos,
    sourceRoot: photo.rootPath,
    sourceDevice: device,
    metadataOnly:body.metadataOnly===true,
    plateConfirmed:body.plateConfirmed===true,
    evidence:body.evidence===undefined?undefined:parseSelectedAnalysisEvidence(body.evidence),
    photoPath: photo.path,
    videoPath: video.path,
    eventTime: body.eventTime,
    eventOffsetSeconds: offset,
    videoDurationSeconds: verified.durationSeconds,
    ...(gps ? { gps } : {}),
    targetPlate:typeof body.targetPlate==='string'?body.targetPlate.slice(0,20):undefined,
    enableAi: body.enableAi === true,
    aiMediaMode:body.aiMediaMode==='proxy'?'proxy':'frames',
  };
}

interface ByteRange {
  start: number;
  end: number;
}

function parseByteRange(header: string, size: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '') || size <= 0) return null;

  if (match[1] === '') {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null;
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }

  const start = Number(match[1]);
  const requestedEnd = match[2] === '' ? size - 1 : Number(match[2]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(requestedEnd) ||
    start < 0 ||
    requestedEnd < start ||
    start >= size
  ) {
    return null;
  }
  return { start, end: Math.min(requestedEnd, size - 1) };
}

async function streamIndexedMedia(
  request: IncomingMessage,
  response: ServerResponse,
  index: MediaIndex,
  opaqueId: string,
  sourceFingerprint: string | null,
): Promise<void> {
  if (!OPAQUE_ID_PATTERN.test(opaqueId)) {
    throw new HttpError(404, 'media_not_found', 'Indexed media was not found.');
  }
  const file = index.getMediaById(opaqueId);
  if (!file)
    throw new HttpError(404, 'media_not_found', 'Indexed media was not found.');

  let currentStat;
  let canonicalPath;
  try {
    [currentStat, canonicalPath] = await Promise.all([
      lstat(file.path),
      realpath(file.path),
    ]);
  } catch {
    throw new HttpError(
      404,
      'media_unavailable',
      'Indexed media is no longer available.',
    );
  }
  if (currentStat.isSymbolicLink() || !currentStat.isFile()) {
    throw new HttpError(
      404,
      'media_unavailable',
      'Indexed media is no longer a regular file.',
    );
  }
  if (normalizeAbsolutePath(canonicalPath) !== file.path) {
    throw new HttpError(
      403,
      'media_path_changed',
      'Indexed media path is no longer trusted.',
    );
  }
  if (sourceFingerprint !== null && (
    file.kind !== 'video' || sourceFingerprint !== index.fingerprint(file) ||
    currentStat.size !== file.size || Math.trunc(currentStat.mtimeMs) !== Math.trunc(file.mtimeMs)
  )) {
    throw new HttpError(409, 'video_changed', '源视频已变化，请重新扫描。');
  }

  const size = currentStat.size;
  const etag = `"${index.fingerprint({ id: file.id, size, mtimeMs: currentStat.mtimeMs })}"`;
  const baseHeaders: Record<string, string | number> = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'Content-Type': file.mimeType,
    ETag: etag,
    'Last-Modified': currentStat.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
  };

  const rangeHeader = request.headers.range;
  if (!rangeHeader && request.headers['if-none-match'] === etag) {
    response.writeHead(304, baseHeaders);
    response.end();
    return;
  }

  let range: ByteRange | undefined;
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, size);
    if (!parsed) {
      response.writeHead(416, {
        ...baseHeaders,
        'Content-Range': `bytes */${size}`,
        'Content-Length': 0,
      });
      response.end();
      return;
    }
    range = parsed;
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, size - 1);
  const contentLength = size === 0 ? 0 : end - start + 1;
  const headers = {
    ...baseHeaders,
    'Content-Length': contentLength,
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  };
  if (request.method?.toUpperCase() === 'HEAD' || size === 0) {
    response.writeHead(range ? 206 : 200, headers).end();
    return;
  }

  const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw new HttpError(404, 'media_unavailable', 'Indexed media is no longer available.'); });
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== currentStat.dev || opened.ino !== currentStat.ino ||
        opened.size !== size || opened.mtimeMs !== currentStat.mtimeMs || opened.ctimeMs !== currentStat.ctimeMs) {
      throw new HttpError(409, 'media_changed', 'Indexed media changed before playback.');
    }
    response.writeHead(range ? 206 : 200, headers);
    await pipeline(handle.createReadStream({ start, end }), response);
  } finally {
    await handle.close();
  }
}

function routePath(request: IncomingMessage): URL {
  try {
    return new URL(request.url ?? '/', 'http://localhost');
  } catch {
    throw new HttpError(400, 'invalid_url', 'Request URL is invalid.');
  }
}

function errorResponse(response: ServerResponse, error: unknown): void {
  if (error instanceof DesktopTestAccessError) {
    sendJson(response, 400, {error:{code:'test_directory_required',message:error.message}});
    return;
  }
  if (error instanceof ExportRangeEvidenceError) {
    sendJson(response, 422, {error:{code:'export_range_missing_evidence',message:error.message}});
    return;
  }
  if (error instanceof UploadQualityError) {
    sendJson(response, 422, {error:{code:"upload_quality_failed",message:error.message}});
    return;
  }
  if (error instanceof HttpError) {
    sendJson(response, error.statusCode, {
      error: { code: error.code, message: error.message },
    });
    return;
  }

  const rawErrorCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
  const errorCode =
    typeof rawErrorCode === 'string' || typeof rawErrorCode === 'number'
      ? String(rawErrorCode)
      : '';
  if (['ENOENT', 'ENOTDIR'].includes(errorCode)) {
    sendJson(response, 400, {
      error: {
        code: 'directory_not_found',
        message: 'Selected directory was not found.',
      },
    });
  } else if (['EACCES', 'EPERM'].includes(errorCode)) {
    sendJson(response, 403, {
      error: {
        code: 'directory_not_readable',
        message: 'Selected directory cannot be read.',
      },
    });
  } else {
    sendJson(response, 500, {
      error: {
        code: 'local_backend_error',
        message: 'Local media operation failed.',
      },
    });
  }
}

export interface LocalRouteHost {
  config: { root: string };
  middlewares: { use(handler: (request:IncomingMessage,response:ServerResponse,next:()=>void)=>void): unknown };
}

export function installRoutes(
  server: LocalRouteHost,
  index: MediaIndex,
  scanner: MediaScanner,
  options: LocalMediaPluginOptions,
): () => void {
  const {plugins} = options;
  const catalog = plugins ? new PluginCatalogService(plugins) : undefined;
  const selectMaterial = (snapshot: PluginSnapshot | undefined, caseId: string, requestedPlatformId?: string) => {
    if (index.getOfflineReferral(caseId)) {
      return snapshot?.providers('platform.material@1').find(plugin => plugin.capability.channel === 'offline');
    }
    if (requestedPlatformId === 'local-only') {
      return {ref: undefined, capability: neutralPlatformMaterial};
    }
    const providers = snapshot?.providers('platform.material@1').filter(plugin => plugin.capability.channel !== 'offline') ?? [];
    if (requestedPlatformId) {
      return providers.find(plugin => plugin.ref.id === requestedPlatformId);
    }
    const preferredId = plugins?.defaultBindings()['platform.material@1'];
    if (preferredId) {
      const preferred = providers.find(plugin => plugin.ref.id === preferredId);
      if (preferred) return preferred;
    }
    if (providers.length > 0) return providers[0];
    // When all online platform plugins are disabled/uninstalled, fall back to unbounded neutral local export
    // instead of applying Shenzhen Suishoupai's 150 MB limit.
    return snapshot ? {ref: undefined, capability: neutralPlatformMaterial} : undefined;
  };
  const unboundSourceCache = new WeakMap<PluginSnapshot, Map<string, SourceDevice | undefined>>();
  const sourceForCase = (snapshot: PluginSnapshot | undefined, caseId: string) => {
    const ref = plugins?.casePlugins(caseId).source;
    const photo = index.getMediaById(caseId);
    const cacheKey = photo?.rootPath || undefined;
    return resolveSourceForCase(snapshot, ref, () => {
      if (!photo) return [];
      return photo.rootPath ? [photo, ...index.listMediaByRoot(photo.rootPath)] : [photo];
    }, unboundSourceCache, cacheKey);
  };
  const historyEvent = (row: HistoryStorageRow) => plugins ? plugins.use(async snapshot =>
    reconstructHistoryEvent(index, row, await sourceForCase(snapshot, row.caseId))) : reconstructHistoryEvent(index, row);
  const amapSettings = process.env.ACCIDANT_DESKTOP_CHANNEL === 'production' && options.desktopToken && options.amapSettingsPath
    ? new LocalAmapSettingsStore(options.amapSettingsPath) : undefined;
  const amapKey = () => plugins
    ? (plugins.list().find(entry => entry.id === amapPluginId)?.configuredSecrets.includes(amapSecretSlot) ? 'configured' : undefined)
    : (amapSettings?.load() ?? process.env.AMAP_WEB_SERVICE_KEY);
  const legacyGeocode = (gps: EventAnalysisInput['gps']) => reverseGeocode(gps, gps ? amapKey() : undefined);
  const coordinator = (snapshot?: PluginSnapshot) => snapshot && new PlateRecognitionCoordinator(snapshot.providers('plate.recognizer@1'));
  const bindAnalysis = (caseId: string, value: {geo?: PluginRef[]; plate?: PluginRef[]; judgment?: PluginRef[]}) => {
    if (plugins && index.getHistoryCase(caseId)) plugins.bindCase(caseId, value);
  };
  for (const row of index.listExportJobs()) {
    if (!row.running) continue;
    const stage = '上次导出已中断，可重试此版本';
    const job = typeof row.requestId === 'string' && index.reviewExportRequest(row.requestId);
    if (job) {
      const interrupted = {...job, stage, status:'interrupted' as const};
      index.writeReviewExportJob(interrupted);
      observeReviewedExport(interrupted);
    }
    else index.saveExportJob(String(row.caseId), {...row, stage, status:'interrupted', running:false});
  }
  // Attribution is optional for older clients and may never fail the business write.
  function recordOutcome(name: string, eventId: string, usage: unknown, data: Partial<UsageEvent>) {
    recordUsageOutcome(name,eventId,parseUsageIdentity(usage),data);
  }
  const importControllers = new Map<string,AbortController>();
  const statistics = statisticsService(index);
  const importProgress = new Map<string,{discovered:number;photos:number;inserted:number;status:string}>();
  const exportProgress = new Map<string, {job:ReviewExportJob; completion:ReturnType<typeof exportCase>}>();
  const analysisProgress=new Map<string,{label:string;completed?:number;total?:number;startedAt:number;running:boolean}>();
  const manualArchives=new ManualArchiveQueue(index,undefined,observeManualArchive);

  function confirmedReview(caseId: string, revision?: number) {
    const review = index.getReview(caseId);
    if (!review || review.draft.status !== 'confirmed' || (revision !== undefined && revision !== review.revision) || index.getHistoryCase(caseId)?.ignored)
      throw new HttpError(409, 'review_required', '请保存并确认当前案件后再导出。');
    if (review.draft.sourceKey !== index.reviewSourceKey(caseId, review.draft.videoId, review.draft.timeOffsetSeconds))
      throw new HttpError(409, 'source_changed', '素材已经变化，请重新复核。');
    return review;
  }
  function startReviewedExport(review: ReviewRecord, requestId: string, background: boolean, optionsForJob: {
    usage?: unknown; retryOf?: string; onProgress?: (stage: string) => void;
  } = {}) {
    const caseId = review.eventId;
    if (exportProgress.has(caseId)) throw new HttpError(409, 'export_running', '这个案件正在生成，请等待当前任务完成。');
    const draft = review.draft;
    const lease = plugins?.capture();
    const material = selectMaterial(lease?.snapshot, caseId, draft.targetPlatformId);
    if (plugins && !material) {
      lease?.release();
      throw new HttpError(409, 'material_unavailable', draft.targetPlatformId
        ? `所选平台插件（${draft.targetPlatformId}）未启用或不可用，请切换目标平台或改为本地导出。`
        : '请启用目标平台插件或切换至线下交警反馈。');
    }
    const transport = material?.ref
      ? lease?.snapshot.providers('platform.transport@1').find(plugin => plugin.capability.materialId === material.ref.id)
      : undefined;
    const known = plugins?.casePlugins(caseId);
    const attributionSnapshot = material?.ref ? {...known, material: material.ref, ...(transport ? {transport: transport.ref} : {})} : known;
    const job: ReviewExportJob = {requestId, caseId, revision:review.revision, materialHash:contentFingerprint(draft),
      startedAt:Date.now(), background, stage:'准备生成', label:draft.fields.plate, status:'running',
      usage:parseUsageIdentity(optionsForJob.usage),retryOf:optionsForJob.retryOf,
      trigger:optionsForJob.onProgress?'automatic':'manual'};
    try {index.writeReviewExportJob(job);} catch (error) {lease?.release(); throw error;}
    observeReviewedExport(job);
    const completion = Promise.resolve().then(async () => {
      try {
        const exportSourcesForNarrow = (draft.exportRange?.sourceVideoIds ?? [])
          .map((id) => {
            const media = index.getMediaById(id);
            const dur = media ? (media.metadata as { durationMs?: number } | null)?.durationMs : undefined;
            return media && typeof dur === 'number' && Number.isFinite(dur) && dur > 0
              ? { id, durationSeconds: dur / 1000 }
              : null;
          })
          .filter((item): item is { id: string; durationSeconds: number } => Boolean(item));
        const narrowedExportRange =
          draft.exportRange && exportSourcesForNarrow.length === draft.exportRange.sourceVideoIds.length
            ? narrowExportRangeToUsedSources(
                draft.exportRange,
                exportSourcesForNarrow,
                [draft.videoId, ...(draft.evidence ?? []).map((frame) => frame.videoId)],
              )
            : draft.exportRange;
        const result = await exportCase(index, {photoId:caseId, ...draft.fields, videoId:draft.videoId, eventTime:draft.eventTime,
          originalPhotoTime:draft.originalPhotoTime, videoDurationSeconds:draft.videoDurationSeconds,
          eventOffsetSeconds:(Date.parse(draft.eventTime)-Date.parse(draft.videoStartTime))/1000, recognition:draft.analysis,
          evidence:draft.evidence, gps:resolveReviewedGps(draft.gps)??undefined, exportRange:narrowedExportRange, muteAudio:draft.muteAudio,
          uploadCodec:draft.uploadCodec, gpsSource:draft.gps?.source, gpsReview:draft.gps, gpsCandidates:draft.gpsCandidates,
          fieldSources:{dirty:draft.dirty,confirmationRevision:review.revision}}, {
          outputRoot:options.outputRoot ? resolve(server.config.root,options.outputRoot) : index.getPreference('outputDirectory')??defaultOutputDirectory(),
          device: await sourceForCase(lease?.snapshot, caseId), material: material?.capability, plugins: attributionSnapshot,
          timeZone:options.timeZone, onProgress:stage => {job.stage=stage; index.writeReviewExportJob(job); optionsForJob.onProgress?.(stage);}
        });
        const {plugins: frozen, ...durableResult} = result;
        const completed = {...job, status:'complete' as const, stage:'导出成功', exportId:result.caseId};
        index.writeReviewExportJob(completed, durableResult, frozen);
        if (frozen) {
          try {plugins?.bindCase(caseId, frozen);}
          catch { /* The durable export and its frozen metadata are already available. */ }
        }
        observeReviewedExport(completed);
        void recordTelemetry({name:'export_stages',eventId:caseId,sessionId:'local-server',stages:result.timingsMs}).catch(()=>{});
        return result;
      } catch (error) {
        const failed = {...job, status:'failed' as const, stage:error instanceof Error ? error.message : '导出失败'};
        index.writeReviewExportJob(failed);
        observeReviewedExport(failed);
        throw error;
      } finally { lease?.release(); exportProgress.delete(caseId); }
    });
    exportProgress.set(caseId, {job, completion});
    return {job, completion};
  }
  const transportCapture = plugins
    ? createTransportCapture({
        capture: () => {
          const { snapshot, release } = plugins.capture();
          return {
            transports: snapshot.providers('platform.transport@1'),
            materials: snapshot.providers('platform.material@1'),
            release,
          };
        },
        defaultMaterialId: () => plugins.defaultBindings()['platform.material@1'],
        taskTransportId: (jobId) => plugins.submissionPlugins(jobId)?.transport?.id,
        exportSnapshot: (caseId, exportId) => {
          const stored = index.getHistoryCase(caseId)?.summary?._plugins as
            | (CasePlugins & { exportId?: string })
            | undefined;
          if (!stored?.exportId) return undefined;
          if (stored.exportId !== exportId) return 'unknown';
          if (!stored.transport && !stored.material) return undefined;
          return {
            transportId: stored.transport?.id,
            materialId: stored.material?.id,
          };
        },
        recordJob: (job, material, transport) => {
          const row = index.getHistoryCase(job.caseId);
          const stored = row?.summary?._plugins as { exportId?: string } | undefined;
          const frozen = stored?.exportId === job.exportId ? stored : plugins.casePlugins(job.caseId);
          plugins.bindSubmission(job.id, { ...frozen, material, transport });
        },
      })
    : undefined;
  const submissions=new SubmissionQueue(index,localSubmissionAdapter(index,async(caseId,onProgress)=>{
    const review = confirmedReview(caseId);
    const active = exportProgress.get(caseId);
    if (active?.job.revision === review.revision) {
      onProgress(2, active.job.stage);
      return (await active.completion).caseId;
    }
    const {completion} = startReviewedExport(review, randomUUID(), false, {onProgress:stage => onProgress(2,stage)});
    return (await completion).caseId;
  }),options.submissionRequest ?? fetch,new LocalSubmissionProfileStore(options.submissionProfilePath),
    options.desktopToken ? sendScheduledSubmissionNotice : undefined, observeSubmission,
    transportCapture ? (request) => transportCapture.capture(request) : undefined);
  let storageMaintenance = false;
  let transferProgress: (TransferProgress & {kind:'export'|'archive'; running:boolean}) | null = null;
  const storageIdle = () => !hasActiveArchiveOperations() && !index.listExportJobs().some(job => job.running) &&
    !index.listAutomaticSubmissions().some(job => !['succeeded','failed','expired','cancelled'].includes(job.state) || ['queued','archiving'].includes(job.archive?.state ?? '')) &&
    !manualArchives.list().some(job => ['queued','archiving'].includes(job.archive.state));
  const cleanExpired = () => {
    if (storageMaintenance || !storageIdle()) return;
    storageMaintenance = true;
    void (async () => { await cleanupExpiredExports(index); await cleanupExpiredArchives(index); })()
      .catch(error => console.error('材料清理失败', error)).finally(() => { storageMaintenance = false; });
  };
  const cleanupTimer = setInterval(cleanExpired, 60 * 60 * 1000);
  cleanupTimer.unref();
  const firstCleanupTimer = setTimeout(cleanExpired, 30_000);
  firstCleanupTimer.unref();
  let customCredentialProfilesRoot: string | undefined;
  const activeTransportOnboarding = () => {
    if (!plugins) return null;
    const { snapshot, release } = plugins.capture();
    try {
      const entry = loginEntry(
        snapshot.providers('platform.transport@1'),
        plugins.defaultBindings()['platform.material@1'],
      );
      if (!entry) return null;
      return {
        pluginId: entry.ref.id,
        displayName: entry.capability.displayName ?? entry.ref.name,
        supportsLocalRead: Boolean(entry.capability.readLocalToken),
        supportsClearLocal: Boolean(entry.capability.clearLocalToken),
        onboarding: entry.capability.onboarding ?? null,
      };
    } finally {
      release();
    }
  };
  const submissionTransportTargets = (): Record<string, SubmissionTransportTarget> => {
    if (!transportCapture) return {};
    const authJobs = submissions.list().filter(job => job.state === 'auth_required');
    if (!authJobs.length) return {};
    return Object.fromEntries(authJobs.map(job => [
      job.id,
      transportCapture.target({
        jobId: job.id,
        caseId: job.caseId,
        exportId: job.exportId,
        reconciles: job.reconciles,
        materialId: index.getReview(job.caseId)?.draft.targetPlatformId,
      }),
    ]));
  };
  const readLocalTransportRecord = async (
    profilesRootOverride?: string,
    expectedProvider?: string,
  ): Promise<LocalTokenReadResult & { providerId: string }> => {
    if (!plugins) throw new Error('尚未加载插件服务，请手动输入登录态。');
    const targetRoot = profilesRootOverride ?? customCredentialProfilesRoot;
    if (targetRoot) await assertDesktopTestPath(targetRoot);
    const { snapshot, release } = plugins.capture();
    let providerId: string;
    let rec: LocalTokenReadResult;
    try {
      const selected = localReadEntry(
        snapshot.providers('platform.transport@1'),
        plugins.defaultBindings()['platform.material@1'],
        expectedProvider,
      );
      if ('error' in selected) {
        if (selected.error === 'switched') {
          throw new HttpError(409, 'transport_switched', PROVIDER_SWITCHED_DURING_CHECK_MESSAGE);
        }
        throw new Error('当前提交插件不支持自动读取本机登录态，请手动输入。');
      }
      providerId = selected.entry.ref.id;
      try {
        rec = await selected.entry.capability.readLocalToken!(targetRoot ? { profilesRoot: targetRoot } : undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : '读取本机登录态失败。';
        if (/PermissionError|denied access/iu.test(message)) {
          throw new HttpError(403, 'wechat_access_denied', message);
        }
        throw error;
      }
    } finally {
      release();
    }
    const verify = plugins.capture();
    try {
      const current = loginEntry(
        verify.snapshot.providers('platform.transport@1'),
        plugins.defaultBindings()['platform.material@1'],
      );
      if (current?.ref.id !== providerId) {
        throw new HttpError(409, 'transport_switched', PROVIDER_SWITCHED_DURING_CHECK_MESSAGE);
      }
    } finally {
      verify.release();
    }
    if (profilesRootOverride) customCredentialProfilesRoot = profilesRootOverride;
    return { ...rec, providerId };
  };
  const readLocalTransportToken = async (expectedProvider?: string): Promise<string> => {
    const rec = await readLocalTransportRecord(undefined, expectedProvider);
    if (rec.status !== 'found' || !rec.token) {
      throw new Error(rec.message || (rec.status === 'deleted' ? '本机登录态已被清除，请重新登录后读取。' : '尚未检测到本机登录态。'));
    }
    return rec.token;
  };
  const refreshSubmissionToken = async (profilesRootOverride?: string): Promise<{code:string;message:string} | null> => {
    try {
      const rec = await readLocalTransportRecord(profilesRootOverride);
      if (rec.status !== 'found' || (!rec.token && !rec.candidates?.length)) {
        submissions.discardLocalToken();
        return { code: 'submission_error', message: rec.message || (rec.status === 'deleted' ? '本机登录态已被清除，请重新登录后读取。' : '尚未检测到本机登录态。') };
      }
      const verified = await verifyLocalTokenCandidates(rec, (token, userInfo) =>
        submissions.checkLocalToken(token, userInfo, rec.providerId),
      );
      if (!verified) {
        submissions.discardLocalToken();
        return { code: 'submission_error', message: rec.message || '尚未检测到本机登录态。' };
      }
      return verified.check.status === 'valid' ? null : { code: 'session_invalid', message: verified.check.message };
    } catch (error) {
      submissions.discardLocalToken();
      return {
        code: error instanceof HttpError ? error.code : 'submission_error',
        message: error instanceof Error ? error.message : '无法读取本机登录态。',
      };
    }
  };
  let monitorProvider: string | undefined;
  const tokenMonitor = new LocalTokenMonitor(
    async () => {
      try {
        const rec = await readLocalTransportRecord();
        if (rec.status !== 'found' || !rec.token) return [];
        monitorProvider = rec.providerId;
        return [{ token: rec.token, sequence: Date.now(), profile: 'active' }];
      } catch {
        monitorProvider = undefined;
        return [];
      }
    },
    token => submissions.checkLocalToken(token, undefined, monitorProvider),
  );
  if (!isDesktopTest()) {
    submissions.startReviewSync({
      readLocalToken: expected => readLocalTransportToken(expected),
      canSync: () => !storageMaintenance && submissions.transportAvailable(),
      onPass:result=>recordUsageOutcome('service_result','desktop',undefined,{
        feature:'submission',action:'remote_sync',trigger:'automatic',...result,
      }),
    });
  }
  server.middlewares.use((request, response, next) => {
    let url: URL;
    try {
      url = routePath(request);
    } catch (error) {
      errorResponse(response, error);
      return;
    }

    const method = request.method?.toUpperCase() ?? 'GET';
    const observation = observeLocalService(method,url.pathname,response);
    const path = url.pathname;
    const pluginBusinessOperation = /^\/api\/local\/(imports\/probe|scan|location(?:\/.*)?|plate-region|recognize-plate-range|analyze-event|submission-queue(?:\/.*)?)$/u.test(path);
    if (plugins && method !== 'GET' && method !== 'HEAD' && pluginBusinessOperation &&
      (!options.webSession || !request.headers.cookie?.split(';').some(cookie => cookie.trim() === `mygo_web_session=${options.webSession}`))) {
      sendJson(response, 403, {error: {code:'mygo_session_required', message:'请在当前证据台桌面窗口操作。'}});
      return;
    }
    if (path === '/api/local/desktop/mygo-native-source') {
      const token = options.mygoNativePlayerToken;
      const supplied = request.headers['x-accidant-mygo-native-token'];
      const suppliedBytes = typeof supplied === 'string' ? Buffer.from(supplied) : Buffer.alloc(0);
      if (!token || method !== 'POST' || url.search ||
          request.headers.origin !== undefined || request.headers['sec-fetch-site'] !== undefined ||
          suppliedBytes.length !== Buffer.byteLength(token) || !timingSafeEqual(suppliedBytes, Buffer.from(token))) {
        sendJson(response, 404, { error: { code: 'not_found', message: 'Not found.' } });
        return;
      }
      void (async () => {
        const body = recordBody(await readJsonBody(request, 1024)) as Record<string, unknown>;
        const { videoId, fingerprint } = body;
        if (Object.keys(body).length !== 2 || typeof videoId !== 'string' || !OPAQUE_ID_PATTERN.test(videoId) ||
            typeof fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{43}$/u.test(fingerprint)) {
          throw new HttpError(400, 'invalid_native_source', '请选择有效原片。');
        }
        const file = index.getMediaById(videoId);
        if (!file || file.kind !== 'video') throw new HttpError(404, 'video_missing', '找不到源视频。');
        if (index.fingerprint(file) !== fingerprint) throw new HttpError(409, 'video_changed', '源视频已变化，请重新扫描。');
        await assertDesktopTestPath(file.path);
        const info = await lstat(file.path, { bigint: true });
        await verifyVideo(file);
        const current = await lstat(file.path, { bigint: true });
        const indexed = index.getMediaById(file.id);
        if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino ||
            current.ctimeNs !== info.ctimeNs || current.mtimeNs !== info.mtimeNs || current.size !== info.size ||
            indexed?.kind !== 'video' || indexed.path !== file.path || index.fingerprint(indexed) !== fingerprint) {
          throw new HttpError(409, 'video_changed', '源视频已变化，请重新扫描。');
        }
        return {
          path: file.path, device: String(info.dev), inode: String(info.ino),
          size: String(info.size), modified: String(info.mtimeNs), changed: String(info.ctimeNs),
        };
      })().then(payload => sendJson(response, 200, payload), error => {
        if (error instanceof HttpError || error instanceof DesktopTestAccessError) {
          errorResponse(response, error);
        } else {
          sendJson(response, 409, { error: { code: 'video_changed', message: '原片不可用，请重新扫描。' } });
        }
      });
      return;
    }
    if (url.pathname === '/api/local/desktop/amap-settings') {
      if (!amapSettings || request.headers['x-accidant-desktop-token'] !== options.desktopToken || (method !== 'GET' && method !== 'PUT')) {
        sendJson(response, 404, { error: { code: 'not_found', message: 'Not found.' } });
        return;
      }
      if (method === 'GET') {
        sendJson(response, 200, { configured: Boolean(amapKey()) });
        return;
      }
      void (async () => {
        const body = recordBody(await readJsonBody(request, 4096)) as { key?: unknown };
        const key = normalizeAmapKey(body.key);
        if (!key) throw new HttpError(400, 'invalid_amap_key', '请输入有效的高德 Web 服务 API Key。');
        if (plugins) await plugins.saveSecrets(amapPluginId, {[amapSecretSlot]: key});
        else amapSettings.save(key);
      })().then(
        () => sendJson(response, 200, { configured: true }),
        error => {
          if (error instanceof HttpError) errorResponse(response, error);
          else sendJson(response, 500, { error: { code: 'amap_settings_failed', message: '无法保存高德地图设置。' } });
        },
      );
      return;
    }
    if (plugins && (path === '/api/local/plugins' || path.startsWith('/api/local/plugins/'))) {
      void (async () => {
        const path = url.pathname;
        const list = () => ({
          plugins: plugins.list(),
          remoteMarket: true,
          transportAvailable: submissions.transportAvailable(),
          defaults: plugins.defaultBindings(),
          ...(catalog ? {catalogSummary: catalog.query()} : {}),
        });
        if (path === '/api/local/plugins' && method === 'GET') return list();
        if (!options.desktopToken || request.headers['x-accidant-desktop-token'] !== options.desktopToken)
          throw new HttpError(403, 'plugin_action_required', '请通过 MyGo 窗口执行此操作。');
        if (catalog && path === '/api/local/plugins/catalog' && method === 'GET') {
          return catalog.query({
            q: url.searchParams.get('q') ?? undefined,
            point: url.searchParams.get('point') ?? undefined,
            sourceId: url.searchParams.get('source') ?? undefined,
          });
        }
        if (catalog && path === '/api/local/plugins/sources' && method === 'GET') {
          return {sources: catalog.sources()};
        }
        if (catalog && path.startsWith('/api/local/plugins/sources/') && method === 'DELETE') {
          const sourceId = decodeURIComponent(path.slice('/api/local/plugins/sources/'.length));
          return {sources: catalog.removeSource(sourceId)};
        }
        const rawBody = method === 'DELETE' ? {} : await readJsonBody(request);
        const body = recordBody(rawBody) as Record<string, unknown>;
        if (path === '/api/local/plugins/install' && method === 'POST') {
          if (typeof body.path !== 'string') throw new HttpError(400, 'invalid_plugin_path', '请选择插件目录或 ZIP。');
          if (body.contentHash === undefined) return {preview: await plugins.preview(body.path)};
          await plugins.install(body.path, body.contentHash);
        } else if (path === '/api/local/plugins/order' && method === 'PUT') {
          await plugins.order(body.point as DesktopExtensionPoint, body.ids);
        } else if (path === '/api/local/plugins/default' && method === 'PUT') {
          if (typeof body.point !== 'string' || (body.pluginId !== null && typeof body.pluginId !== 'string'))
            throw new HttpError(400, 'invalid_plugin_default', '默认插件参数无效。');
          await plugins.selectDefault(body.point as DesktopExtensionPoint, body.pluginId);
        } else if (catalog && path === '/api/local/plugins/catalog/refresh' && method === 'POST') {
          return await catalog.refresh(typeof body.sourceId === 'string' ? body.sourceId : undefined);
        } else if (catalog && path === '/api/local/plugins/catalog/preview' && method === 'POST') {
          if (typeof body.sourceId !== 'string' || typeof body.pluginId !== 'string')
            throw new HttpError(400, 'invalid_catalog_preview', '请选择有效的在线插件。');
          return {preview: await catalog.previewRemote({
            sourceId: body.sourceId,
            pluginId: body.pluginId,
            version: typeof body.version === 'string' ? body.version : undefined,
          })};
        } else if (catalog && path === '/api/local/plugins/catalog/install' && method === 'POST') {
          if (typeof body.sourceId !== 'string' || typeof body.pluginId !== 'string' || typeof body.expectedContentHash !== 'string')
            throw new HttpError(400, 'invalid_catalog_install', '在线插件安装参数无效。');
          await catalog.installRemote({
            sourceId: body.sourceId,
            pluginId: body.pluginId,
            version: typeof body.version === 'string' ? body.version : undefined,
            expectedContentHash: body.expectedContentHash,
          });
        } else if (catalog && path === '/api/local/plugins/catalog/license/activate' && method === 'POST') {
          if (typeof body.sourceId !== 'string' || typeof body.pluginId !== 'string' || typeof body.code !== 'string')
            throw new HttpError(400, 'invalid_license_activate', '请输入完整的激活码与插件信息。');
          await catalog.activateLicense({ sourceId: body.sourceId, pluginId: body.pluginId, code: body.code });
        } else if (catalog && path === '/api/local/plugins/catalog/license/verify' && method === 'POST') {
          if (typeof body.pluginId !== 'string') throw new HttpError(400, 'invalid_license_verify', '缺少插件标识。');
          await catalog.verifyLicense({
            sourceId: typeof body.sourceId === 'string' ? body.sourceId : undefined,
            pluginId: body.pluginId,
          });
        } else if (catalog && path === '/api/local/plugins/catalog/license/clear' && method === 'POST') {
          if (typeof body.pluginId !== 'string') throw new HttpError(400, 'invalid_license_clear', '缺少插件标识。');
          await catalog.clearLicense(body.pluginId);
        } else if (catalog && path === '/api/local/plugins/catalog/apply' && method === 'POST') {
          if (typeof body.sourceId !== 'string' || typeof body.pluginId !== 'string' || typeof body.contact !== 'string' || typeof body.purpose !== 'string')
            throw new HttpError(400, 'invalid_application', '请填写联系方式与用途说明。');
          return await catalog.submitApplication({
            sourceId: body.sourceId,
            pluginId: body.pluginId,
            contact: body.contact,
            purpose: body.purpose,
          });
        } else if (catalog && path === '/api/local/plugins/sources' && method === 'POST') {
          return {sources: catalog.upsertSource(body)};
        } else if (catalog && path.startsWith('/api/local/plugins/sources/') && method === 'PUT') {
          const sourceId = decodeURIComponent(path.slice('/api/local/plugins/sources/'.length));
          return {sources: catalog.upsertSource({...body, id: sourceId})};
        } else {
          const match = /^\/api\/local\/plugins\/([^/]+)\/(state|test|rollback)$/u.exec(path);
          if (!match || !ID_PATTERN.test(match[1])) throw new HttpError(404, 'not_found', '找不到插件接口。');
          const [, id, command] = match;
          if (command === 'test' && method === 'POST') return {health: await plugins.health(id, body)};
          if (command === 'rollback' && method === 'POST') await plugins.rollback(id);
          else if (command === 'state' && method === 'PUT') await plugins.update(id, body);
          else if (command === 'state' && method === 'DELETE') await plugins.uninstall(id);
          else throw new HttpError(405, 'method_not_allowed', '插件操作不受支持。');
        }
        submissions.transportChanged();
        return list();
      })().then(payload => sendJson(response, 200, payload), error => errorResponse(response, error instanceof HttpError ? error :
        new HttpError(400, 'plugin_action_failed', error instanceof Error && !('code' in error) ? error.message : '无法读取或更新本地插件包。')));
      return;
    }
    if (url.pathname === '/api/local/imports/probe' && method === 'POST') {
      void readJsonBody(request).then(async value => {
        const raw = recordBody(value) as Record<string, unknown>;
        const files = scanFilesFromBody(raw);
        const root = files ? commonDirectoryForFiles(files) : scanRootFromBody(raw);
        await assertDesktopTestPath(root);
        const probeStats = await quickProbeMediaStats(root, files);
        if (!plugins) {
          return {
            source: { id: 'legacy', version: '1.0.0', contentHash: 'legacy', name: '内置读取' },
            choices: [],
            anchor: { id: photoAnchorId, version: '1.0.0', contentHash: 'legacy', name: '拍照锚点' },
            anchorChoices: [],
            ...probeStats,
          };
        }
        return plugins.use(async snapshot => {
          const { source, choices } = await sourceCandidates(snapshot, root);
          const requestedAnchor = typeof raw.anchorPluginId === 'string' ? raw.anchorPluginId : undefined;
          const { anchor, choices: anchorChoices } = selectAnchorProvider(
            snapshot,
            plugins.defaultBindings()['event.anchor@1'],
            requestedAnchor,
            Boolean(files),
          );
          return {
            source: source.ref,
            choices,
            anchor: anchor?.ref ?? null,
            anchorChoices,
            ...probeStats,
          };
        });
      }).then(value => sendJson(response, 200, value), error => errorResponse(response, error instanceof HttpError ? error :
        new HttpError(400, 'invalid_source', '无法识别此素材目录。')));
      return;
    }
    if (url.pathname === '/api/local/storage-progress' && method === 'GET') { sendJson(response,200,transferProgress); return; }
    // Review saves only update SQLite. The migration commits paths from the
    // latest review inside its own transaction, so drafts can keep saving
    // while files are copied, verified, or cleaned up.
    const reviewSave = method === 'PUT' && /^\/api\/local\/reviews\/[a-zA-Z0-9_-]{16,128}$/u.test(url.pathname);
    const sourceAnalysis = method === 'POST' && [
      '/api/local/analyze-event', '/api/local/recognize-plate-range',
      '/api/local/plate-region', '/api/local/frame-timeline', '/api/local/export-range-info',
    ].includes(url.pathname);
    const historyCommand = method === 'POST' && /^\/api\/local\/history\/[^/]+\/command$/u.test(url.pathname);
    if (storageMaintenance && !['GET','HEAD'].includes(method) && !reviewSave && !sourceAnalysis && !historyCommand) {
      observation?.update({outcome:'blocked',reason:'busy'});
      sendJson(response,409,{error:{code:'storage_busy',message:'正在迁移或清理导出材料，请稍后重试。'}});
      return;
    }
    if(url.pathname.startsWith('/api/local/submission-queue')) {
      if(request.headers.origin && request.headers.origin!==`http://${request.headers.host}`){sendJson(response,403,{error:{message:'不允许跨站提交请求。'}});return;}
      void(async()=>{
        const path=url.pathname;
        if(path==='/api/local/submission-queue'&&method==='GET')return {jobs:submissions.list(),archiveJobs:manualArchives.list(),archiveProgressDismissals:manualArchives.progressDismissals(),auth:submissions.auth(),transportAvailable:submissions.transportAvailable(),transportOnboarding:activeTransportOnboarding(),transportTargets:submissionTransportTargets(),tokenWatch:tokenMonitor.status()};
        if(path==='/api/local/submission-queue/session'&&method==='DELETE'){submissions.clearSession();return {ok:true};}
        if(method!=='POST')throw new HttpError(405,'method_not_allowed','不支持的操作。');
        const body=recordBody(await readJsonBody(request)) as Record<string,unknown>;
        observation?.update({},body.usage);
        if (storageMaintenance) throw new HttpError(409,'storage_busy','正在迁移或清理导出材料，请稍后重试。');
        if (!submissions.transportAvailable() && path.startsWith('/api/local/submission-queue/session') && !path.endsWith('/token/view') && !path.endsWith('/watch/stop'))
          throw new HttpError(409, 'transport_unavailable', '平台提交插件已停用。');
        if(path==='/api/local/submission-queue/session/token/view'){
          if(request.headers['x-accidant-token-view']!=='1')throw new HttpError(403,'explicit_token_view_required','请从客户端的“查看 token”入口读取。');
          return {tokenView:await viewSubmissionToken(body.source,()=>submissions.tokenForDisplay(),readLocalTransportToken)};
        }
        if(path==='/api/local/submission-queue/session/watch/start')return {tokenWatch:await tokenMonitor.start()};
        if(path==='/api/local/submission-queue/session/watch/stop')return {tokenWatch:tokenMonitor.stop()};
        if(path==='/api/local/submission-queue/session/local-clear'){
          if (!plugins) throw new HttpError(409, 'transport_unavailable', '未安装提交插件。');
          const { snapshot, release } = plugins.capture();
          let result: { removed: number };
          try {
            const entry = loginEntry(
              snapshot.providers('platform.transport@1'),
              plugins.defaultBindings()['platform.material@1'],
            );
            if (!entry?.capability.clearLocalToken) throw new HttpError(409, 'transport_unsupported', '当前提交插件不支持清理本机登录态。');
            result = await entry.capability.clearLocalToken(customCredentialProfilesRoot ? { profilesRoot: customCredentialProfilesRoot } : undefined);
          } finally { release(); }
          tokenMonitor.stop();
          submissions.pauseForTokenRefresh();
          return {...result,tokenWatch:await tokenMonitor.start()};
        }
        if(path==='/api/local/submission-queue/session/check'){
          // A manual check must validate exactly what was entered, never a
          // cached or automatically discovered token from another source.
          return {check:await submissions.checkSession(body.session,body.token,'manual')};
        }
        if(path==='/api/local/submission-queue/session/local-check'){
          const requestedRoot=typeof body.profilesRoot==='string'&&body.profilesRoot.trim()?body.profilesRoot.trim():undefined;
          if(body.resetProfilesRoot===true&&!requestedRoot){
            customCredentialProfilesRoot=undefined;
          }
          try {
            const rec=await readLocalTransportRecord(requestedRoot);
            const verified=rec.status==='found'
              ? await verifyLocalTokenCandidates(rec,(token,userInfo)=>submissions.checkLocalToken(token,userInfo,rec.providerId))
              : null;
            if(rec.status!=='found'||!verified){
              submissions.discardLocalToken();
              const auth=submissions.auth();
              return {
                check:{
                  status:'missing' as const,
                  message:rec.message||(rec.status==='deleted'?'本机登录态已被清除，请按第 1 步操作后重新读取。':'尚未检测到本机登录态，请先完成第 1 步操作后再试。'),
                  checkedAt:new Date().toISOString(),
                  profileReady:auth.profileReady,
                  autoProfileReady:false,
                  profilePreview:auth.profilePreview,
                },
                sourcePath:rec.sourcePath??null,
                logs:rec.logs??[],
                profilesRoot:customCredentialProfilesRoot??null,
              };
            }
            const { check, matchedCandidate } = verified;
            let saved=false;
            if(body.autoSave===true&&check.status==='valid'&&(check.autoProfileReady||check.profileReady)){
              await submissions.updateToken(undefined,{useDiscoveredProfile:true});
              saved=true;
            }
            return {
              check,
              saved,
              sourcePath:matchedCandidate.sourcePath??rec.sourcePath??null,
              logs:rec.logs??[],
              profilesRoot:customCredentialProfilesRoot??null,
            };
          } catch(error){submissions.discardLocalToken();throw error;}
        }
        if(path==='/api/local/submission-queue/session/token'){
          const requestedRoot=typeof body.profilesRoot==='string'&&body.profilesRoot.trim()?body.profilesRoot.trim():undefined;
          if(body.token===undefined){const problem=await refreshSubmissionToken(requestedRoot);if(problem)throw new HttpError(400,problem.code,problem.message);}
          return {ok:true,check:await submissions.updateToken(body.token,{useDiscoveredProfile:body.useDiscoveredProfile===true})};
        }
        if(path==='/api/local/submission-queue/session'){
          const useLocal=body.useLocalToken===true;
          if(useLocal&&body.token!==undefined)throw Error('请选择一种登录态更新方式。');
          const localReadError=useLocal?await refreshSubmissionToken():null;
          const check=await submissions.checkSession(body.session,body.token,useLocal?'local':'manual');
          if(check.status!=='valid'){
            submissions.saveProfile(body.session);
            return {ok:false,profileSaved:true,check,localReadProblem:localReadError?.message??null,localReadError};
          }
          submissions.setSession(body.session,body.token,useLocal,useLocal?'preferred':'manual',check.providerId);
          return {ok:true,check};
        }
        if (path==='/api/local/submission-queue/archive/preview') {
          const archivePreview = manualArchives.preview(body.targets as ManualArchiveTarget[]);
          observation?.update({count:archivePreview.length});
          return {archivePreview};
        }
        if(path==='/api/local/submission-queue/archive/dismiss-progress')return {archiveProgressDismissals:manualArchives.dismissProgress(body.batchId,body.revision)};
        if (path==='/api/local/submission-queue/archive') {
          const archiveJobs = manualArchives.enqueue(body.targets as ManualArchiveTarget[],body.confirmed===true,parseUsageIdentity(body.usage));
          observation?.update({count:archiveJobs.length,trigger:'manual'});
          return {archiveJobs};
        }
        const archiveAction=/^\/api\/local\/submission-queue\/archive\/([a-zA-Z0-9-]+)\/action$/.exec(path);
        if (archiveAction) {
          const archiveJob = manualArchives.action(archiveAction[1],String(body.action));
          observation?.update({eventId:archiveJob.caseId,commandId:archiveJob.id,taskState:archiveJob.archive.state,
            action:body.action==='retry'?'retry':'change'});
          return {archiveJob};
        }
        if(path==='/api/local/submission-queue/preview')return {preview:submissions.preview(body.caseIds,body.reviewedExportId)};
        if(path==='/api/local/submission-queue') {
          const jobs = submissions.enqueue(body.caseIds as string[],body.action as 'submit'|'sync',body.carType,body.categoryOverrides,body.descriptionOverrides,body.scheduledAt,parseUsageIdentity(body.usage),body.reviewedExportId);
          observation?.update({action: body.action === 'sync' ? 'sync' : 'queue',count:jobs.length,
            trigger:body.scheduledAt ? 'scheduled' : 'manual'});
          return {jobs};
        }
        const match=/^\/api\/local\/submission-queue\/([a-zA-Z0-9-]+)\/action$/.exec(path);
        if(match){
          const action = body.action as 'retry'|'cancel'|'sync'|'archive'|'keep_materials'|'confirm_unsubmitted';
          const job = submissions.action(match[1],action,body.remoteId as string | undefined,parseUsageIdentity(body.usage));
          observation?.update({eventId:job.caseId,action:body.remoteId && action==='sync'?'match':action,
            ...(action==='archive'||action==='keep_materials'?{feature:'archive'}:{}),
            commandId:job.id,relatedCommandId:job.reconciles});
          return {job};
        }
        throw new HttpError(404,'not_found','任务接口不存在。');
      })().then(payload=>{
        if ('check' in payload && payload.check) {
          const status = payload.check.status;
          observation?.update({taskState:status,outcome:status==='valid'?'success':'blocked',
            ...(status!=='valid' ? {reason:status==='expired'?'auth':status==='missing'?'missing':'unavailable'} : {})});
        }
        sendJson(response,200,payload);
      },error=>{
        const errObj = error && typeof error === 'object' ? (error as { code?: unknown }) : null;
        const rawCode = typeof errObj?.code === 'string' && errObj.code ? errObj.code : undefined;
        const message = error instanceof Error ? error.message : '提交操作失败';
        const code = rawCode === 'EACCES' || rawCode === 'EPERM' || (!rawCode && /完全磁盘访问|wechat_access_denied|operation not permitted/iu.test(message))
          ? 'wechat_access_denied'
          : (rawCode ?? 'submission_error');
        errorResponse(response,error instanceof HttpError?error:new HttpError(400,code,message));
      });return;
    }
    if(url.pathname==='/api/local/export-jobs'&&method==='GET'){sendJson(response,200,index.listExportJobs());return;}
    if (url.pathname === '/api/local/export-requests' && method === 'GET') {
      const caseId = url.searchParams.get('caseId') ?? undefined;
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if ((caseId && !OPAQUE_ID_PATTERN.test(caseId)) || !Number.isSafeInteger(offset) || offset < 0)
        return errorResponse(response, new HttpError(400, 'invalid_query', '任务查询无效。'));
      sendJson(response, 200, index.backgroundExports(offset, caseId ? 1 : 30, caseId));
      return;
    }
    const requestMatch = /^\/api\/local\/export-requests\/([a-zA-Z0-9_-]{16,128})$/.exec(url.pathname);
    if (requestMatch && method === 'GET') {
      const requestId = requestMatch[1];
      const job = index.reviewExportRequest(requestId);
      const active = job && exportProgress.get(job.caseId);
      if (url.searchParams.get('wait') !== '1' || job?.status !== 'running' || active?.job.requestId !== requestId) {
        sendJson(response, job ? 200 : 404, job);
        return;
      }
      // A long poll avoids a fixed additional delay between encoding and preview.
      let closed = false;
      const finish = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        response.off('close', finish);
        if (!response.destroyed) sendJson(response, 200, index.reviewExportRequest(requestId));
      };
      const timer = setTimeout(finish, 750);
      response.once('close', finish);
      void active.completion.then(finish, finish);
      return;
    }
    const uploadMatch=/^\/api\/local\/exports\/([a-zA-Z0-9_-]{16,128})\/([^/]+)\/(video|quality)$/.exec(url.pathname);
    if(uploadMatch) {
      void (async()=>{
        const [,eventId,encodedCaseId,action]=uploadMatch;
        const caseId=decodeURIComponent(encodedCaseId);
        if(action==='video'&&(method==='GET'||method==='HEAD'))return streamUpload(request,response,index,eventId,caseId);
        if(action==='quality'&&method==='GET')return sendJson(response,200,await uploadReviewStatus(index,eventId,caseId));
        if(action==='quality'&&method==='POST')return sendJson(response,200,await confirmUploadReview(index,eventId,caseId,await readJsonBody(request)));
        throw new HttpError(405,'method_not_allowed','不支持此请求方法。');
      })().catch(error=>{if(response.headersSent)response.destroy();else errorResponse(response,error);});
      return;
    }
    const clockMatch=/^\/api\/local\/video-clock\/([a-zA-Z0-9_-]{16,128})$/u.exec(url.pathname);
    if(clockMatch&&method==='POST'){
      void readJsonBody(request).then(async body=>{try{return await saveManualVideoClock(index,clockMatch[1],body);}catch(error){const message=error instanceof Error?error.message:'视频校准保存失败。';throw new HttpError(message.includes('变化')?409:400,'video_clock_invalid',message);}}).then(value=>sendJson(response,200,{ok:true,manualClock:value}),(error:unknown)=>errorResponse(response,error));
      return;
    }
    const progressMatch=/^\/api\/local\/export-progress\/([a-zA-Z0-9_-]{16,128})$/.exec(url.pathname);
    if(progressMatch&&method==='GET'){sendJson(response,200,(exportProgress.has(progressMatch[1]) ? {...exportProgress.get(progressMatch[1])?.job,running:true} : null));return;}
    const ignoreMatch=/^\/api\/local\/events\/([a-zA-Z0-9_-]{16,128})\/ignored$/.exec(url.pathname);
    if(ignoreMatch&&method==='PUT') {
      void (async()=>{const body=recordBody(await readJsonBody(request)) as {ignored?:unknown};
        if(typeof body.ignored!=='boolean')throw new HttpError(400,'invalid_status','忽略状态无效。');
        index.setEventIgnored(ignoreMatch[1],body.ignored);return {ignored:body.ignored};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if (url.pathname === '/api/local/location/evidence-gps' && method === 'POST') {
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as Record<string, unknown>;
        if (typeof body.photoId !== 'string' || typeof body.videoId !== 'string' ||
            typeof body.sourceFingerprint !== 'string' || typeof body.eventTime !== 'string' ||
            typeof body.offsetSeconds !== 'number' || !Number.isFinite(body.offsetSeconds) || body.offsetSeconds < 0)
          throw new HttpError(400, 'invalid_gps_frame', '关键画面信息无效。');
        const photo = index.getMediaById(body.photoId);
        const video = index.getMediaById(body.videoId);
        if (!photo || (photo.kind !== 'photo' && photo.kind !== 'video') || !video || video.kind !== 'video' || photo.rootPath !== video.rootPath)
          throw new HttpError(404, 'media_not_found', '找不到同一素材目录中的照片和视频。');
        if (index.fingerprint(video) !== body.sourceFingerprint)
          throw new HttpError(409, 'stale_gps_source', '关键画面源视频已变化，请重新载入素材。');
        const timing = await verifyVideo(video);
        const time = evidenceGpsTime(timing, body.offsetSeconds);
        if (!time) throw new HttpError(400, 'invalid_gps_frame', '关键画面超出源视频范围。');
        if (time !== body.eventTime)
          throw new HttpError(409, 'stale_gps_clock', '关键画面时间已变化，请重新载入素材。');
        // Match exactFrame's first presentation timestamp at or after the selected offset.
        const offset = body.offsetSeconds;
        const actualOffset = (await videoFrameOffsets(video.path)).find(at => at + 0.000001 >= offset);
        const actualTime = actualOffset === undefined ? null : evidenceGpsTime(timing, actualOffset);
        if (!actualTime) throw new HttpError(400, 'invalid_gps_frame', '找不到关键画面的时间戳。');
        const sample = async (snapshot?: PluginSnapshot) => {
          const base = await sampleEvidenceGps(photo.path, photo.rootPath, video.path, new Date(actualTime),
            {timeZone: options.timeZone, device: await sourceForCase(snapshot, body.photoId as string)});
          if (base.daily || base.embedded) return base;
          const plateCoord = coordinator(snapshot);
          const watermark =
            (await readWatermarkGpsFromVideoFrame(video.path, actualOffset ?? offset, plateCoord)) ??
            (photo.kind === 'photo' ? await readWatermarkGpsFromImage(photo.path, plateCoord) : null);
          return watermark ? { ...base, watermark } : base;
        };
        return plugins ? plugins.use(sample) : sample();
      })().then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if (url.pathname === '/api/local/location/search' && method === 'POST') {
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as { query?: unknown };
        try {
          const result = plugins
            ? await plugins.use(snapshot => new GeoRouter(snapshot, plugins.list()).placeSearch(body.query))
            : {choices: await searchEventLocation(body.query, fetch, amapKey())};
          observation?.update({count:result.choices.length,...(!result.choices.length?{outcome:'skipped',reason:'no_results'}:{})});
          return result;
        }
        catch (error) { throw new HttpError(400, 'location_search_failed', error instanceof Error ? error.message : '地图搜索失败。'); }
      })().then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if(url.pathname==='/api/local/location'&&method==='POST') {
      void (async()=>{const body=recordBody(await readJsonBody(request)) as {latitude?:unknown;longitude?:unknown;measurementEventId?:unknown;usage?:unknown};
        if(typeof body.latitude!=='number'||!Number.isFinite(body.latitude)||Math.abs(body.latitude)>90||typeof body.longitude!=='number'||!Number.isFinite(body.longitude)||Math.abs(body.longitude)>180)throw new HttpError(400,'invalid_gps','没有可用的定位坐标。');
        const gps = {latitude:body.latitude, longitude:body.longitude};
        const routed = plugins && await plugins.use(snapshot => new GeoRouter(snapshot, plugins.list()).reverseGeocode(gps));
        const location = routed?.location ?? await legacyGeocode(gps);
        if (routed && typeof body.measurementEventId === 'string') bindAnalysis(body.measurementEventId, {geo: routed.attempts});
        if (typeof body.measurementEventId==='string' && OPAQUE_ID_PATTERN.test(body.measurementEventId)) {
          observation?.update({eventId:body.measurementEventId},body.usage);
          const review = index.getReview(body.measurementEventId);
          if (review) index.recordAnalysisMeasurement(body.measurementEventId,{analyzedAt:new Date().toISOString(),location},'context',review.revision);
        }
        return location;
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if (url.pathname === '/api/local/review-features' && (method === 'GET' || method === 'PUT')) {
      void (async () => {
        const key = 'review-features.v1';
        if (method === 'PUT') {
          const change = recordBody(await readJsonBody(request)) as Record<string, unknown>;
          if (typeof change.feature !== 'string' || !Object.hasOwn(reviewFeatureLabels, change.feature) || typeof change.enabled !== 'boolean')
            throw new HttpError(400, 'invalid_feature', '研判设置无效。');
          const features = { ...pilotReview, [change.feature as ReviewFeature]: change.enabled };
          index.setPreference(key, JSON.stringify(features));
          return features;
        }
        return { ...pilotReview };
      })().then(data => sendJson(response, 200, data), error => errorResponse(response, error));
      return;
    }
    if (url.pathname === '/api/local/plate-reader' && method === 'GET') {
      const available = plugins ? plugins.use(async snapshot => {
        const candidates = snapshot.providers('plate.recognizer@1').filter(entry => entry.manifest.stages?.includes('target-refine'));
        const statuses = await Promise.all(candidates.map(async entry => ({id: entry.ref.id,
          ok: await plugins.health(entry.ref.id).then(result => result.ok, () => false)})));
        return {available: statuses.some(status => status.ok), providers: statuses};
      }) : auxiliaryPlateAvailable().then(available => ({available}));
      void available.then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if(url.pathname==='/api/local/violation-catalog'&&(method==='GET'||method==='PUT')) {
      void (async()=>{
        const revisionOf=(entries:unknown)=>createHash('sha256').update(JSON.stringify(entries)).digest('hex');
        if(method==='PUT') {
          const body=recordBody(await readJsonBody(request)) as {entries?:unknown;revision?:unknown};
          let entries;
          try {entries=parseViolationCatalog(body.entries);}
          catch(error) {throw new HttpError(400,'invalid_violation',error instanceof Error?error.message:'违章设置无效。');}
          // Check after the asynchronous request read so another writer cannot be overwritten.
          const current=readViolationCatalog(index);
          if(body.revision!==revisionOf(current))throw new HttpError(409,'settings_changed','违章设置已变更，请重新读取后再保存。');
          index.setPreference(violationCatalogKey,serializeViolationCatalog(entries));
        }
        const entries=readViolationCatalog(index);
        return {entries, revision:revisionOf(entries), submitted:index.recentSubmittedBehaviors()};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if (url.pathname === '/api/local/settings/onboarding' && (method === 'GET' || method === 'PUT')) {
      void (async () => {
        if (method === 'PUT') {
          return saveOnboardingState(index, recordBody(await readJsonBody(request)), plugins);
        }
        return {
          ...readOnboardingState(index, plugins),
          amapConfigured: Boolean(amapKey()),
          transportAvailable: submissions.transportAvailable(),
        };
      })().then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if(url.pathname==='/api/local/settings/offline-reporter'&&(method==='GET'||method==='PUT')) {
      void (async()=>{
        if(method==='PUT') {
          const settings=parseOfflineReporterSettings(recordBody(await readJsonBody(request)));
          index.setPreference('offlineReporterSettings',JSON.stringify(settings));
          return settings;
        }
        const saved=index.getPreference('offlineReporterSettings');
        if(!saved) return defaultOfflineReporterSettings;
        try { return parseOfflineReporterSettings(JSON.parse(saved)); }
        catch { return defaultOfflineReporterSettings; }
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if(url.pathname==='/api/local/settings'&&(method==='GET'||method==='PUT')) {
      void (async()=>{
        let migrated: {oldPath:string; newPath:string; originalRetained:boolean}[] = [];
        if(method==='PUT') {
          const body=recordBody(await readJsonBody(request)) as {outputDirectory?:unknown; retentionDays?:unknown; migrate?:unknown; sourceDirectory?:unknown};
          const directory=body.outputDirectory;
          if(typeof directory!=='string'||!isAbsolute(directory)||directory.length>4096)throw new HttpError(400,'invalid_output','请选择有效的绝对导出目录。');
          await assertDesktopTestPath(directory);
          try {if(!(await lstat(directory)).isDirectory())throw new Error();await access(directory,constants.W_OK);}
          catch {throw new HttpError(400,'invalid_output','导出目录不存在或不可写，请选择其他文件夹。');}
          const target = await realpath(directory);
          if (storageMaintenance) throw new HttpError(409,'storage_busy','正在迁移或清理导出材料，请稍后重试。');
          if (body.retentionDays !== undefined && body.retentionDays !== null &&
              (!Number.isSafeInteger(body.retentionDays) || (body.retentionDays as number) < 1 || (body.retentionDays as number) > 36500))
            throw new HttpError(400,'invalid_retention','保存时间须为 1 至 36500 天，或选择永久保存。');
          if (body.migrate !== undefined && typeof body.migrate !== 'boolean') throw new HttpError(400,'invalid_migration','迁移选项无效。');
          const previous = index.getPreference('outputDirectory')??defaultOutputDirectory();
          const source=body.sourceDirectory??previous;
          if(typeof source!=='string'||!isAbsolute(source)||source.length>4096||source.includes('\0')) throw new HttpError(400,'invalid_source','原位置无效。');
          if (body.migrate) {
            await assertDesktopTestPath(source);
            if(resolve(source)===target) throw new HttpError(400,'invalid_source','原位置与目标位置相同。');
            if (storageMaintenance || !storageIdle()) throw new HttpError(409,'storage_busy','存在进行中的导出、提交或归档任务，请完成后再迁移。');
            storageMaintenance = true;
            transferProgress={kind:'export',running:true,phase:'准备迁移',completedBytes:0,totalBytes:0,completedFolders:0,totalFolders:0};
            try { migrated = await migrateExports(index, source, target, progress=>{transferProgress={kind:'export',running:true,...progress};}); }
            catch(error) { throw new HttpError(409,'migration_failed',error instanceof Error?error.message:'迁移未完成。'); }
            finally { if(transferProgress) transferProgress={...transferProgress,running:false}; storageMaintenance = false; }
          } else index.setPreference('outputDirectory',target);
          if (body.retentionDays !== undefined) index.setPreference('exportRetentionDays',body.retentionDays === null ? '0' : String(Number(body.retentionDays)));
        }
        const days = Number(index.getPreference('exportRetentionDays')??'0');
        return {outputDirectory:index.getPreference('outputDirectory')??defaultOutputDirectory(),retentionDays:Number.isSafeInteger(days)&&days>0?days:null,migrated,sources:await exportSourceDirectories(index)};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if(url.pathname==='/api/local/archive-settings'&&(method==='GET'||method==='PUT')) {
      void (async()=>{
        let migration = {migrated:0,retained:0};
        if(method==='PUT') {
          const body = recordBody(await readJsonBody(request)) as {archiveDirectory?:unknown; retentionDays?:unknown; migrate?:unknown; sourceDirectory?:unknown};
          const directory = body.archiveDirectory;
          if (typeof directory !== 'string' || !isAbsolute(directory) || directory.length > 4096 || directory.includes('\0'))
            throw new HttpError(400,'invalid_archive_directory','请选择有效的绝对归档目录。');
          if (body.retentionDays !== null && (!Number.isSafeInteger(body.retentionDays) || (body.retentionDays as number)<1 || (body.retentionDays as number)>36500))
            throw new HttpError(400,'invalid_retention','保存时间须为 1 至 36500 天，或选择永久保存。');
          if (typeof body.migrate !== 'boolean') throw new HttpError(400,'invalid_migration','迁移选项无效。');
          await assertDesktopTestPath(directory);
          if (resolve(directory) === caseArchiveStorageRoot(index)) await mkdir(directory,{recursive:true});
          try { if (!(await lstat(directory)).isDirectory()) throw new Error(); await access(directory,constants.W_OK); }
          catch { throw new HttpError(400,'invalid_archive_directory','归档目录不存在或不可写，请选择其他文件夹。'); }
          const target = await realpath(directory);
          const source=body.sourceDirectory??caseArchiveStorageRoot(index);
          if(typeof source!=='string'||!isAbsolute(source)||source.length>4096||source.includes('\0')) throw new HttpError(400,'invalid_source','原位置无效。');
          if(body.migrate) await assertDesktopTestPath(source);
          if (storageMaintenance || !storageIdle()) throw new HttpError(409,'storage_busy','存在进行中的导出、提交或归档任务，请完成后再修改归档设置。');
          storageMaintenance = true;
          if(body.migrate) transferProgress={kind:'archive',running:true,phase:'准备迁移',completedBytes:0,totalBytes:0,completedFolders:0,totalFolders:0};
          try { migration = await changeArchiveSettings(index,target,body.migrate,body.retentionDays as number|null,source,progress=>{transferProgress={kind:'archive',running:true,...progress};}); }
          catch (error) { throw new HttpError(409,'archive_settings_failed',error instanceof Error ? error.message : '归档设置未保存，请重试。'); }
          finally { if(body.migrate && transferProgress) transferProgress={...transferProgress,running:false}; storageMaintenance = false; }
        }
        const days = Number(index.getPreference('archiveRetentionDays')??'0');
        return {archiveDirectory:caseArchiveStorageRoot(index),retentionDays:Number.isSafeInteger(days)&&days>0?days:null,...migration,sources:await archiveSourceDirectories(index)};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if(url.pathname==='/api/local/desktop/export-folder'&&method==='POST') {
      const suppliedToken=request.headers['x-accidant-desktop-token'];
      if(!options.desktopToken||suppliedToken!==options.desktopToken){sendJson(response,404,{error:{code:'not_found',message:'Not found.'}});return;}
      void (async()=>{
        const body=recordBody(await readJsonBody(request)) as {directory?:unknown};
        if(typeof body.directory!=='string'||!isAbsolute(body.directory)||body.directory.length>4096||body.directory.includes('\0'))throw new HttpError(400,'invalid_output','导出文件夹路径无效。');
        const directory=normalizeAbsolutePath(body.directory);
        if(!index.hasKnownExportPath(directory))throw new HttpError(404,'export_not_found','只能打开已记录的导出文件夹。');
        return {directory:await resolveExportDirectory(index,directory)};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if (url.pathname === '/api/local/health' && method === 'GET') {
      void healthResponse(plugins).then(
        (payload) => sendJson(response, 200, payload),
        (error: unknown) => errorResponse(response, error),
      );
      return;
    }

    if (url.pathname === '/api/local/pick-directory' && method === 'POST') {
      void pickDirectory().then(
        (directory) => sendJson(response, 200, { directory }),
        (error: unknown) => errorResponse(response, error),
      );
      return;
    }

    const importMatch = /^\/api\/local\/imports\/([a-zA-Z0-9-]+)$/.exec(url.pathname);
    if (importMatch && method === 'GET') { sendJson(response,200,importProgress.get(importMatch[1]) ?? null); return; }
    if(importMatch && method === 'DELETE') {
      importControllers.get(importMatch[1])?.abort();
      const progress=importProgress.get(importMatch[1]);
      if(progress && progress.status !== 'complete') progress.status='cancelling';
      sendJson(response,200,{cancelled:true}); return;
    }
    const stateMatch=/^\/api\/local\/history\/([^/]+)\/state$/.exec(url.pathname);
    if(stateMatch && method==='GET') {const row=index.getHistoryCase(historyId(stateMatch[1],'case_id'));if(!row){errorResponse(response,new HttpError(404,'not_found','案件不存在'));return;}sendJson(response,200,{workflowState:row.workflowState,revision:index.workflowRevision(row.caseId),reviewRevision:row.review?.revision??0,hasCurrentExport:Boolean(activeExport(row.review?.draft ?? null, row.exports)),platformReview:row.platformReview,offlineReferral:row.offlineReferral,history:index.platformHistory(row.caseId)});return;}
    const additionalCaseMatch = /^\/api\/local\/history\/([^/]+)\/additional-case$/.exec(url.pathname);
    if (additionalCaseMatch && method === 'POST') {
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as Record<string, unknown>;
        if (!Number.isSafeInteger(body.revision) || typeof body.requestId !== 'string' ||
            !/^[a-zA-Z0-9-]{16,100}$/.test(body.requestId))
          throw new HttpError(400, 'invalid_command', '案件操作格式错误。');
        const caseId = historyId(additionalCaseMatch[1], 'case_id');
        let localSource: PreparedReselection | undefined;
        try {
          let created = index.additionalCaseForRequest(caseId, body.requestId);
          if (!created) {
            const row = index.getHistoryCase(caseId);
            if (!row) throw new HttpError(404, 'not_found', '案件不存在。');
            if (index.workflowRevision(caseId) !== body.revision)
              throw new HttpError(409, 'case_conflict', '案件已更新，请重新打开后再操作。');
            const event = await historyEvent(row).catch(() => null);
            if (!event?.match) localSource = await prepareLocalReselection(index, row, randomUUID());
            const sourceDraft = localSource?.draft ?? sourceDraftForAdditionalCase(event!);
            created = index.createAdditionalCase(caseId, body.revision as number, body.requestId,
              additionalCaseDraft(sourceDraft));
          }
          const event = await historyEvent(created);
          if (event) event.sourceNotice = [
            '已用同一素材新增举报，请选择另一辆车的车牌、违法类型和三张证据图。',
            event.sourceNotice,
          ].filter(Boolean).join(' ');
          return caseHistoryDetail(index, created.caseId, event);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(409, 'case_conflict', error instanceof Error ? error.message : '新增举报失败。');
        } finally {
          if (localSource) await discardLocalReselection(index, localSource);
        }
      })().then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    const commandMatch = /^\/api\/local\/history\/([^/]+)\/command$/.exec(url.pathname);
    if (commandMatch && method === 'POST') {
      void (async()=>{
        const body = recordBody(await readJsonBody(request)) as Record<string,unknown>;
        if (!Number.isSafeInteger(body.revision) || typeof body.requestId !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(body.requestId) || typeof body.command !== 'string' || (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 1000))) throw new HttpError(400,'invalid_command','案件操作格式错误。');
        if (storageMaintenance && !['ignore', 'restore'].includes(body.command)) throw new HttpError(409,'storage_busy','正在迁移或清理导出材料，请稍后重试。');
        const caseId = historyId(commandMatch[1],'case_id');
        observation?.update({action:body.command as UsageAction,commandId:body.requestId,revision:body.revision as number},body.usage);
        let event: ScanEvent | null = null;
        let localSource: PreparedReselection | undefined;
        if (body.command === 'reselect_evidence') {
          const row = index.getHistoryCase(caseId);
          if (row?.workflowState === 'rejected') {
            try { index.assertReselectionAllowed(caseId, body.revision as number); }
            catch (e) { throw new HttpError(409,'case_conflict',e instanceof Error ? e.message : '案件操作失败'); }
            event = await historyEvent(row).catch(() => null);
            if (!event?.match) localSource = await prepareLocalReselection(index, row, randomUUID());
          }
        }
        try { index.caseCommand(caseId,body.revision as number,body.requestId,body.command,typeof body.note === 'string' ? body.note : '',localSource?.draft); }
        catch(e) { throw new HttpError(409,'case_conflict',e instanceof Error ? e.message : '案件操作失败'); }
        finally { if (localSource) await discardLocalReselection(index, localSource); }
        if (body.command === 'reselect_evidence') event = event
          ? { ...event, review: index.getReview(caseId) ?? undefined }
          : await historyEvent(index.getHistoryCase(caseId)!);
        recordOutcome('command_committed', caseId, body.usage, {action:body.command as UsageAction, commandId:body.requestId, revision:body.revision as number});
        return caseHistoryDetail(index,caseId,event);
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }
    if (url.pathname === '/api/local/history/queue/next' && method === 'POST') {
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as Record<string, unknown>;
        if (!Array.isArray(body.ids) || body.ids.length > 64 || !['review', 'browse'].includes(String(body.mode)))
          throw new HttpError(400, 'invalid_queue', '案件队列无效。');
        for (const id of body.ids) {
          if (response.destroyed) break;
          if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(id))
            throw new HttpError(400, 'invalid_case', '案件编号无效。');
          const row = index.getHistoryCase(id);
          if (!row || row.ignored || (body.mode === 'review' && row.workflowState !== 'unreviewed')) continue;
          const event = await historyEvent(row);
          if (event?.match) return {event};
        }
        return {event: null};
      })().then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if (url.pathname === '/api/local/history/queue' && method === 'GET') {
      try {
        const query=historyQueryFromUrl(url,index); const ids:string[]=[];
        for(let offset=0;;offset+=100) { const page=index.listHistoryCases({...query,offset,limit:100}); ids.push(...page.rows.map(row=>row.caseId)); if(offset+100>=page.total)break; }
        sendJson(response,200,{ids});
      } catch(error) { errorResponse(response,error); }
      return;
    }
    if (url.pathname === '/api/local/scan' && method === 'POST') {
      void (async (): Promise<ScanApiResponse> => {
        const body = recordBody(await readJsonBody(request));
        const raw = body as Record<string,unknown>;
        const batchId = typeof raw.batchId === 'string' && /^[a-zA-Z0-9-]{16,100}$/.test(raw.batchId) ? raw.batchId : crypto.randomUUID();
        observation?.update({eventId:batchId,commandId:batchId},raw.usage);
        if(importProgress.size>100) importProgress.delete(importProgress.keys().next().value!);
        if(importControllers.size) throw new HttpError(409,'import_busy','已有导入正在进行，请等待完成。');
        const controller=new AbortController();
        importControllers.set(batchId,controller);
        const progress={discovered:0,photos:0,inserted:0,status:'scanning'};
        importProgress.set(batchId,progress);
        const lease = plugins?.capture();
        let scanResult;
        let device;
        let anchorProvider;
        let explicitFiles: string[] | undefined;
        let selectedMediaPaths: string[] | undefined;
        try {
          explicitFiles = scanFilesFromBody(raw);
          if (Array.isArray(raw.selectedFiles)) {
            selectedMediaPaths = raw.selectedFiles.filter((item): item is string => typeof item === 'string' && isAbsolute(item));
          }
          const root = explicitFiles ? commonDirectoryForFiles(explicitFiles) : scanRootFromBody(body);
          device = lease && (await sourceCandidates(lease.snapshot, root, typeof raw.sourcePluginId === 'string' ? raw.sourcePluginId : undefined)).source;
          const requestedAnchorId = typeof raw.anchorPluginId === 'string' ? raw.anchorPluginId : undefined;
          anchorProvider = lease && selectAnchorProvider(
            lease.snapshot,
            plugins?.defaultBindings()['event.anchor@1'],
            requestedAnchorId,
            Boolean(explicitFiles),
          ).anchor;
          const onScannedFile = (file: import('../lib/scanner/media-scanner').ScannedMediaFile) => {
            progress.discovered++;
            if(file.kind==='photo') {progress.photos++; if(file.change==='inserted')progress.inserted++; index.recordImport(batchId,file.id,file.change==='inserted');}
          };
          scanResult = explicitFiles
            ? await scanner.scanFiles(explicitFiles, { signal: controller.signal, onFile: onScannedFile })
            : await scanner.scan(root, { signal: controller.signal, onFile: onScannedFile });
          // A coalesced scan does not replay onFile callbacks for its second caller.
          progress.discovered=scanResult.counts.discovered;
          progress.photos=scanResult.counts.photos;
          progress.inserted=scanResult.files.filter(file=>file.kind==='photo' && file.change==='inserted').length;
          for(const file of scanResult.files) if(file.kind==='photo') index.recordImport(batchId,file.id,file.change==='inserted');
          progress.status='matching';
        } catch(error) {
          progress.status=controller.signal.aborted?'cancelled':'failed';
          if (controller.signal.aborted) observation?.update({outcome:'cancelled'});
          lease?.release();
          importControllers.delete(batchId);
          throw error;
        }
        try {
        const selectedMediaIds = selectedMediaPaths?.length
          ? scanResult.files
              .filter(file => selectedMediaPaths!.some(target => normalizeAbsolutePath(target) === file.path))
              .map(file => file.id)
          : undefined;
        const activeAnchorDetector: EventAnchorDetector = anchorProvider?.capability ?? photoAnchorDetector;
        const payload = await buildScanApiResponse(index, scanResult, {
          matchWindowSeconds: options.matchWindowSeconds,
          timeOffsetSeconds: timeOffsetFromBody(body),
          timeZone: options.timeZone,
          device: device?.capability,
          anchorDetector: activeAnchorDetector,
          anchorPluginRef: anchorProvider?.ref,
          selectedMediaIds,
          sourceCacheKey: device && `${device.ref.contentHash}:${device.configHash}`,
          plateCoordinator: coordinator(lease?.snapshot),
        });
        const importedStatusById = new Map(scanResult.files.map(file => [file.id, file.change === 'inserted']));
        for (const event of payload.events) {
          index.recordImport(batchId, event.id, importedStatusById.get(event.id) ?? true);
        }
        if (plugins) {
          if (device) payload.sourcePlugin = device.ref;
          for (const event of payload.events) {
            const current = plugins.casePlugins(event.id);
            const binding = {
              ...(!current.source && device ? { source: device.ref } : {}),
              ...(!current.anchor && anchorProvider ? { anchor: anchorProvider.ref } : {}),
            };
            if (binding.source || binding.anchor) {
              const frozen = plugins.bindCase(event.id, binding);
              index.recordCasePluginSnapshot(event.id, frozen);
            }
          }
        }
        if(controller.signal.aborted) throw new HttpError(409,'import_cancelled','导入已停止，已入库的记录保留。');
        progress.status='complete';
        observation?.update({counts:{discovered:progress.discovered,photos:progress.photos,inserted:progress.inserted,
          matched:payload.stats.matched,unmatched:payload.stats.unmatched}});
        return payload;
        } catch(error) {
          progress.status=controller.signal.aborted?'cancelled':'failed';
          if (controller.signal.aborted) observation?.update({outcome:'cancelled'});
          throw error;
        }
        finally {lease?.release();importControllers.delete(batchId);}
      })().then(
        (payload) => sendJson(response, 200, payload),
        (error: unknown) => errorResponse(response, error),
      );
      return;
    }

    if (url.pathname === '/api/local/statistics' && method === 'GET') {
      const month = url.searchParams.get('month') ?? 'all';
      if (!validStatisticsMonth(month)) { errorResponse(response, new HttpError(400, 'invalid_month', '请选择有效月份。')); return; }
      void statistics.report(month).then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    if (url.pathname === '/api/local/statistics/storage' && method === 'GET') {
      void statistics.storage(url.searchParams.get('refresh') === '1').then(value => sendJson(response, 200, value), error => errorResponse(response, error));
      return;
    }
    // History is backed entirely by the local index.  Listing deliberately
    // stays synchronous and path based, while detail reconstructs a live
    // ScanEvent only when all indexed sources are still trusted.
    if (url.pathname === '/api/local/history') {
      if (method !== 'GET') {
        errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
        return;
      }
      void Promise.resolve()
        .then(() => listCaseHistory(index, historyQueryFromUrl(url,index)))
        .then(
          (payload) => sendJson(response, 200, payload),
          (error: unknown) => errorResponse(response, error),
        );
      return;
    }


    const offlineReportMatch = /^\/api\/local\/history\/([^/]+)\/offline-report$/u.exec(url.pathname);
    if (offlineReportMatch && method === 'GET') {
      void (async () => {
        const origin = request.headers.origin;
        const site = request.headers['sec-fetch-site'];
        if ((origin && origin !== `http://${request.headers.host}`) ||
            (site && site !== 'same-origin' && site !== 'none')) {
          throw new HttpError(403, 'cross_site', '请从案件详情打开线下举报材料。');
        }
        if (request.headers['x-accidant-offline-report'] !== '1') {
          throw new HttpError(403, 'offline_report_view', '请从案件详情打开线下举报材料。');
        }
        const caseId = historyId(offlineReportMatch[1], 'case_id');
        const report = await readOfflineReport(index, caseId);
        if (!report) throw new HttpError(404, 'offline_report_missing', '未找到线下反馈案件。');
        const contact = submissions.reporterContact();
        let saved: OfflineReporterSettings = defaultOfflineReporterSettings;
        const rawPref = index.getPreference('offlineReporterSettings');
        if (rawPref) {
          try { saved = parseOfflineReporterSettings(JSON.parse(rawPref)); } catch { /* use defaults */ }
        }
        const rawPhone = saved.phone || (isPlainPhoneNumber(contact.phone) ? contact.phone : '');
        sendJson(response, 200, {
          ...report,
          reporter: {
            name: saved.name || contact.name,
            phone: rawPhone,
          },
          savedChannel: {
            region: saved.region,
            channel: saved.channel,
            customChannel: saved.customChannel,
          },
        });
      })().catch(error => errorResponse(response, error));
      return;
    }

    const archiveMatch = /^\/api\/local\/history\/([^/]+)\/export\/([^/]+)\/archive(\/download|\/cleanup|\/delete|\/summary)?$/u.exec(url.pathname);
    if (archiveMatch) {
      const download = archiveMatch[3]==='/download';
      const cleanup = archiveMatch[3]==='/cleanup';
      const remove = archiveMatch[3]==='/delete';
      const summary = archiveMatch[3]==='/summary';
      if (!(download ? ['GET', 'HEAD'] : (cleanup || remove) ? ['POST'] : summary ? ['GET'] : ['GET', 'POST']).includes(method)) {
        errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。')); return;
      }
      void (async () => {
        const caseId = historyId(archiveMatch[1], 'case_id');
        const exportId = decodeRouteSegment(archiveMatch[2], 'export_id');
        if(summary){sendJson(response,200,await archiveSummary(index,caseId,exportId));return;}
        if(remove){const body=recordBody(await readJsonBody(request)) as Record<string, unknown>;if(storageMaintenance)throw new HttpError(409,'storage_busy','正在迁移或清理材料，请稍后重试。');sendJson(response,200,await deleteCaseArchive(index,caseId,exportId,body.confirmed===true));return;}
        if(cleanup){sendJson(response,200,await cleanupArchivedExport(index,caseId,exportId));return;}
        if (download) {
          const file = await openCaseArchive(index, caseId, exportId);
          response.writeHead(200, {
            'Content-Type': 'application/zip', 'Content-Length': file.sizeBytes,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('创作素材.zip')}`,
            'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache',
          });
          if (method === 'HEAD') response.end();
          else createReadStream(file.path).on('error', () => response.destroy()).pipe(response);
          return;
        }
        const archive = method === 'POST' ? await archiveCaseExport(index, caseId, exportId) : await getCaseArchive(index, caseId, exportId);
        let cleanupResult:Awaited<ReturnType<typeof cleanupArchivedExport>>|undefined;
        let cleanupError:string|undefined;
        if(method==='POST' && archive.status==='ready' && index.getHistoryCase(caseId)?.workflowState==='approved') {
          try{cleanupResult=await cleanupArchivedExport(index,caseId,exportId);}catch(error){cleanupError=error instanceof Error?error.message:'清理未完成';}
        }
        sendJson(response, 200, { cleanup:cleanupResult,cleanupError,status: archive.status, byteSize: archive.byteSize, missing: archive.missing, archivedAt: archive.manifest?.archivedAt ?? null });
      })().catch(error => errorResponse(response, error instanceof CaseArchiveError ? new HttpError(error.statusCode, error.code, error.message) : error));
      return;
    }

    const attachmentsMatch = /^\/api\/local\/history\/([^/]+)\/export\/([^/]+)\/attachments$/u.exec(url.pathname);
    if (attachmentsMatch) {
      if (!['GET', 'POST'].includes(method)) { errorResponse(response, new HttpError(405,'method_not_allowed','不支持此请求方法。')); return; }
      void (async()=>{
        const caseId=historyId(attachmentsMatch[1],'case_id');
        const exportId=decodeRouteSegment(attachmentsMatch[2],'export_id');
        const row=index.getHistoryCase(caseId);
        if(!row || !row.exports.some(item=>item.caseId===exportId)) throw new HttpError(404,'export_not_found','找不到此案件的导出版本。');
        if(method==='POST') {
          const body=recordBody(await readJsonBody(request, 140*1024*1024)) as Record<string,unknown>;
          if(!Array.isArray(body.attachments)||body.attachments.length<1||body.attachments.length>10) throw new HttpError(400,'invalid_attachments','每次请选择 1–10 张图片。');
          if(typeof body.submitted!=='boolean') throw new HttpError(400,'invalid_submission','提交状态无效。');
          if(body.note!==undefined&&(typeof body.note!=='string'||body.note.length>1000)) throw new HttpError(400,'invalid_note','备注不能超过 1000 字。');
          const decoded=body.attachments.map(value=>{const item=recordBody(value) as Record<string,unknown>;return decodeBase64Image(item.data,item.mimeType)});
          observation?.update({count:decoded.length,feature:row.offlineReferral?'offline':'receipt'},body.usage);
          const channel=row.offlineReferral ? '线下反馈' : '在线平台';
          const record=index.listSubmissionRecords(caseId,exportId).find(record=>record.platform===channel) ?? index.createSubmissionRecord(caseId,{exportId,platform:channel,note:typeof body.note==='string'?body.note:null},{markSubmitted:false});
          for(const image of decoded) await persistSubmissionAttachment(index,caseId,record.submissionId,{kind:'submission_screenshot',mimeType:image.mimeType,body:image.data});
          if(body.submitted===true) index.setCaseSubmission(caseId,{submitted:true,note:typeof body.note==='string'?body.note:null});
        }
        return {attachments:index.listSubmissionRecords(caseId,exportId).flatMap(record=>record.attachments.map(item=>({
          id:item.attachmentId,createdAt:item.createdAt,kind:item.kind,mimeType:item.mimeType,byteSize:item.byteSize,contentHash:item.contentHash,
          url:`/api/local/history/${encodeURIComponent(caseId)}/submissions/${record.submissionId}/attachments/${item.attachmentId}`,
        })))};
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error instanceof SubmissionAttachmentError?new HttpError(error.statusCode,error.code,error.message):error));
      return;
    }
    const attachmentFileMatch=/^\/api\/local\/history\/([^/]+)\/submissions\/([^/]+)\/attachments\/([^/]+)$/u.exec(url.pathname);
    if(attachmentFileMatch) {
      if(!['GET','HEAD'].includes(method)){errorResponse(response,new HttpError(405,'method_not_allowed','不支持此请求方法。'));return;}
      void (async()=>{
        const {file}=await openSubmissionAttachment(index,historyId(attachmentFileMatch[1],'case_id'),historyId(attachmentFileMatch[2],'submission_id'),historyId(attachmentFileMatch[3],'attachment_id'));
        response.writeHead(200,{'Content-Type':file.mimeType,'Content-Length':file.sizeBytes,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-cache'});
        if(method==='HEAD')response.end();else createReadStream(file.path).on('error',()=>response.destroy()).pipe(response);
      })().catch(error=>errorResponse(response,error instanceof SubmissionAttachmentError?new HttpError(error.statusCode,error.code,error.message):error));
      return;
    }

    const historySubmissionMatch = /^\/api\/local\/history\/([^/]+)\/submission$/u.exec(url.pathname);
    if (historySubmissionMatch) {
      if (method !== 'PUT') {
        errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
        return;
      }
      void (async () => {
        const caseId = historyId(historySubmissionMatch[1], 'case_id');
        const body = recordBody(await readJsonBody(request)) as Record<string, unknown>;
        if (typeof body.submitted !== 'boolean') {
          throw new HttpError(400, 'invalid_submission', 'submitted must be a boolean.');
        }
        const submittedAt = body.submittedAt;
        const receipt = body.receipt;
        const note = body.note;
        if (submittedAt !== undefined && submittedAt !== null && typeof submittedAt !== 'string') {
          throw new HttpError(400, 'invalid_submission', 'submittedAt must be a date string or null.');
        }
        if (receipt !== undefined && receipt !== null && typeof receipt !== 'string') {
          throw new HttpError(400, 'invalid_submission', 'receipt must be a string or null.');
        }
        if (note !== undefined && note !== null && typeof note !== 'string') {
          throw new HttpError(400, 'invalid_submission', 'note must be a string or null.');
        }
        try {
          const submission = index.setCaseSubmission(caseId, {
            submitted: body.submitted,
            ...(submittedAt === undefined ? {} : { submittedAt }),
            ...(receipt === undefined ? {} : { receipt }),
            ...(note === undefined ? {} : { note }),
          });
          // Keep both a direct value and a named field for older local clients
          // that treated this endpoint as a simple PUT resource.
          return { ...submission, submission };
        } catch (error) {
          throw historyRouteError(error, 'history_not_found');
        }
      })().then(
        (payload) => sendJson(response, 200, payload),
        (error: unknown) => errorResponse(response, error),
      );
      return;
    }

    const historyPreviewMatch = /^\/api\/local\/history\/([^/]+)\/preview\/([^/]+)$/u.exec(url.pathname);
    if (historyPreviewMatch) {
      if (method !== 'GET' && method !== 'HEAD') {
        errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
        return;
      }
      void (async () => {
        const caseId = historyId(historyPreviewMatch[1], 'case_id');
        const previewKey = decodeRouteSegment(historyPreviewMatch[2], 'preview_key');
        try {
          const file = await openHistoryPreviewOrVideoFrame(index, caseId, previewKey, previewFrame);
          await streamHistoryFile(request, response, file);
        } catch (error) {
          throw historyRouteError(error, 'preview_not_found');
        }
      })().catch((error: unknown) => {
        if (!response.headersSent) errorResponse(response, error);
        else if (!response.destroyed) response.destroy();
      });
      return;
    }

    const historyExportMatch = /^\/api\/local\/history\/([^/]+)\/export\/([^/]+)\/(before|during|after|metadata)$/u.exec(url.pathname);
    if (historyExportMatch) {
      const [encodedCaseId, encodedExportId, action] = historyExportMatch.slice(1);
      if (action === 'metadata') {
        if (method !== 'GET') {
          errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
          return;
        }
        void (async () => {
          const caseId = historyId(encodedCaseId, 'case_id');
          // Export folder names include the user-entered plate and may contain
          // non-ASCII characters; decode the bounded segment without applying
          // the opaque media-id alphabet.
          const exportId = decodeRouteSegment(encodedExportId, 'export_id');
          try {
            return await openExportMetadata(index, caseId, exportId);
          } catch (error) {
            throw historyRouteError(error, 'export_not_found');
          }
        })().then(
          (payload) => sendJson(response, 200, payload),
          (error: unknown) => errorResponse(response, error),
        );
      } else {
        if (method !== 'GET' && method !== 'HEAD') {
          errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
          return;
        }
        void (async () => {
          const caseId = historyId(encodedCaseId, 'case_id');
          const exportId = decodeRouteSegment(encodedExportId, 'export_id');
          try {
            const file = await openExportEvidence(index, caseId, exportId, action as 'before' | 'during' | 'after');
            await streamHistoryFile(request, response, file);
          } catch (error) {
            throw historyRouteError(error, 'export_not_found');
          }
        })().catch((error: unknown) => {
          if (!response.headersSent) errorResponse(response, error);
          else if (!response.destroyed) response.destroy();
        });
      }
      return;
    }

    const historyDetailMatch = /^\/api\/local\/history\/([^/]+)$/u.exec(url.pathname);
    if (historyDetailMatch) {
      if (method !== 'GET') {
        errorResponse(response, new HttpError(405, 'method_not_allowed', '不支持此请求方法。'));
        return;
      }
      void (async () => {
        const caseId = historyId(historyDetailMatch[1], 'case_id');
        const row = index.getHistoryCase(caseId);
        if (!row) throw new HttpError(404, 'history_not_found', '案件历史记录不存在。');
        const event = await historyEvent(row);
        const detail = caseHistoryDetail(index, caseId, event);
        if (!detail) throw new HttpError(404, 'history_not_found', '案件历史记录不存在。');
        return detail;
      })().then(
        (payload) => sendJson(response, 200, payload),
        (error: unknown) => errorResponse(response, historyRouteError(error)),
      );
      return;
    }

    if (url.pathname === '/api/local/export-case' && method === 'POST') {
      void (async () => {
        const raw = recordBody(await readJsonBody(request, MAX_REVIEW_BODY_BYTES)) as Record<string, unknown>;
        const background = raw.background === true;
        if (!background && storageMaintenance) throw new HttpError(409,'storage_busy','正在迁移或清理导出材料，请稍后重试。');
        const caseId = background ? raw.photoId : exportInputFromBody(raw).photoId;
        if (typeof caseId !== 'string' || !OPAQUE_ID_PATTERN.test(caseId) || !Number.isSafeInteger(raw.reviewRevision))
          throw new HttpError(400, 'invalid_export', '案件或导出版本无效。');
        const requestId = background ? raw.requestId : randomUUID();
        if (typeof requestId !== 'string' || !OPAQUE_ID_PATTERN.test(requestId))
          throw new HttpError(400, 'invalid_request', '导出请求编号无效。');
        observation?.update({eventId:caseId,commandId:requestId,revision:Number(raw.reviewRevision),
          action:raw.retryOf===undefined?'confirm':'retry'},raw.usage);
        const existing = index.reviewExportRequest(requestId);
        if (existing) {
          if (!existing.background || existing.caseId !== caseId || existing.revision !== raw.reviewRevision)
            throw new HttpError(409, 'request_conflict', '此导出编号已用于其他案件或版本。');
          return sendJson(response, 200, existing);
        }
        if (storageMaintenance) throw new HttpError(409,'storage_busy','正在迁移或清理导出材料，请稍后重试。');
        const review = confirmedReview(caseId, Number(raw.reviewRevision));
        if (raw.retryOf !== undefined) {
          const prior = typeof raw.retryOf === 'string' && index.reviewExportRequest(raw.retryOf);
          if (!prior || !prior.background || prior.caseId !== caseId || prior.revision !== review.revision ||
              prior.materialHash !== contentFingerprint(review.draft) || !['failed','interrupted'].includes(prior.status) ||
              index.backgroundExports(0,1,caseId)[0]?.requestId !== prior.requestId)
            throw new HttpError(409, 'retry_conflict', '案件版本或任务已变化，请在原案核对最新材料。');
        }
        const {job, completion} = startReviewedExport(review, requestId, background, {
          usage:raw.usage,retryOf:typeof raw.retryOf==='string'?raw.retryOf:undefined,
        });
        if (background) {
          void completion.catch(() => { /* The durable job contains the terminal error. */ });
          return sendJson(response, 202, job);
        }
        sendJson(response, 200, await completion);
      })().catch(error => errorResponse(response, error));
      return;
    }

    if(url.pathname==='/api/local/telemetry'&&method==='POST'){
      void readJsonBody(request).then(body=>recordTelemetry(body))
        .then(stats=>sendJson(response,200,{ok:true,...stats}),error=>{
          const rejected = error instanceof Error && error.message.startsWith('埋点');
          errorResponse(response,rejected ? new HttpError(400,'telemetry_invalid',error.message) : error);
        });
      return;
    }
    const libraryMatch=/^\/api\/local\/reviews\/([a-zA-Z0-9_-]{16,128})\/regression$/u.exec(url.pathname);
    if(libraryMatch&&method==='POST'){
      void (async()=>{const body=recordBody(await readJsonBody(request)) as {revision?:unknown;ok?:unknown;category?:unknown;note?:unknown};
        if((body.ok!==true&&!['plate','location','behavior','identity','evidence','time','speed','usability','other'].includes(String(body.category)))||!Number.isInteger(body.revision))throw new HttpError(400,'invalid_acceptance','必须明确标记OK并提供复核版本。');
        try{return await saveRegressionCase(index,libraryMatch[1],body.revision as number,undefined,body.ok===true?undefined:{category:String(body.category),note:typeof body.note==='string'?body.note.slice(0,1000):''});}catch(error){throw new HttpError(409,'regression_save_failed',error instanceof Error?error.message:'回测样本保存失败。');}
      })().then(value=>sendJson(response,200,value),error=>errorResponse(response,error));return;
    }

    const reviewMatch = /^\/api\/local\/reviews\/([a-zA-Z0-9_-]{16,128})$/u.exec(url.pathname);
    if (reviewMatch && (method === 'GET' || method === 'PUT')) {
      void (async () => {
        if (method === 'GET') return index.getReview(reviewMatch[1]);
        const body = recordBody(await readJsonBody(request, MAX_REVIEW_BODY_BYTES)) as Record<string, unknown>;
        try {
          observation?.update({},body.usage);
          const review = index.saveReview(reviewMatch[1], body.revision as number, body.draft, parseUsageIdentity(body.usage));
          if (review.draft.status === 'confirmed') recordOutcome('confirmation_committed', review.eventId, body.usage, {
            revision: review.revision, materialHash: contentFingerprint(review.draft),
          });
          return review;
        } catch (error) {
          const message = error instanceof Error ? error.message : '复核保存失败。';
          throw new HttpError(message.includes('冲突') || message.includes('变化') ? 409 : 400, 'review_save_failed', message);
        }
      })().then(payload => sendJson(response, 200, payload), error => errorResponse(response, error));
      return;
    }

    const frameMatch = /^\/api\/local\/frame\/([a-zA-Z0-9_-]{16,128})$/u.exec(url.pathname);
    if (frameMatch && method === 'GET') {
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      response.once('close', disconnect);
      void (async () => {
        const file = index.getMediaById(frameMatch[1]);
        if (!file || file.kind !== 'video') throw new HttpError(404, 'video_missing', '找不到源视频。');
        if (url.searchParams.get('source') !== index.fingerprint(file)) throw new HttpError(409, 'video_changed', '源视频已变化，请重新选图。');
        const rawOffset = url.searchParams.get('offset');
        if (!rawOffset) throw new HttpError(400, 'offset_required', '请选择视频中的帧时间。');
        const snapPrevious = url.searchParams.get('snap') === 'previous';
        const offset = snapPrevious
          ? await regionFrameOffset({ path: file.path, ...(await verifyVideo(file)) }, Number(rawOffset))
          : Number(rawOffset);
        const cropParam = url.searchParams.get('crop');
        const wantSr = url.searchParams.get('sr') === '1';
        if (cropParam && wantSr) {
          const parts = cropParam.split(',').map(Number);
          let box;
          try {
            if (parts.length !== 4) throw new Error('invalid_crop');
            box = regionBox({ x: parts[0], y: parts[1], width: parts[2], height: parts[3] }, true);
          } catch {
            throw new HttpError(400, 'invalid_crop', '选区参数无效。');
          }
          const rawScale = url.searchParams.get('scale');
          const scaleParam = rawScale === '2' ? '2' : '4';
          const rawDark = url.searchParams.get('dark');
          const enhanceDark: boolean | 'auto' = rawDark === '1' ? true : rawDark === '0' ? false : 'auto';
          const quality = url.searchParams.get('quality') === 'hq' ? 'hq' : 'fast';
          const cacheKey = `${file.id}:${index.fingerprint(file)}:${offset.toFixed(6)}:${box.x.toFixed(5)},${box.y.toFixed(5)},${box.width.toFixed(5)},${box.height.toFixed(5)}:${scaleParam}:${rawDark ?? 'auto'}:${quality}`;
          let cached = upscalePreviewCache.get(cacheKey);
          if (!cached) {
            const sourceJpeg = await previewFrame(file, offset);
            const tempDir = await mkdtemp(join(tmpdir(), 'accidant-sr-preview-'));
            try {
              const inputPath = join(tempDir, 'frame.jpg');
              const outputPath = join(tempDir, 'upscaled.jpg');
              await writeFile(inputPath, sourceJpeg);
              const srMeta = await upscaleFrameRegionWithHelper(inputPath, outputPath, {
                crop: box,
                scale: scaleParam,
                enhanceDark,
                quality,
                signal: controller.signal,
              });
              if (srMeta) {
                const bytes = await readFile(outputPath);
                cached = {
                  jpeg: bytes,
                  backend: srMeta.backend,
                  scale: String(srMeta.scale),
                  size: `${srMeta.inputWidth}x${srMeta.inputHeight}->${srMeta.outputWidth}x${srMeta.outputHeight}`,
                  darkEnhanced: Boolean(srMeta.darkEnhanced),
                  luminance: typeof srMeta.luminance === 'number' ? String(srMeta.luminance) : '',
                };
              } else {
                let dims = parseImageDimensionsFromHeader(sourceJpeg);
                if (!dims) {
                  const probed = JSON.parse(
                    (
                      await execFileAsync(
                        'ffprobe',
                        ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', inputPath],
                        { signal: controller.signal, timeout: 10_000, windowsHide: true },
                      )
                    ).stdout,
                  ) as { streams?: Array<{ width: number; height: number }> };
                  dims = probed.streams?.[0] ?? null;
                }
                if (!dims || dims.width < 2 || dims.height < 2) {
                  throw new HttpError(422, 'invalid_frame', '无法读取画面尺寸。');
                }
                const probeW = dims.width;
                const probeH = dims.height;
                const cx = Math.min(probeW - 2, Math.floor(box.x * probeW));
                const cy = Math.min(probeH - 2, Math.floor(box.y * probeH));
                const cw = Math.min(probeW - cx, Math.max(2, Math.floor(box.width * probeW)));
                const ch = Math.min(probeH - cy, Math.max(2, Math.floor(box.height * probeH)));
                const wantScale = scaleParam === '2' ? 2 : 4;
                const scaleFactor = Math.max(1, Math.min(wantScale, Math.min(3840 / cw, 2160 / ch)));
                const outW = Math.max(2, Math.round((cw * scaleFactor) / 2) * 2);
                const outH = Math.max(2, Math.round((ch * scaleFactor) / 2) * 2);
                const applyDark = enhanceDark === true;
                const vfParts = [`crop=${cw}:${ch}:${cx}:${cy}`];
                if (scaleFactor > 1.01) vfParts.push(`scale=${outW}:${outH}:flags=lanczos`);
                if (applyDark) vfParts.push('eq=brightness=0.06:contrast=1.22:gamma=1.35');
                vfParts.push('unsharp=5:5:0.6');
                await execFileAsync(
                  'ffmpeg',
                  ['-v', 'error', '-y', '-i', inputPath, '-vf', vfParts.join(','), '-q:v', '2', '-frames:v', '1', outputPath],
                  { signal: controller.signal, timeout: 15_000, windowsHide: true },
                );
                const bytes = await readFile(outputPath);
                cached = {
                  jpeg: bytes,
                  backend: 'ffmpeg-lanczos',
                  scale: String(Number((outW / cw).toFixed(2))),
                  size: `${cw}x${ch}->${outW}x${outH}`,
                  darkEnhanced: applyDark,
                  luminance: '',
                };
              }
              if (upscalePreviewCache.size >= 24) {
                const oldestKey = upscalePreviewCache.keys().next().value;
                if (oldestKey) upscalePreviewCache.delete(oldestKey);
              }
              upscalePreviewCache.set(cacheKey, cached);
            } finally {
              await rm(tempDir, { recursive: true, force: true });
            }
          }
          response.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': cached.jpeg.length,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Accidant-Upscale-Backend': cached.backend,
            'X-Accidant-Upscale-Scale': cached.scale,
            'X-Accidant-Upscale-Size': cached.size,
            'X-Accidant-Upscale-Dark': cached.darkEnhanced ? '1' : '0',
            ...(cached.luminance ? { 'X-Accidant-Upscale-Luminance': cached.luminance } : {}),
          });
          response.end(cached.jpeg);
          return;
        }
        let jpeg: Buffer;
        if (!snapPrevious && url.searchParams.get('preview') === 'playback') {
          jpeg = await playbackPreviewFrame(file, offset, controller.signal);
        } else {
          jpeg = await previewFrame(file, offset);
        }
        response.writeHead(200, {'Content-Type':'image/jpeg','Content-Length':jpeg.length,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        response.end(jpeg);
      })().catch(error => {
        if (!response.destroyed && !controller.signal.aborted) errorResponse(response, error);
      }).finally(() => response.removeListener('close', disconnect));
      return;
    }

    if (url.pathname === '/api/local/frame-timeline' && method === 'POST') {
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      response.once('close', disconnect);
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as { videoId?: unknown };
        if (typeof body.videoId !== 'string' || !OPAQUE_ID_PATTERN.test(body.videoId)) {
          throw new HttpError(400, 'video_id_required', '请选择有效视频。');
        }
        const file = index.getMediaById(body.videoId);
        if (!file || file.kind !== 'video') {
          throw new HttpError(404, 'video_missing', '找不到源视频。');
        }
        await verifyVideo(file);
        return { videoId: file.id, offsets: await videoFrameOffsets(file.path, controller.signal) };
      })().then(
        (payload) => { if (!response.destroyed && !controller.signal.aborted) sendJson(response, 200, payload); },
        (error: unknown) => { if (!response.destroyed && !controller.signal.aborted) errorResponse(response, error); },
      ).finally(() => response.removeListener('close', disconnect));
      return;
    }

    if(url.pathname==='/api/local/export-range-info'&&method==='POST'){
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      response.once('close', disconnect);
      void (async()=>{
        const body=recordBody(await readJsonBody(request)) as {videoIds?:unknown};
        if(!Array.isArray(body.videoIds)||!body.videoIds.length||body.videoIds.length>20)throw new HttpError(400,'invalid_videos','请选择有效视频。');
        const files=body.videoIds.map(id=>{const f=typeof id==='string'?index.getMediaById(id):null;if(!f||f.kind!=='video')throw new HttpError(400,'invalid_video','视频不存在。');return f;});
        const concurrency = Math.min(4, files.length);
        const sources = Array.from<unknown, {id:string;name:string;sizeBytes:number;durationSeconds:number;startTime:string;keyframes:number[]}>(
          { length: files.length },
          () => undefined as never,
        );
        let cursor = 0;
        const worker = async () => {
          while (!controller.signal.aborted) {
            const indexAt = cursor++;
            if (indexAt >= files.length) return;
            const file = files[indexAt];
            const verified = await verifyVideo(file);
            if (controller.signal.aborted) return;
            const keyframes = await videoKeyframes(file.path, 'ffprobe', controller.signal);
            sources[indexAt] = { id: file.id, name: file.name, sizeBytes: file.size, ...verified, keyframes };
          }
        };
        await Promise.all(Array.from({ length: concurrency }, worker));
        return {sources:sources.sort((a,b)=>Date.parse(a.startTime)-Date.parse(b.startTime))};
      })().then(
        value=>{if (!response.destroyed && !controller.signal.aborted) sendJson(response,200,value);},
        error=>{if (!response.destroyed && !controller.signal.aborted) errorResponse(response,error);},
      ).finally(() => response.removeListener('close', disconnect));
      return;
    }

    if (url.pathname === '/api/local/plate-region' && method === 'POST') {
      const controller = new AbortController();
      const disconnected = () => { if (!response.writableEnded) controller.abort(); };
      response.once('close', disconnected);
      void (async () => {
        const body = recordBody(await readJsonBody(request)) as Record<string, unknown>;
        if (typeof body.photoId !== 'string' || typeof body.videoId !== 'string' ||
          typeof body.regionVideoId !== 'string' || typeof body.sourceFingerprint !== 'string' ||
          typeof body.offsetSeconds !== 'number' || !Number.isFinite(body.offsetSeconds))
          throw new HttpError(400, 'invalid_region', '请选择当前案件原片中的画面。');
        if (OPAQUE_ID_PATTERN.test(body.photoId))
          observation?.update({eventId:body.photoId,action:body.mode==='target'?'target':'region'},body.usage);
        let box;
        if (body.mode !== undefined && body.mode !== 'target') throw new HttpError(400, 'invalid_region', '识别方式无效。');
        const rawSr = body.superResolution;
        if (rawSr !== undefined && rawSr !== '4x' && rawSr !== '4x-hq' && rawSr !== 'off') {
          throw new HttpError(400, 'invalid_region', '超分模式无效。');
        }
        const rawDark = body.enhanceDark;
        if (rawDark !== undefined && rawDark !== 'auto' && typeof rawDark !== 'boolean') {
          throw new HttpError(400, 'invalid_region', '夜视增强参数无效。');
        }
        const superResolution = (rawSr as '4x' | '4x-hq' | 'off' | undefined) ?? '4x';
        const enhanceDark = (rawDark as boolean | 'auto' | undefined) ?? 'auto';
        try { box = regionBox(body.box, body.mode === 'target'); }
        catch { throw new HttpError(400, 'invalid_region', '请在原图上框选车辆或车牌所在区域。'); }
        const lease = plugins?.capture();
        try {
        const input = await analysisInputFromBody({ ...body, metadataOnly: true, enableAi: false, eventOffsetSeconds: 0, videoDurationSeconds: 1 }, index, await sourceForCase(lease?.snapshot, body.photoId));
        const source = input.contextVideos?.find(v => v.id === body.regionVideoId && v.fingerprint === body.sourceFingerprint);
        if (!source?.id || !source.fingerprint || body.offsetSeconds < 0 || body.offsetSeconds > source.durationSeconds)
          throw new HttpError(409, 'region_source_changed', '原片来源或时间已变化，请重新载入当前案件。');
        const configuredPrefix = readOnboardingSettings(index.getPreference(ONBOARDING_PREFERENCE_KEY)).platePrefix || undefined;
        const result = await recognizePlateRegion({ ...source, id: source.id, fingerprint: source.fingerprint }, body.offsetSeconds, box, {
          signal: controller.signal,
          target: body.mode === 'target',
          defaultRegionPrefix: configuredPrefix,
          superResolution,
          enhanceDark,
          upscale: upscaleFrameRegionWithHelper,
          coordinator: coordinator(lease?.snapshot),
        });
        const file = index.getMediaById(source.id);
        if (!file) throw new HttpError(409, 'region_source_changed', '原片已变化，请重新载入当前案件。');
        await verifyVideo(file);
        if (index.fingerprint(file) !== source.fingerprint)
          throw new HttpError(409, 'region_source_changed', '原片已变化，请重新载入当前案件。');
        observation?.update({count:result.candidates.length,...(!result.auxiliaryAvailable && body.mode==='target'
          ? {outcome:'skipped',reason:'unavailable'} : !result.candidates.length ? {outcome:'skipped',reason:'no_results'} : {})});
        if (result.platePlugins.length) bindAnalysis(body.photoId, {plate: result.platePlugins});
        return result;
        } finally {lease?.release();}
      })().then(payload => sendJson(response, 200, payload), error => {
        if (error instanceof HttpError && error.code==='region_source_changed')
          observation?.update({reason:'source_changed'});
        if (error instanceof HttpError) errorResponse(response, error);
        else sendJson(response, 422, { error: { code: 'region_recognition_failed', message: '局部识别未完成，可重新框选或手动填写号码。' } });
      }).finally(() => response.removeListener('close', disconnected));
      return;
    }

    const analysisProgressMatch=/^\/api\/local\/analysis-progress\/([a-f0-9-]{36})$/u.exec(url.pathname);
    if(analysisProgressMatch && method==='GET') {sendJson(response,200,analysisProgress.get(analysisProgressMatch[1])??null);return;}
    if (['/api/local/analyze-event','/api/local/recognize-plate-range'].includes(url.pathname) && method === 'POST') {
      const controller = new AbortController();
      const disconnected = () => { if (!response.writableEnded) controller.abort(); };
      response.once('close', disconnected);
      void (async () => {
        const body=recordBody(await readJsonBody(request)) as Record<string,unknown>;
        const progressId=typeof body.progressId==='string' && /^[a-f0-9-]{36}$/u.test(body.progressId)?body.progressId:null;
        observation?.update({
          ...(typeof body.photoId==='string' && OPAQUE_ID_PATTERN.test(body.photoId)?{eventId:body.photoId}:{}),
          ...(progressId?{commandId:progressId}:{}),
        },body.usage);
        const progress={label:'校验素材',startedAt:Date.now(),running:true};
        if(progressId) {
          for(const [key,value] of analysisProgress)if(!value.running && Date.now()-value.startedAt>300000)analysisProgress.delete(key);
          if(analysisProgress.has(progressId))throw new HttpError(409,'analysis_running','请勿重复发起同一分析任务。');
          if(analysisProgress.size>=64) {const done=[...analysisProgress].find(([,value])=>!value.running);if(done)analysisProgress.delete(done[0]);else throw new HttpError(429,'analysis_busy','分析任务较多，请稍后重试。');}
          analysisProgress.set(progressId,progress);
        }
        const lease = plugins?.capture();
        const snapshot = lease?.snapshot;
        const geo = snapshot && plugins ? new GeoRouter(snapshot, plugins.list()) : undefined;
        const plate = coordinator(snapshot);
        const preferredJudgmentId = plugins?.defaultBindings()['analysis.judgment@1'];
        const judgmentList = snapshot?.providers('analysis.judgment@1') ?? [];
        const judgment = (preferredJudgmentId ? judgmentList.find(entry => entry.ref.id === preferredJudgmentId) : undefined) ?? judgmentList[0];
        try {
          const caseId = String(body.photoId);
          const configuredPrefix = readOnboardingSettings(index.getPreference(ONBOARDING_PREFERENCE_KEY)).platePrefix || undefined;
          const input = await analysisInputFromBody(body, index, await sourceForCase(snapshot, caseId));
          if (body.detectWatermarkGps === true) input.detectWatermarkGps = true;
          input.plateCoordinator = plate;
          input.defaultRegionPrefix = configuredPrefix;
          if (snapshot) input.judgment = judgment?.capability ?? null;
          if (url.pathname==='/api/local/analyze-event') {
            if (input.metadataOnly) observation?.update({feature:'location',action:'load'});
            else if (input.enableAi) observation?.update({feature:'ai',action:'start'});
          }
          input.signal = controller.signal;
          const report=(value:{label:string;completed?:number;total?:number})=>{if(progressId)analysisProgress.set(progressId,{...progress,...value});};
          if(url.pathname==='/api/local/recognize-plate-range') {
            const range=body.range as import('../lib/export/selected-range.ts').ExportRange;
            if(!range||!Array.isArray(range.sourceVideoIds)||!range.sourceVideoIds.length||range.sourceVideoIds.length>20)throw new HttpError(400,'invalid_range','请选择有效的视频区间。');
            const sources=input.contextVideos!.map(video=>({...video,id:video.id!,fingerprint:video.fingerprint!}));
            const segments=rangeSegments(range,sources);
            const result = await recognizePlateRange(sources, segments, report, plate, controller.signal, configuredPrefix);
            if (result.platePlugins.length) bindAnalysis(caseId, {plate: result.platePlugins});
            return result;
          }
          if(!input.metadataOnly&&!input.evidence)throw new HttpError(400,'evidence_required','请先确认三张证据图，再识别车牌和研判。');
          if(input.metadataOnly&&input.enableAi)throw new HttpError(400,'evidence_required','请先确认三张证据图与目标车牌。');
          const measuredRevision=index.getReview(String(body.photoId))?.revision??null;
          try {
            let geocoded: PluginRef[] | undefined;
            const geocode = geo ? async (point: EventAnalysisInput['gps']) => {
              const result = await geo.reverseGeocode(point);
              if (point) geocoded = result.attempts;
              return result.location;
            } : legacyGeocode;
            const result = await analyzeEvent(input, report, geocode);
            bindAnalysis(caseId, {...(geocoded ? {geo: geocoded} : {}), ...(result.platePlugins ? {plate: result.platePlugins} : {}),
              ...(input.enableAi && judgment ? {judgment: [judgment.ref]} : {})});
            index.recordAnalysisMeasurement(String(body.photoId),result,input.metadataOnly?'context':input.enableAi?'ai':'ocr',measuredRevision);
            return result;}
          catch(error){const message=error instanceof Error && /^(请|选|证据|事发|关键|未配置|云端|AI|车牌)/u.test(error.message)?error.message:'分析服务暂不可用，请稍后重试。';throw new HttpError(422,'selected_analysis_failed',message);}
        }finally{lease?.release();if(progressId){const current=analysisProgress.get(progressId);if(current)current.running=false;}}
      })().then(
        (payload) => sendJson(response, 200, payload),
        (error: unknown) => errorResponse(response, error),
      ).finally(() => response.removeListener('close', disconnected));
      return;
    }

    const mediaMatch = /^\/api\/local\/media\/([^/]+)$/u.exec(url.pathname);
    if (mediaMatch && (method === 'GET' || method === 'HEAD')) {
      let opaqueId: string;
      try {
        opaqueId = decodeURIComponent(mediaMatch[1]);
      } catch {
        errorResponse(
          response,
          new HttpError(
            400,
            'invalid_media_id',
            'Media identifier is malformed.',
          ),
        );
        return;
      }
      void streamIndexedMedia(request, response, index, opaqueId, url.searchParams.get('source')).catch(
        (error: unknown) => errorResponse(response, error),
      );
      return;
    }

    next();
  });
  return ()=> {clearInterval(cleanupTimer);clearTimeout(firstCleanupTimer);manualArchives.stop();submissions.stop();tokenMonitor.stop();for(const controller of importControllers.values())controller.abort();};
}

/**
 * Local-development-only Vite middleware for native folder selection, scanning,
 * and authorized byte-range media streaming.
 */
export function localMediaPlugin(
  options: LocalMediaPluginOptions = {},
): Plugin {
  return {
    name: 'dashcam-desk-local-media',
    apply: 'serve',
    configureServer(server) {
      const databasePath = options.databasePath
        ? resolve(server.config.root, options.databasePath)
        : resolve(server.config.root, '.data', 'media-index.sqlite');
      const index = new MediaIndex(databasePath);
      const scanner = new MediaScanner(index);
      const stopRoutes=installRoutes(server, index, scanner, options);

      let closed = false;
      const closeIndex = (): void => {
        if (closed) return;
        closed = true;
        stopRoutes();
        index.close();
      };
      server.httpServer?.once('close', closeIndex);
      server.watcher.once('close', closeIndex);
    },
  };
}

export default localMediaPlugin;
