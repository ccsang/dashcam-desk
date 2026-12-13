'use client';
import {
  deskClientVersion, type UsageSource, type OperationKind, type UsageIdentity, type UsageReason,
  type UsageFeature, type UsageAction, type UsageEvent,
} from './schema.ts';

function sessionId() {
  const key = 'case-telemetry-session';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
  }
  return id;
}

type Visit = {id: string; started: number; featureBits?: number};
const visits = new Map<string, Visit>();
export function beginUsageVisit(eventId: string, featureBits?: number) {
  const visit = {id:crypto.randomUUID(), started:performance.now(), featureBits};
  visits.set(eventId, visit);
  return visit.id;
}
export interface VisitHandoff {previousVisitId:string;started:number}
export function usageHandoff(eventId: string): VisitHandoff | undefined {
  const visit = visits.get(eventId);
  return visit && {previousVisitId:visit.id,started:visit.started};
}
export function endUsageVisit(eventId: string, visitId: string) {
  if (visits.get(eventId)?.id === visitId) visits.delete(eventId);
}
export function usageIdentity(eventId: string, source?: UsageSource): UsageIdentity | undefined {
  try {
    const visit = visits.get(eventId);
    const kind = source ?? (visit ? 'workbench' : 'library');
    return {sessionId:sessionId(), clientVersion:deskClientVersion, source:kind,
      ...(kind === 'workbench' && visit ? {visitId:visit.id, featureBits:visit.featureBits} : {})};
  } catch { return undefined; }
}
const batchLimit = 32;
const pendingLimit = 512;
const telemetryUrl = '/api/local/telemetry';
let pending: Array<Record<string, unknown>> = [];
let inFlight: Array<Record<string, unknown>> = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let retryAfter = 500;
let dropped = 0;
const idleCallbacks = new Set<() => void>();
function scheduleDelivery(delay: number) {
  if (timer !== undefined || inFlight.length || !pending.length) return;
  timer = setTimeout(() => {
    timer = undefined;
    void deliver();
  }, delay);
}
async function deliver() {
  inFlight = pending.splice(0, batchLimit);
  let delay = 60;
  try {
    const response = await fetch(telemetryUrl, {method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({events:inFlight}), priority:'low',signal:AbortSignal.timeout(10_000)});
    if (response.status === 400 || response.status === 413) {
      dropped += inFlight.length;
    } else if (!response.ok) {
      throw Error('Telemetry delivery deferred');
    } else {
      const receipt = await response.json().catch(() => null) as {rejected?:unknown} | null;
      if (typeof receipt?.rejected === 'number' && Number.isSafeInteger(receipt.rejected))
        dropped += Math.min(inFlight.length, Math.max(0, receipt.rejected));
    }
    retryAfter = 500;
  } catch {
    pending = [...inFlight, ...pending];
    if (pending.length > pendingLimit) {
      dropped += pending.length - pendingLimit;
      pending.length = pendingLimit;
    }
    delay = retryAfter;
    retryAfter = Math.min(10_000, retryAfter * 2);
  } finally {
    inFlight = [];
    if (!pending.length) for (const done of idleCallbacks) done();
    scheduleDelivery(delay);
  }
}
function beaconPending() {
  if (typeof navigator.sendBeacon !== 'function') return;
  const remaining = [...inFlight, ...pending];
  // Keep both the request body and the browser's total keepalive quota bounded.
  let queuedBytes = 0;
  for (let i = 0; i < remaining.length; i += batchLimit) {
    const body = new Blob([JSON.stringify({events:remaining.slice(i, i+batchLimit)})],{type:'application/json'});
    if (queuedBytes + body.size > 60_000 || !navigator.sendBeacon(telemetryUrl,body)) break;
    queuedBytes += body.size;
  }
}
export function flushUsage(timeoutMs = 200) {
  if (!pending.length && !inFlight.length) return Promise.resolve();
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  scheduleDelivery(0);
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timeout);
      idleCallbacks.delete(done);
      resolve();
    };
    const timeout = setTimeout(done, Math.max(0, timeoutMs));
    idleCallbacks.add(done);
  });
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', beaconPending);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushUsage();
  });
}
function sendUsage(name: string, eventId: string, identity: UsageIdentity | undefined, visit: Visit | undefined, data: Record<string, unknown>) {
  if (!identity) return;
  const elapsedMs = visit && identity.visitId === visit.id ? performance.now() - visit.started : undefined;
  const occurredAt = new Date().toISOString();
  if (dropped && pending.length < pendingLimit - 1) {
    pending.push({name:'telemetry_dropped',eventId:'desktop',sessionId:identity.sessionId,clientVersion:deskClientVersion,
      count:dropped,occurredAt,eventKey:crypto.randomUUID()});
    dropped = 0;
  }
  pending.push({name, eventId, ...identity, elapsedMs, ...data, occurredAt, eventKey:crypto.randomUUID()});
  if (pending.length > pendingLimit) {
    pending.shift();
    dropped++;
  }
  scheduleDelivery(60);
}
export function logUsage(name: string, eventId: string, data: Record<string, unknown> = {}) {
  sendUsage(name, eventId, usageIdentity(eventId, data.source as UsageSource | undefined), visits.get(eventId), data);
}

