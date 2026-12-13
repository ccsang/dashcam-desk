import type { ReviewRecord, ReviewStatus } from './document.ts';
export type WorkflowEvent = {id:string;sourceKey?:string;ignored?:boolean;match?:unknown;review?:ReviewRecord|null};
export function workflowStatus(event:WorkflowEvent):ReviewStatus {
 if(event.ignored)return 'skipped';
 if(!event.review||event.review.draft.sourceKey!==event.sourceKey)return 'unreviewed';
 if(event.ignored===false&&event.review.status==='skipped')return 'unreviewed';
 return event.review.status;
}
/** Continue in source order, wrap once, skip completed/ignored/unmatched tasks. */
export function nextPendingEvent<T extends WorkflowEvent>(events:T[],currentId:string):T|undefined {
 const index=events.findIndex(e=>e.id===currentId);
 return [...events.slice(index+1),...events.slice(0,Math.max(0,index))].find(e=>e.id!==currentId&&e.match&&workflowStatus(e)==='unreviewed');
}
