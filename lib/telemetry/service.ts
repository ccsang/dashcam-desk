import type { ServerResponse } from 'node:http';
import { parseUsageIdentity, recordTelemetry } from './local.ts';
import type { UsageAction, UsageEvent, UsageFeature, UsageReason } from './schema.ts';

type Route = [method: string, path: string, feature: UsageFeature, action: UsageAction];
const routes: Route[] = [
  ['POST','scan','import','match'],
  ['POST','pick-directory','import','select'],
  ['DELETE','imports/:id','import','cancel'],
  ['GET','history','library','load'],
  ['GET','history/:id','case_detail','load'],
  ['POST','history/queue/next','navigation','next'],
  ['GET','history/queue','navigation','queue'],
  ['POST','history/:id/command','case_detail','change'],
  ['POST','history/:id/additional-case','case_detail','additional_case'],
  ['PUT','history/:id/submission','submission','submit'],
  ['GET','history/:id/offline-report','offline','view'],
  ['POST','video-clock/:id','import','calibrate'],
  ['POST','location','location','load'],
  ['POST','location/search','location','search'],
  ['POST','export-range-info','source_video','range'],
  ['POST','analyze-event','plate','three_frames'],
  ['POST','recognize-plate-range','plate','range'],
  ['POST','plate-region','plate','region'],
  ['PUT','reviews/:id','review_save','save'],
  ['POST','export-case','export','confirm'],
  ['POST','exports/:id/:version/quality','output','quality'],
  ['POST','submission-queue','submission','queue'],
  ['POST','submission-queue/preview','submission','preview'],
  ['POST','submission-queue/:job/action','tasks','change'],
  ['POST','submission-queue/session/check','login','session_check'],
  ['POST','submission-queue/session/local-check','login','session_check'],
  ['POST','submission-queue/session/token','login','session_update'],
  ['POST','submission-queue/session','login','session_update'],
  ['DELETE','submission-queue/session','login','close'],
  ['POST','submission-queue/session/local-clear','login','token_clear'],
  ['POST','submission-queue/session/token/view','login','token_view'],
  ['POST','submission-queue/session/watch/start','login','watch'],
  ['POST','submission-queue/session/watch/stop','login','stop'],
  ['POST','history/:id/export/:version/attachments','receipt','attach'],
  ['POST','history/:id/export/:version/archive','archive','save'],
  ['POST','history/:id/export/:version/archive/cleanup','archive','cleanup'],
  ['POST','history/:id/export/:version/archive/delete','archive','delete'],
  ['GET','history/:id/export/:version/archive/download','archive','download'],
  ['POST','submission-queue/archive/preview','archive','preview'],
  ['POST','submission-queue/archive','archive','queue'],
  ['POST','submission-queue/archive/:job/action','archive','change'],
  ['POST','submission-queue/archive/dismiss-progress','archive','close'],
  ['GET','statistics','statistics','load'],
  ['GET','statistics/storage','statistics','storage'],
  ['PUT','settings','settings','save'],
  ['PUT','archive-settings','settings','archive'],
  ['PUT','review-features','settings','change'],
  ['PUT','violation-catalog','settings','catalog'],
];
const configuredRoutes = routes.map(([method,path,feature,action]) => ({
  method, feature, action,
  path:new RegExp('^/api/local/'+path.replace(':id','(?<id>[a-zA-Z0-9_-]{1,128})')
    .replace(':version','[^/]+').replace(':job','[a-zA-Z0-9-]+')+'$','u'),
}));
const fastRoutes = /^\/api\/local\/(?:frame|media|export-requests|export-progress|analysis-progress|telemetry)(?:\/|$)/u;

function failureReason(status: number): UsageReason {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 410) return 'missing';
  if (status === 409) return 'conflict';
  if (status === 429) return 'busy';
  if (status >= 400 && status < 500) return 'invalid_input';
  return 'request_error';
}
type ServiceDetails = Pick<UsageEvent,'eventId'|'feature'|'action'|'outcome'|'reason'|'count'|'counts'|'commandId'|'relatedCommandId'|'revision'|'trigger'|'taskState'>;
export interface ServiceObservation {
  update(details: Partial<ServiceDetails>, usage?: unknown): void;
}

// Only selected endpoints contribute to the service timings. Listing, polling
// and media byte transfers must never count as user interactions.
export function observeLocalService(method: string, pathname: string, response: ServerResponse): ServiceObservation | undefined {
  if (!pathname.startsWith('/api/local/') || fastRoutes.test(pathname)) return;
  for (const route of configuredRoutes) {
    if (method !== route.method) continue;
    const match = route.path.exec(pathname);
    if (!match) continue;
    const started = performance.now();
    let details: ServiceDetails = {eventId:match.groups?.id ?? 'desktop',action:route.action};
    let identity = parseUsageIdentity(undefined);
    const finish = (cancelled: boolean) => {
      response.off('finish', success);
      response.off('close', close);
      const failed = response.statusCode >= 400;
      void recordTelemetry({
        sessionId:'local-server',source:'server',...identity,name:'service_result',feature:route.feature,
        outcome:cancelled?'cancelled':failed?'failed':'success',
        ...(failed && !cancelled ? {reason:failureReason(response.statusCode)} : {}),
        ...details,
        ...(cancelled ? {outcome:'cancelled',reason:undefined} : {}),
        durationMs:performance.now()-started,
      }).catch(() => {});
    };
    const success = () => finish(false);
    const close = () => finish(!response.writableFinished);
    response.once('finish',success).once('close',close);
    return {update(next, usage) {
      details = {...details,...next};
      identity = parseUsageIdentity(usage) ?? identity;
    }};
  }
}
