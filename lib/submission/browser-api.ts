import type {
  ManualArchiveJob,
  ManualArchivePreview,
} from '../history/archive-queue';
import type { SessionCheckResult, SessionProfilePreview } from './check-session';
import type { TransportOnboardingSpec } from '../plugins/contracts';
import type { SubmissionTransportTarget } from './transport-target';
import type { TokenWatchState } from './local-token-monitor';
import type { SubmissionJob } from './types';
import type { PlatformViolationType } from './catalog';
import type { ArchiveProgressDismissals } from '../history/archive-progress';
import type { SubmissionTokenView } from './token-view';

export type SubmissionPreview = {
  caseId: string;
  plate: string;
  violationCode: string;
  violationType: string;
  location: string;
  type?: PlatformViolationType;
  deadline: string | null;
};
export interface TransportOnboardingInfo {
  pluginId: string;
  displayName: string;
  supportsLocalRead: boolean;
  supportsClearLocal: boolean;
  onboarding: TransportOnboardingSpec | null;
}
export interface SubmissionApiResult {
  jobs: SubmissionJob[];
  archiveJobs?: ManualArchiveJob[];
  archiveProgressDismissals?: ArchiveProgressDismissals;
  archivePreview?: ManualArchivePreview[];
  check?: SessionCheckResult & { profileReady?: boolean };
  sourcePath?: string | null;
  logs?: string[];
  profilesRoot?: string | null;
  saved?: boolean;
  ok?: boolean;
  profileSaved?: boolean;
  localReadProblem?: string | null;
  localReadError?: { code: string; message: string } | null;
  preview?: SubmissionPreview[];
  transportAvailable?: boolean;
  transportOnboarding?: TransportOnboardingInfo | null;
  transportTargets?: Record<string, SubmissionTransportTarget>;
  auth: {
    ready: boolean;
    providerId?: string | null;
    profileReady?: boolean;
    profilePreview?: SessionProfilePreview | null;
  };
  tokenWatch?: TokenWatchState;
  tokenView?: SubmissionTokenView;
  removed?: number;
  error?: { code?: string; message: string };
}
export class SubmissionApiError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'SubmissionApiError';
    this.code = code;
  }
}
export async function submissionApi(
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  signal?: AbortSignal,
): Promise<SubmissionApiResult> {
  const response = await fetch('/api/local/submission-queue' + path, {
    method,
    headers: body ? { 'content-type': 'application/json',
      ...(path === '/session/token/view' ? { 'x-accidant-token-view': '1' } : {}) } : undefined,
    cache: path === '/session/token/view' ? 'no-store' : 'default',
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.any([
      AbortSignal.timeout(path.startsWith('/session') ? 40000 : 15000),
      ...(signal ? [signal] : []),
    ]),
  });
  const result = (await response.json()) as SubmissionApiResult;
  if (!response.ok) throw new SubmissionApiError(result.error?.message ?? '操作失败', result.error?.code);
  return result;
}
