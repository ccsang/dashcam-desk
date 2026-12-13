import type {EvidenceSelection,EvidenceVideo} from './evidence.ts';
import type {CloudJudgment} from '../recognition/cloud-judgment.ts';
import {evidenceAnalysisKey} from './evidence-analysis.ts';
/** A stored model result must never follow a changed target, time, or source. */
export function currentCloudJudgment(judgment:CloudJudgment|undefined,plate:string,eventTime:string,videos:readonly {id:string;fingerprint:string}[],frames?:readonly EvidenceSelection[]):CloudJudgment|undefined {
 if(judgment?.evidenceKey && (!frames || judgment.evidenceKey!==evidenceAnalysisKey(frames) || frames.some(f=>!f.manualConfirmed)))return undefined;
 const normalize=(s:string)=>s.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
 return judgment&&normalize(judgment.target.plate)===normalize(plate)&&judgment.eventTime===eventTime&&videos.some(v=>v.id===judgment.target.videoId&&v.fingerprint===judgment.target.fingerprint)?judgment:undefined;
}

export function cloudEvidenceSuggestions(judgment:CloudJudgment|undefined,plate:string,eventTime:string,videos:readonly EvidenceVideo[]):EvidenceSelection[]{
 const current=currentCloudJudgment(judgment,plate,eventTime,videos);
 if(!current||current.evidenceKey||current.status!=='supported')return [];
 const observations=current.observations.filter(o=>o.targetVisible&&o.roadVisible);
 if(observations.length<3)return [];
 const picked=[observations[0],observations[Math.floor(observations.length/2)],observations.at(-1)!];
 const video=videos.find(v=>v.id===current.target.videoId)!;
 const offsets=picked.map(o=>current.startSeconds+o.seconds);
 if(offsets.some(o=>o<0||o>=video.durationSeconds)||offsets[1]-offsets[0]<=0||offsets[2]-offsets[1]<=0)return [];
 return offsets.map((offsetSeconds,i)=>({role:(['before','during','after'] as const)[i],offsetSeconds,videoId:video.id,sourceFingerprint:video.fingerprint,manualConfirmed:false,plateReadable:false}));
}
