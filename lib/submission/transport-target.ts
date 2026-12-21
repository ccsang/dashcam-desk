/** Routing view of platform.transport@1 providers: stable provider IDs only, never session/secret data. */
export interface TransportCandidate {
  pluginId: string;
  materialId: string;
}

export interface SubmissionTransportRequest {
  jobId?: string;
  caseId: string;
  exportId: string;
  reconciles?: string;
  materialId?: string;
}

export interface ExportTransportSnapshot {
  transportId?: string;
  materialId?: string;
}

export type SubmissionTransportStatus = 'ready' | 'unavailable' | 'other_login';

export interface SubmissionTransportTarget {
  pluginId: string | null;
  materialId?: string;
  status: SubmissionTransportStatus;
}

export const LOCAL_ONLY_TARGET = 'local-only';
export const TARGET_TRANSPORT_UNAVAILABLE_MESSAGE =
  '已暂停：任务的目标提交插件未启用、无法确认或不是当前登录的提交插件，未发送材料。请在插件设置中处理后重试。';
export const TARGET_TRANSPORT_ENQUEUE_MESSAGE =
  '目标提交插件未启用、无法确认或不是当前登录的提交插件，未加入队列。';
export const SESSION_PROVIDER_SWITCHED_MESSAGE =
  '默认提交插件已切换，原登录只属于之前的提交插件，请为当前提交插件重新登录。';
export const PROVIDER_SWITCHED_DURING_CHECK_MESSAGE =
  '读取或检查期间默认提交插件已切换，请重新读取或检查。';

/** The host's single login channel: default material's transport, else the first active transport. */
export function loginTransport(
  transports: readonly TransportCandidate[],
  defaultMaterialId?: string,
): TransportCandidate | undefined {
  return (
    (defaultMaterialId
      ? transports.find((item) => item.materialId === defaultMaterialId)
      : undefined) ?? transports[0]
  );
}

/**
 * Precedence (first decisive step wins; mutable draft never overrides trusted snapshots):
 * 1. boundTransportId (persisted task snapshot, including inherited reconciles binding)
 * 2. exportSnapshot === 'unknown' (cannot verify export owner -> unavailable/pause)
 * 3. exportSnapshot.transportId
 * 4. exportSnapshot.materialId (exact mapping only)
 * 5. draft targetMaterialId (ignoring local-only sentinel; exact mapping only)
 * 6. active login transport
 */
export function resolveSubmissionTransportTarget(input: {
  transports: readonly TransportCandidate[];
  defaultMaterialId?: string;
  targetMaterialId?: string;
  boundTransportId?: string;
  exportSnapshot?: ExportTransportSnapshot | 'unknown';
}): SubmissionTransportTarget {
  const login = loginTransport(input.transports, input.defaultMaterialId);
  const draftMaterialId =
    input.targetMaterialId && input.targetMaterialId !== LOCAL_ONLY_TARGET
      ? input.targetMaterialId
      : undefined;

  let pluginId: string | null = null;
  let materialId: string | undefined;

  if (input.boundTransportId) {
    pluginId = input.boundTransportId;
    materialId = draftMaterialId;
  } else if (input.exportSnapshot === 'unknown') {
    return { pluginId: null, status: 'unavailable' };
  } else if (input.exportSnapshot?.transportId) {
    pluginId = input.exportSnapshot.transportId;
    materialId = input.exportSnapshot.materialId;
  } else if (input.exportSnapshot?.materialId) {
    materialId = input.exportSnapshot.materialId;
    pluginId =
      input.transports.find((item) => item.materialId === materialId)?.pluginId ?? null;
  } else if (draftMaterialId) {
    materialId = draftMaterialId;
    pluginId =
      input.transports.find((item) => item.materialId === draftMaterialId)?.pluginId ?? null;
  } else {
    pluginId = login?.pluginId ?? null;
  }

  const base = { pluginId, ...(materialId ? { materialId } : {}) };
  if (!pluginId || !input.transports.some((item) => item.pluginId === pluginId)) {
    return { ...base, status: 'unavailable' };
  }
  return { ...base, status: pluginId === login?.pluginId ? 'ready' : 'other_login' };
}

export type AuthRecovery =
  | { kind: 'login' }
  | { kind: 'plugin_settings'; reason: 'unavailable' | 'other_login' };

export function authRecoveryFor(target: SubmissionTransportTarget | undefined): AuthRecovery {
  if (target?.status === 'ready') return { kind: 'login' };
  return {
    kind: 'plugin_settings',
    reason: target?.status === 'other_login' ? 'other_login' : 'unavailable',
  };
}

export function authRecoveryMessage(recovery: AuthRecovery): string {
  if (recovery.kind === 'login') return '';
  return recovery.reason === 'other_login'
    ? '该任务属于另一个提交插件，当前登录只对默认提交插件有效。'
    : '该任务的提交插件未启用或已移除，未发送材料。';
}

export function showTransportLogin(input: {
  pluginId: string;
  provides: readonly string[];
  transportAvailable: boolean;
  loginTransportId: string | null;
}): boolean {
  return (
    input.transportAvailable &&
    input.provides.includes('platform.transport@1') &&
    input.loginTransportId === input.pluginId
  );
}
