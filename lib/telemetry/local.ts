import {appendFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {usageNames,operationKinds,reviewSteps,timingNames,cacheCountNames,usageActions,usageSources,usageReasons,usageFeatures,
  usageOutcomes,usageTaskStates,usageTriggers,workflowCounts,reviewIssueIds,usageIdPattern,usageVersionPattern,parseUsageFeatureBits} from './schema.ts';
export { parseUsageIdentity } from './schema.ts';
export function parseTelemetry(value:unknown){
 const v=value as Record<string,unknown>;if(!v||!usageNames.includes(v.name as typeof usageNames[number])||typeof v.eventId!=='string'||!usageIdPattern.test(v.eventId)||typeof v.sessionId!=='string'||!usageIdPattern.test(v.sessionId))throw Error('埋点格式无效');
 const r:Record<string,unknown>={name:v.name,eventId:v.eventId,sessionId:v.sessionId};
 if(typeof v.clientVersion==='string' && usageVersionPattern.test(v.clientVersion))r.clientVersion=v.clientVersion;
 if(typeof v.occurredAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(v.occurredAt) && Number.isFinite(Date.parse(v.occurredAt)))r.occurredAt=v.occurredAt;
 if((usageSources as readonly unknown[]).includes(v.source))r.source=v.source;
 if((usageActions as readonly unknown[]).includes(v.action))r.action=v.action;
 if(typeof v.feature==='string' && Object.hasOwn(usageFeatures,v.feature))r.feature=v.feature;
 if((usageOutcomes as readonly unknown[]).includes(v.outcome))r.outcome=v.outcome;
 if((usageTriggers as readonly unknown[]).includes(v.trigger))r.trigger=v.trigger;
 for(const key of ['taskState','previousState'])if((usageTaskStates as readonly unknown[]).includes(v[key]))r[key]=v[key];
 if(v.role==='before'||v.role==='during'||v.role==='after')r.role=v.role;
 if((usageReasons as readonly unknown[]).includes(v.reason))r.reason=v.reason;
 for (const key of ['commandId', 'relatedCommandId']) {
   const id = v[key];
   if (typeof id === 'string' && /^[0-9a-f]{32}$|^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id)) r[key] = id;
 }
 if(typeof v.materialHash==='string'&&/^[0-9a-f]{64}$/i.test(v.materialHash))r.materialHash=v.materialHash;
 if(parseUsageFeatureBits(v.featureBits) !== undefined)r.featureBits=v.featureBits;
 if(typeof v.durationMs==='number'&&Number.isFinite(v.durationMs)&&v.durationMs>=0&&v.durationMs<=86400000)r.durationMs=Math.round(v.durationMs);
 if(typeof v.elapsedMs==='number'&&Number.isFinite(v.elapsedMs)&&v.elapsedMs>=0&&v.elapsedMs<=86400000)r.elapsedMs=Math.round(v.elapsedMs);
 for(const key of ['visitId','operationId','previousVisitId','eventKey'])if(typeof v[key]==='string'&&usageIdPattern.test(v[key]))r[key]=v[key];
 if(operationKinds.includes(v.operation as typeof operationKinds[number]))r.operation=v.operation;
 if(reviewSteps.includes(v.step as typeof reviewSteps[number]))r.step=v.step;
 for(const key of ['revision','round'])if(Number.isSafeInteger(v[key])&&Number(v[key])>=0)r[key]=v[key];
 if(v.editMethod==='typing'||v.editMethod==='candidate'||v.editMethod==='frame')r.editMethod=v.editMethod;
 if(typeof v.field==='string'&&['plate','road','province','city','district','direction','nearbyIntersection','violationType','violationCode','eventTime','gps','evidence'].includes(v.field))r.field=v.field;
 if(typeof v.count==='number'&&Number.isSafeInteger(v.count)&&v.count>=0&&v.count<=1_000_000)r.count=v.count;
 if(v.counts&&typeof v.counts==='object')r.counts=Object.fromEntries(Object.entries(v.counts).filter(([k,n])=>
   (workflowCounts as readonly string[]).includes(k)&&Number.isSafeInteger(n)&&Number(n)>=0&&Number(n)<=1_000_000));
 if(Array.isArray(v.issues))r.issues=reviewIssueIds.filter(id=>(v.issues as unknown[]).includes(id));
 if(v.stages&&typeof v.stages==='object')r.stages=Object.fromEntries(Object.entries(v.stages).filter(([k,n])=>(timingNames as readonly string[]).includes(k)&&typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=86400000));
 if(v.cache&&typeof v.cache==='object')r.cache=Object.fromEntries(Object.entries(v.cache).filter(([k,n])=>(cacheCountNames as readonly string[]).includes(k)&&Number.isSafeInteger(n)&&Number(n)>=0&&Number(n)<=10000));
 return r;
}
const pendingWrites = new Map<string, Promise<void>>();

export async function recordTelemetry(value: unknown, root = resolve(process.env.LOCAL_TELEMETRY_ROOT ?? '.data/telemetry')) {
  const envelope = value as {events?:unknown} | null;
  const input = envelope?.events === undefined ? [value] : envelope.events;
  if (!Array.isArray(input) || !input.length || input.length > 64) throw Error('埋点批次格式无效');
  const events = input.flatMap(row => {
    try { return [parseTelemetry(row)]; } catch { return []; }
  });
  if (!events.length) throw Error('埋点格式无效');
  const receivedAt = new Date().toISOString();
  const now = Date.parse(receivedAt);
  const lines = events.map(event => {
    const occurred = typeof event.occurredAt === 'string' ? Date.parse(event.occurredAt) : NaN;
    if (!Number.isFinite(occurred) || occurred > now+300_000 || occurred < now-3*86_400_000) delete event.occurredAt;
    return JSON.stringify({schemaVersion:event.feature || event.occurredAt ? 3 : event.clientVersion ? 2 : 1,receivedAt,...event});
  });
  // Preserve transition order even when several states are saved in the same millisecond.
  const file = join(root, receivedAt.slice(0,10)+'.jsonl');
  const previous = pendingWrites.get(file);
  const write = (previous?.catch(() => {}) ?? Promise.resolve()).then(async () => {
    await mkdir(root,{recursive:true});
    await appendFile(file,lines.join('\n')+'\n');
  });
  pendingWrites.set(file, write);
  try {
    await write;
  } finally {
    if (pendingWrites.get(file) === write) pendingWrites.delete(file);
  }
  return {accepted:events.length, rejected:input.length-events.length};
}
