import { chmodSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { renderCaseSummary } from '../export/case-summary.ts';
import { openReviewedUpload } from '../export/upload-review.ts';
import { formatVideoLimitMb } from '../export/upload-budget.ts';
import { openExportEvidence } from '../history/preview.ts';
import { wgs84ToGcj02 } from '../recognition/coordinates.ts';
import { resolveReviewedGps } from '../review/gps.ts';
import { formatReportLocation } from '../review/report-location.ts';
import { formatSummaryTime } from '../export/case-summary.ts';
import { isPlatformVehicleType, platformPlateNumber } from '../submission/catalog.ts';
import { submissionDescription } from '../submission/description.ts';
import { SubmissionError, type SubmissionJob, type SubmissionSession } from '../submission/types.ts';
import type { MediaIndex } from '../storage/media-index.ts';
import type { ReviewDraft } from '../review/document.ts';
import { parseLicenseTokenPayload } from './signature.ts';
import type {
  DesktopPluginManifest,
  LocalTokenReadResult,
  PlatformMaterial,
  PlatformTransport,
  PlatformTransportClient,
  PluginDefinition,
  PluginHealth,
} from './contracts.ts';

export interface HelperTimeoutOptions {
  /** Max time without any progress update before terminating the helper process. */
  idleTimeoutMs: number;
  /** Hard wall-clock ceiling even when progress heartbeats keep arriving. */
  maxTimeoutMs: number;
}

export const DEFAULT_HELPER_TIMEOUT: HelperTimeoutOptions = {
  idleTimeoutMs: 240_000,
  maxTimeoutMs: 240_000,
};

export const UPLOAD_HELPER_TIMEOUT: HelperTimeoutOptions = {
  idleTimeoutMs: 240_000,
  maxTimeoutMs: 1_800_000,
};

export const DEFAULT_ONLINE_VERIFY_TTL_MS = 5 * 60_000;
export const PRE_REFRESH_WINDOW_MS = 24 * 60 * 60_000;
export const HELPER_VERIFY_WINDOW_MS = 72 * 60 * 60_000;

export interface SignedHelperOptions {
  manifest: DesktopPluginManifest;
  binaryPath: string;
  getLicenseToken(): string | undefined;
  saveLicenseToken?(token: string): void;
  refreshLicenseToken?(): Promise<string | undefined>;
  getDeviceHash(): string;
  getLicenseVerifyUrl?(): string | undefined;
  onlineVerifyTtlMs?: number;
  mockTransportOrigin?: string;
  testCaFile?: string;
}

interface HelperResponse {
  ok?: boolean;
  data?: unknown;
  report?: Record<string, unknown>;
  health?: PluginHealth;
  refreshedToken?: string;
  record?: LocalTokenReadResult;
  removed?: number;
  error?: { kind?: string; message?: string; notSent?: boolean };
}

export function invokeHelper(
  binaryPath: string,
  payload: Record<string, unknown>,
  onProgress?: (percent: number, message: string) => void,
  timeout: number | HelperTimeoutOptions = DEFAULT_HELPER_TIMEOUT,
  testCaFile?: string,
): Promise<HelperResponse> {
  chmodSync(binaryPath, 0o700);
  const idleTimeoutMs = typeof timeout === 'number' ? timeout : timeout.idleTimeoutMs;
  const maxTimeoutMs = typeof timeout === 'number' ? timeout : Math.max(timeout.idleTimeoutMs, timeout.maxTimeoutMs);

  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(testCaFile ? { env: { ...process.env, MYGO_TEST_CA_FILE: testCaFile } } : {}),
    });
    const stdoutChunks: Buffer[] = [];
    const rl = createInterface({ input: child.stderr });
    let settled = false;
    let lastProgressMessage = '';
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let maxTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimers = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
    };

    const failTimeout = () => {
      if (settled) return;
      settled = true;
      clearTimers();
      rl.close();
      child.kill('SIGTERM');
      const forceKill = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, 3_000);
      forceKill.unref();
      const detail = lastProgressMessage ? `（停留在：${lastProgressMessage}）` : '';
      reject(new SubmissionError('transient', `插件辅助进程执行超时${detail}。`));
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(failTimeout, idleTimeoutMs);
    };

    resetIdleTimer();
    maxTimer = setTimeout(failTimeout, maxTimeoutMs);

    rl.on('line', (line) => {
      if (line.startsWith('PROGRESS:')) {
        try {
          const parsed = JSON.parse(line.slice('PROGRESS:'.length)) as { percent?: unknown; message?: unknown };
          if (typeof parsed.percent === 'number' && typeof parsed.message === 'string') {
            lastProgressMessage = parsed.message;
            resetIdleTimer();
            onProgress?.(parsed.percent, parsed.message);
          }
        } catch {
          /* Ignore malformed progress lines. */
        }
      }
    });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      rl.close();
      reject(error);
    });

    child.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimers();
      rl.close();
      const raw = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (!raw) {
        reject(new SubmissionError('failed', '插件未返回有效结果。'));
        return;
      }
      try {
        resolve(JSON.parse(raw) as HelperResponse);
      } catch {
        reject(new SubmissionError('failed', '插件输出格式无效。'));
      }
    });

    child.stdin.end(JSON.stringify(payload));
  });
}

