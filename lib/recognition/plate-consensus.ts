import type {PlateObservation} from './plate-conflicts.ts';
import type {TargetAnchor} from './cloud-judgment.ts';
import type {TargetTrack} from './target-track.ts';
export interface PlateConsensus {targetPlate:string;status:'supported'|'conflicted'|'insufficient';suggestion:string;supportFrames:number;totalFrames:number;readings:Array<{text:string;seconds:number[]}>;conflictSeconds:number[];excluded:number;reason:string}
const normalize=(s:string)=>s.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
/** Identity-bound consensus. Never invent a character or vote across unassociated cars. */
export function resolvePlateConsensus(candidates:readonly (PlateObservation&{confidence:number;inferredPrefix?:boolean})[],target:TargetAnchor,track:TargetTrack):PlateConsensus{
 const result:PlateConsensus={targetPlate:target.plate,status:'insufficient',suggestion:'',supportFrames:0,totalFrames:0,readings:[],conflictSeconds:[],excluded:0,reason:''};
 const eligible=candidates.filter(c=>{
  if(c.inferredPrefix||!Number.isFinite(c.confidence)||c.confidence<.9||c.confidence>1||c.frameOffsetSeconds===null||!Number.isFinite(c.frameOffsetSeconds)||c.sourceVideoId!==target.videoId||c.sourceFingerprint!==target.fingerprint||!Object.values(c.bbox).every(Number.isFinite)||c.bbox.width<=0||c.bbox.height<=0)return false;
  if(!/^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5,6}$/u.test(normalize(c.text)))return false;
  const s=track.samples.reduce<typeof track.samples[number]|undefined>((best,s)=>!best||Math.abs(s.seconds-c.frameOffsetSeconds!)<Math.abs(best.seconds-c.frameOffsetSeconds!)?s:best,undefined);
  if(!s?.box||s.state==='uncertain'||s.segment||Math.abs(s.seconds-c.frameOffsetSeconds)>.12)return false;
  const a=c.bbox,b=s.box;const intersection=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
  return intersection/(a.width*a.height)>=.8;
 }).sort((a,b)=>a.frameOffsetSeconds!-b.frameOffsetSeconds!);
 result.excluded=candidates.length-eligible.length;
 const groups:Array<{seconds:number;texts:Set<string>}>=[];
 for(const c of eligible){const previous=groups.at(-1);if(previous&&c.frameOffsetSeconds!-previous.seconds<.3)previous.texts.add(normalize(c.text));else groups.push({seconds:c.frameOffsetSeconds!,texts:new Set([normalize(c.text)])});}
 result.totalFrames=groups.length;
 const readings=new Map<string,number[]>();
 for(const g of groups){for(const t of g.texts)readings.set(t,[...(readings.get(t)??[]),g.seconds]);if(g.texts.size>1)result.conflictSeconds.push(g.seconds);}
 result.readings=[...readings].map(([text,seconds])=>({text,seconds}));
 const expected=normalize(target.plate);const support=groups.filter(g=>g.texts.size===1&&g.texts.has(expected));result.supportFrames=support.length;
 const opposition=groups.filter(g=>!g.texts.has(expected));
 if(support.length>=3&&support.at(-1)!.seconds-support[0].seconds>=1&&support.length/groups.filter(g=>g.texts.size===1).length>=.75&&support.length/groups.length>=.5&&opposition.length<=1){result.status='supported';result.suggestion=target.plate;result.reason=`同一目标轨迹内${support.length}个独立画面支持该号码；保留异常读数，不修改原OCR。`;}
 else{result.status=result.readings.length>1?'conflicted':'insufficient';result.reason=result.status==='conflicted'?'同一目标轨迹内的多帧读数尚未形成足够一致的支持。':'缺少至少3个独立清晰画面，暂不自动确认车牌。';}
 return result;
}
