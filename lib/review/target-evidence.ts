import type {PlateCandidate} from '../recognition/event-analyzer.ts';
import {conflictingPlateReadings,supportedPlateConfidence} from '../recognition/plate-conflicts.ts';
import {evidenceRoles,type EvidenceSelection,type EvidenceVideo} from './evidence.ts';
const normalize=(text:string)=>text.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
const FRAME_TIME_TOLERANCE_MS = 2;

/** Reselect by exact user-chosen plate text. This is not motion tracking. */
export function recommendTargetEvidence(target:string,eventTime:string,candidates:readonly PlateCandidate[],videos:readonly EvidenceVideo[],_fallback:readonly EvidenceSelection[]):EvidenceSelection[]{
 const event=Date.parse(eventTime),text=normalize(target);
 if(!text||!Number.isFinite(event))return [];
 const frames=new Map<string,{selection:EvidenceSelection;time:number;confidence:number}>();
 function add(videoId:string,fingerprint:string,offset:number,confidence:number,frameTime?:string){
  const video=videos.find(v=>v.id===videoId&&v.fingerprint===fingerprint);
  if(!video||!Number.isFinite(offset)||offset<0||offset>=video.durationSeconds)return;
  const time=Date.parse(video.startTime)+offset*1000;
  if(!Number.isFinite(time)||frameTime&&(!Number.isFinite(Date.parse(frameTime))||Math.abs(Date.parse(frameTime)-time)>FRAME_TIME_TOLERANCE_MS))return;
  const key=`${videoId}:${offset}`;if((frames.get(key)?.confidence??-1)>=confidence)return;
  frames.set(key,{selection:{role:'before',videoId,sourceFingerprint:fingerprint,offsetSeconds:offset,manualConfirmed:false,plateReadable:false},time,confidence});
 }
 // A scene-only frame cannot establish that the chosen vehicle is still visible.
 // Keep the existing selection when any stage lacks target-specific evidence.
 for(const c of candidates){
  if(normalize(c.text)!==text||supportedPlateConfidence([c])<.8||conflictingPlateReadings(c,candidates).length||!c.sourceVideoId||!c.sourceFingerprint||c.frameOffsetSeconds===null)continue;
  add(c.sourceVideoId,c.sourceFingerprint,c.frameOffsetSeconds,c.confidence,c.frameTime);
 }
 const windows=[[-6,-1],[-1,3],[2,8]];
 const pools=windows.map(([a,b])=>[...frames.values()].filter(f=>f.time>=event+a*1000&&f.time<=event+b*1000));
 let best:EvidenceSelection[]=[],bestCount=0,bestScore=-Infinity;
 for(const a of pools[0])for(const b of pools[1])for(const c of pools[2]){
  if(b.time-a.time<500||c.time-b.time<500)continue;
  const group=[a,b,c],count=group.filter(f=>f.confidence>=.8).length,score=group.reduce((sum,f)=>sum+f.confidence,0);
  if(count>0&&(count>bestCount||count===bestCount&&score>bestScore)){
   best=group.map((f,i)=>({...f.selection,role:evidenceRoles[i]}));bestCount=count;bestScore=score;
  }
 }
 return best;
}