const LOCAL_PREFLIGHT_ERROR_RE =
  /^(?:授权票据|未激活授权码|授权已失效|该激活码|当前设备|缺少 post 请求参数|缺少 upload 请求参数|请求格式无效|不支持的插件操作)/u;

function isLocalPreflightHelperError(message: string, explicitNotSent?: boolean): boolean {
  return explicitNotSent === true || LOCAL_PREFLIGHT_ERROR_RE.test(message);
}

function unwrapHelperError(res: HelperResponse): never {
  const kind = res.error?.kind;
  const message = res.error?.message || '插件执行失败。';
  const notSent = isLocalPreflightHelperError(message, res.error?.notSent);
  if (kind === 'auth' || kind === 'expired' || kind === 'transient' || kind === 'uncertain' || kind === 'failed') {
    throw new SubmissionError(kind, message, notSent ? { notSent: true } : undefined);
  }
  throw new Error(message);
}

/**
 * Host adapter for officially Ed25519-signed native helper binaries (`runtime: 'trusted-signed'`).
 * Contains zero platform-specific URLs, protocols, or credentials; all domain transport runs inside
 * the verified binary with license token verification and host-checked file paths.
 */
export function signedHelperDefinition(options: SignedHelperOptions): PluginDefinition {
  const { manifest, binaryPath } = options;
  const onlineVerifyTtlMs = Math.max(0, options.onlineVerifyTtlMs ?? DEFAULT_ONLINE_VERIFY_TTL_MS);
  let lastOnlineVerify: { key: string; at: number } | null = null;

  const tokenExpiryMs = (token: string): number | null => {
    const payload = parseLicenseTokenPayload(token);
    if (!payload) return null;
    const expMs = Date.parse(payload.exp);
    return Number.isFinite(expMs) ? expMs : null;
  };

  const resolveAuthInput = async (forceOnline = false) => {
    let licenseToken = options.getLicenseToken() ?? '';
    const deviceHash = options.getDeviceHash();
    const verifyUrl = options.getLicenseVerifyUrl?.();
    let refreshedByHost = false;
    let expMs = tokenExpiryMs(licenseToken);
    if (
      expMs !== null &&
      expMs <= Date.now() + PRE_REFRESH_WINDOW_MS &&
      options.refreshLicenseToken
    ) {
      const refreshed = await options.refreshLicenseToken();
      if (typeof refreshed === 'string' && refreshed.trim()) {
        licenseToken = refreshed.trim();
        expMs = tokenExpiryMs(licenseToken);
        refreshedByHost = true;
        if (verifyUrl) {
          lastOnlineVerify = {
            key: `${licenseToken}|${deviceHash}|${verifyUrl}`,
            at: Date.now(),
          };
        }
      }
    }
    const key = verifyUrl ? `${licenseToken}|${deviceHash}|${verifyUrl}` : '';
    const now = Date.now();
    const needsHelperVerify = expMs !== null && expMs <= now + HELPER_VERIFY_WINDOW_MS;
    const fresh =
      !forceOnline &&
      !needsHelperVerify &&
      onlineVerifyTtlMs > 0 &&
      Boolean(key) &&
      lastOnlineVerify !== null &&
      lastOnlineVerify.key === key &&
      now - lastOnlineVerify.at < onlineVerifyTtlMs;
    const includeVerifyUrl = Boolean(verifyUrl) && !fresh;
    return {
      input: {
        licenseToken,
        deviceHash,
        ...(includeVerifyUrl ? { licenseVerifyUrl: verifyUrl } : {}),
      },
      includeVerifyUrl,
      refreshedByHost,
      key,
      deviceHash,
      verifyUrl,
    };
  };

  const persistRefreshedToken = (res: HelperResponse) => {
    if (typeof res.refreshedToken === 'string' && res.refreshedToken.trim() && options.saveLicenseToken) {
      options.saveLicenseToken(res.refreshedToken.trim());
    }
  };

  const recordVerifyOutcome = (
    auth: Awaited<ReturnType<typeof resolveAuthInput>>,
    ok: boolean,
    refreshedToken?: string,
  ) => {
    if (!ok) {
      if (auth.includeVerifyUrl) lastOnlineVerify = null;
      return;
    }
    if (auth.includeVerifyUrl && auth.verifyUrl) {
      const effectiveToken = refreshedToken || auth.input.licenseToken;
      lastOnlineVerify = {
        key: `${effectiveToken}|${auth.deviceHash}|${auth.verifyUrl}`,
        at: Date.now(),
      };
    }
  };

  const platformMaterial: PlatformMaterial | undefined =
    manifest.provides.includes('platform.material@1') && manifest.materialSpec
      ? {
          channel: manifest.materialSpec.channel,
          requireReadablePlate: manifest.materialSpec.requireReadablePlate,
          evidenceRoles: ['before', 'during', 'after'],
          maxBytes: manifest.materialSpec.maxBytes ?? undefined,
          maxFps: manifest.materialSpec.maxFps,
          maxDurationSeconds: manifest.materialSpec.maxDurationSeconds,
          minDurationSeconds: manifest.materialSpec.minDurationSeconds,
          minVideoBitrate1080p: manifest.materialSpec.minVideoBitrate1080p,
          ssimFloor: manifest.materialSpec.ssimFloor,
          audioBitrate: manifest.materialSpec.audioBitrate,
          codecs: manifest.materialSpec.codecs,
          coordinates: manifest.materialSpec.coordinates,
          deadlineMs: manifest.materialSpec.deadlineMs,
          renderReport(summary, note) {
            const base = renderCaseSummary(summary);
            const footer = manifest.materialSpec?.reportFooter ? `\n${manifest.materialSpec.reportFooter}` : '';
            const extra = note ? `\n备注：${note}` : '';
            return `${base}${footer}${extra}\n`;
          },
        }
      : undefined;

  const platformTransport: PlatformTransport | undefined = manifest.provides.includes('platform.transport@1')
    ? {
        materialId: manifest.id,
        displayName: manifest.name,
        channel: manifest.materialSpec?.channel ?? manifest.id,
        maxBytes: manifest.materialSpec?.maxBytes ?? undefined,
        profileNamespace: manifest.id,
        ...(manifest.onboarding ? { onboarding: manifest.onboarding } : {}),
        client(session: SubmissionSession): PlatformTransportClient {
          return {
            session,
            async post(path, body, upload = false, deadline) {
              if (body instanceof FormData) {
                throw new SubmissionError('failed', '原生提交插件请通过 upload 能力上传二进制分片。');
              }
              const maxAttempts = path === 'report/submit' ? 1 : 3;
              for (let attempt = 1; ; attempt++) {
                const auth = await resolveAuthInput(false);
                const res = await invokeHelper(
                  binaryPath,
                  {
                    action: 'post',
                    ...auth.input,
                    post: {
                      path,
                      session,
                      ...(options.mockTransportOrigin ? { origin: options.mockTransportOrigin } : {}),
                      body,
                      upload,
                      ...(deadline !== undefined ? { deadlineMs: deadline } : {}),
                    },
                  },
                  undefined,
                  undefined,
                  options.testCaFile,
                );
                persistRefreshedToken(res);
                recordVerifyOutcome(auth, Boolean(res.ok), res.refreshedToken);
                if (res.ok) return res.data;
                const canRetry =
                  attempt < maxAttempts &&
                  res.error?.kind === 'transient' &&
                  (deadline === undefined || deadline - Date.now() > 2_000);
                if (!canRetry) unwrapHelperError(res);
                await new Promise<void>((resolve) => setTimeout(resolve, 250));
              }
            },
          };
        },
        async upload(
          index: MediaIndex,
          job: SubmissionJob,
          draft: ReviewDraft,
          client: PlatformTransportClient,
          progress: (value: number, message: string) => void,
        ) {
          if (!isPlatformVehicleType(job.carType)) {
            throw new SubmissionError('failed', '请先确认车辆类型。');
          }
          const gps = resolveReviewedGps(draft.gps);
          if (!gps || !draft.gps?.confirmed) {
            throw new SubmissionError('failed', '请先确认举报位置。');
          }
          const coords =
            manifest.materialSpec?.coordinates === 'GCJ-02'
              ? wgs84ToGcj02(gps.latitude, gps.longitude)
              : { latitude: gps.latitude, longitude: gps.longitude };
          const maxBytes = manifest.materialSpec?.maxBytes ?? null;
          const file = await openReviewedUpload(index, job.caseId, job.exportId);
          let videoBytes = 0;
          try {
            videoBytes = file.info.size;
            if (videoBytes <= 0) {
              throw new SubmissionError('failed', '提交视频为空，请重新导出。');
            }
            if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && videoBytes >= maxBytes) {
              throw new SubmissionError(
                'failed',
                `提交视频超过${manifest.name} ${formatVideoLimitMb(maxBytes)} 上限，请按${manifest.name}规则重新导出。`,
              );
            }
          } finally {
            await file.handle.close();
          }

          const images: Array<{ role: 'before' | 'during' | 'after'; path: string; mimeType: string; sizeBytes: number }> = [];
          for (const role of ['before', 'during', 'after'] as const) {
            const img = await openExportEvidence(index, job.caseId, job.exportId, role);
            images.push({ role, path: img.path, mimeType: img.mimeType, sizeBytes: img.sizeBytes });
          }

          const location = formatReportLocation(draft.fields);
          const reportBase: Record<string, unknown> = {
            car_num: platformPlateNumber(draft.fields.plate),
            car_type: job.carType,
            ...(job.type === 99 ? { description: submissionDescription(draft.fields, job.type, job.description) } : {}),
            display_location: location,
            location,
            illegal_time: formatSummaryTime(job.eventTime),
            type: job.type,
            evidence_type: 1,
            source: '1',
          };

          const auth = await resolveAuthInput(false);
          const res = await invokeHelper(
            binaryPath,
            {
              action: 'upload',
              ...auth.input,
              upload: {
                ...(options.mockTransportOrigin ? { origin: options.mockTransportOrigin } : {}),
                session: client.session,
                videoPath: file.path,
                videoBytes,
                images,
                coordinates: { gpsx: coords.longitude, gpsy: coords.latitude },
                reportBase,
              },
            },
            progress,
            UPLOAD_HELPER_TIMEOUT,
            options.testCaFile,
          );
          persistRefreshedToken(res);
          recordVerifyOutcome(auth, Boolean(res.ok && res.report), res.refreshedToken);
          if (!res.ok || !res.report) unwrapHelperError(res);
          return res.report;
        },
        async readLocalToken(readOptions) {
          const auth = await resolveAuthInput(false);
          const res = await invokeHelper(
            binaryPath,
            {
              action: 'read-local-token',
              ...auth.input,
              ...(readOptions?.profilesRoot ? { profilesRoot: readOptions.profilesRoot } : {}),
            },
            undefined,
            undefined,
            options.testCaFile,
          );
          persistRefreshedToken(res);
          if (!res.ok || !res.record) unwrapHelperError(res);
          return res.record;
        },
        async clearLocalToken(clearOptions) {
          const auth = await resolveAuthInput(false);
          const res = await invokeHelper(
            binaryPath,
            {
              action: 'clear-local-token',
              ...auth.input,
              ...(clearOptions?.profilesRoot ? { profilesRoot: clearOptions.profilesRoot } : {}),
              ...(clearOptions?.requireWeChatStopped !== undefined
                ? { requireWeChatStopped: clearOptions.requireWeChatStopped }
                : {}),
            },
            undefined,
            undefined,
            options.testCaFile,
          );
          persistRefreshedToken(res);
          if (!res.ok) unwrapHelperError(res);
          return { removed: Number(res.removed ?? 0) };
        },
      }
    : undefined;

  return {
    manifest,
    apply() {
      return {
        extensions: {
          ...(platformMaterial ? { 'platform.material@1': platformMaterial } : {}),
          ...(platformTransport ? { 'platform.transport@1': platformTransport } : {}),
        },
      };
    },
    async healthCheck() {
      const auth = await resolveAuthInput(true);
      const res = await invokeHelper(
        binaryPath,
        {
          action: 'health',
          ...auth.input,
        },
        undefined,
        undefined,
        options.testCaFile,
      );
      persistRefreshedToken(res);
      const healthOk = res.health ? Boolean(res.health.ok) : Boolean(res.ok);
      recordVerifyOutcome(auth, healthOk, res.refreshedToken);
      if (res.health) return res.health;
      if (!res.ok) return { ok: false, status: 'unavailable', message: res.error?.message || '插件检查失败。' };
      return { ok: true, status: 'ready', message: '插件可用。' };
    },
  };
}