type WorkflowDetails = Pick<UsageEvent,'source'|'count'|'counts'|'outcome'|'reason'|'issues'|'trigger'|'taskState'|'commandId'|'revision'|'durationMs'|'role'>;
export function featureUsed(feature: UsageFeature, action: UsageAction, eventId = 'desktop', details: WorkflowDetails = {}) {
  logUsage('feature_interaction',eventId,{feature,action,...details});
}

export async function measuredWorkflow<T>(
  feature: UsageFeature, action: UsageAction, eventId: string, task: () => Promise<T>,
  details: WorkflowDetails = {}, summarize?: (value:T)=>WorkflowDetails,
) {
  const started = performance.now(), visit = visits.get(eventId), identity = usageIdentity(eventId, details.source);
  const context = {feature,action,...details,operationId:crypto.randomUUID()};
  const finish = (extra:WorkflowDetails) => sendUsage('workflow_result',eventId,identity,visit,
    {...context,outcome:'success',...extra,durationMs:performance.now()-started});
  sendUsage('workflow_start',eventId,identity,visit,context);
  try {
    const value = await task();
    let summary: WorkflowDetails = {};
    try { summary = summarize?.(value) ?? {}; } catch { /* Projection is optional. */ }
    finish(summary);
    return value;
  } catch (error) {
    const cancelled = error instanceof DOMException && error.name === 'AbortError';
    finish({outcome:cancelled?'cancelled':'failed',reason:cancelled?undefined:error instanceof UsageOperationError?error.reason:'request_error'});
    throw error;
  }
}

export class UsageOperationError extends Error {
  readonly reason: UsageReason;
  constructor(message: string, reason: UsageReason) {
    super(message);
    this.reason = reason;
  }
}
export async function measuredOperation<T>(eventId: string, operation: OperationKind, task: () => Promise<T>, data: Record<string, unknown> = {}, details?: (value:T)=>Record<string, unknown>) {
  const started = performance.now(), visit = visits.get(eventId), identity = usageIdentity(eventId, data.source as UsageSource | undefined);
  const context = {...data, operation, operationId:crypto.randomUUID()};
  const emit = (name:string, info:Record<string, unknown> = {}) => sendUsage(name,eventId,identity,visit,{...context,...info});
  emit('operation_start');
  try {
    const value = await task();
    let extra: Record<string, unknown> = {};
    try { extra = details?.(value) ?? {}; } catch { /* Measurement projection is optional. */ }
    emit(extra.failed ? 'operation_failed' : 'operation_complete', {durationMs:performance.now()-started,...extra});
    return value;
  } catch (error) {
    const cancelled = error instanceof DOMException && error.name === 'AbortError';
    const reason = cancelled ? undefined : error instanceof UsageOperationError ? error.reason : 'request_error';
    emit(cancelled ? 'operation_cancelled' : 'operation_failed', {durationMs:performance.now()-started, reason});
    throw error;
  }
}
export async function measuredFetch(url: string, options: RequestInit, eventId: string, stage: 'analysis' | 'export', data: Record<string, unknown> = {}) {
  const started = performance.now(), visit = visits.get(eventId), identity = usageIdentity(eventId);
  const operation = (data.operation as OperationKind | undefined) ?? (stage === 'export' ? 'export' : 'ocr');
  let stages: unknown, cache: unknown;
  const emit = (ok: boolean) => sendUsage(`${stage}_${ok ? 'complete' : 'failed'}`, eventId, identity, visit,
    {...data,durationMs:performance.now()-started,stages,cache});
  try {
    return await measuredOperation(eventId, operation, async () => {
      const response = await fetch(url, options);
      try {
        if (stage === 'analysis') {
          const payload = await response.clone().json() as {timingsMs?:unknown;cacheCounts?:unknown};
          stages = payload.timingsMs;
          cache = payload.cacheCounts;
        }
      } catch { /* The response remains available to the caller. */ }
      emit(response.ok);
      return response;
    }, data, response => ({failed:!response.ok,reason:response.ok ? undefined : 'request_error',stages,cache}));
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) emit(false);
    throw error;
  }
}
