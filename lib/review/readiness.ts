import {validateEvidence,type EvidenceSelection,type EvidenceVideo} from './evidence.ts';
import {resolveReviewedGps,type GpsReview} from './gps.ts';
import {resolveReviewTiming} from './timing.ts';
export interface ReviewIssue {id:string;label:string}
/** Data requirements are separate from the single final human confirmation. */
export function reviewIssues(input:{offline?:boolean;requireGps?:boolean;stale:boolean;fields:{plate:string;road:string;violationType:string};gps:GpsReview;frames:EvidenceSelection[];videos:EvidenceVideo[];eventTime:string;videoStartTime:string;videoDurationSeconds:number}):ReviewIssue[]{
 const issues:ReviewIssue[]=[];
 if(input.stale)issues.push({id:'review-source',label:'素材已变化，请重新载入当前素材'});
 if(!input.offline&&!input.fields.plate.trim())issues.push({id:'case-plate',label:'选择或填写目标车牌'});
 if(!input.fields.road.trim())issues.push({id:'case-road',label:'选择事发道路'});
 if(!input.fields.violationType.trim())issues.push({id:'case-violationType',label:'填写要举报的行为'});
 const needsGps = input.requireGps ?? !input.offline;
 if(needsGps && !resolveReviewedGps(input.gps))issues.push({id:'review-location',label:'补充 GPS 位置'});
 if(!resolveReviewTiming(input).canExport)issues.push({id:'reviewed-event-time',label:'修正事件时间，当前时间不在视频内'});
 const evidence=validateEvidence(input.frames,input.videos,false);
 if(evidence)issues.push({id:'review-evidence',label:evidence});
 else if(!input.offline&&!input.frames.some(f=>f.plateReadable))issues.push({id:'review-evidence',label:'选出车牌最清楚的一张图'});
 return issues;
}
