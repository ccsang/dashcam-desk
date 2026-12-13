import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {exactFrame} from '../export/exact-frame.ts';
import {conflictingPlateReadings} from './plate-conflicts.ts';
import type {TargetTrack} from './target-track.ts';
import type {TargetAnchor} from './cloud-judgment.ts';
import type {IdentityAnchor} from './target-reacquisition.ts';
import type {PlateRecognitionCoordinator} from '../plugins/plate-coordinator.ts';
export interface SamplingReport {requestedSeconds:number[];sampledSeconds:number[];candidateCount:number;elapsedMs:number;warnings:string[]}
/** One bounded search after the first forward loss; never rescan an entire video. */
export function planTargetedSamples(track:TargetTrack,target:TargetAnchor,start:number,duration:number,existing:readonly IdentityAnchor[]):number[]{
 const loss=track.samples.find((s,i)=>s.seconds>target.offsetSeconds&&s.state==='uncertain'&&i>0&&track.samples[i-1].state!=='uncertain');
 if(!loss)return [];
 const normalize=(s:string)=>s.replace(/[·•.。\s:_-]/gu,'').toUpperCase();
 return [.25,.75,1.25,1.75,2.75,3.75,4.75,5.75].map(d=>Math.round((loss.seconds+d)*1000)/1000)
  .filter(t=>t>=start&&t<start+duration-.05&&!existing.some(a=>a.videoId===target.videoId&&a.fingerprint===target.fingerprint&&normalize(a.plate)===normalize(target.plate)&&a.unambiguous&&a.confidence>=.9&&Math.abs(a.offsetSeconds-t)<.12));
}
export function parseSampledPlates(raw:unknown,frames:ReadonlyMap<string,number>,target:TargetAnchor):IdentityAnchor[]{
 if(!Array.isArray(raw))throw Error('补采OCR返回格式无效');
 const plates=raw.flatMap(item=>{
  if(!item||typeof item.path!=='string'||!frames.has(item.path)||!Array.isArray(item.observations)||item.error)return [];
  return item.observations.flatMap((o:{text?:unknown;confidence?:unknown;box?:Record<string,number>})=>{
   const b=o.box;
   if(typeof o.text!=='string'||typeof o.confidence!=='number'||!Number.isFinite(o.confidence)||o.confidence<.8||o.confidence>1||!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.x<0||b.y<0||b.width<=0||b.height<=0||b.x+b.width>1||b.y+b.height>1)return [];
   return [{text:o.text,confidence:o.confidence,frameOffsetSeconds:frames.get(item.path)!,sourceVideoId:target.videoId,sourceFingerprint:target.fingerprint,bbox:{x:b.x,y:1-b.y-b.height,width:b.width,height:b.height}}];
  });
 });
 return plates.map(p=>({plate:p.text,confidence:p.confidence,offsetSeconds:p.frameOffsetSeconds,videoId:target.videoId,fingerprint:target.fingerprint,bbox:p.bbox,unambiguous:!conflictingPlateReadings(p,plates).length}));
}

/** Existing contradictory observations must not disappear when adding supplemental frames. */
export function combineIdentityAnchors(existing:readonly IdentityAnchor[], supplemental:readonly IdentityAnchor[]):IdentityAnchor[]{
 const all=[...existing,...supplemental];
 const observations=all.map(a=>({text:a.plate,frameOffsetSeconds:a.offsetSeconds,sourceVideoId:a.videoId,sourceFingerprint:a.fingerprint,bbox:a.bbox}));
 return all.map((a,i)=>({...a,unambiguous:a.unambiguous&&!conflictingPlateReadings(observations[i],observations).length}));
}

export async function sampleTargetGap(source:string,target:TargetAnchor,seconds:readonly number[], coordinator?:PlateRecognitionCoordinator):Promise<{anchors:IdentityAnchor[];report:SamplingReport}>{
 const started=Date.now();const report:SamplingReport={requestedSeconds:[...seconds].slice(0,8),sampledSeconds:[],candidateCount:0,elapsedMs:0,warnings:[]};
 if(!seconds.length)return {anchors:[],report};
 const directory=await mkdtemp(join(tmpdir(),'target-gap-'));
 try{
  const frames=new Map<string,number>();
  for(const t of report.requestedSeconds){
   if(Date.now()-started>30000){report.warnings.push('补帧达到30秒抽帧预算，停止新增画面');break;}
   try{const frame=await exactFrame(source,t);if(report.sampledSeconds.some(s=>Math.abs(s-frame.offsetSeconds)<.1))continue;
    const path=join(directory,`frame-${frames.size}.jpg`);await writeFile(path,frame.jpeg);frames.set(path,frame.offsetSeconds);report.sampledSeconds.push(frame.offsetSeconds);
   }catch{report.warnings.push(`原片${t.toFixed(2)}秒补帧失败`);}
  }
  if(!frames.size)return {anchors:[],report};
  const parsed = coordinator
    ? (await coordinator.stage('full-frame', [...frames.keys()], {})).results
    : JSON.parse(await new Promise<string>((done,reject)=>execFile(process.env.HYPERLPR_PYTHON||resolve('.data/hyperlpr-venv/bin/python'),[resolve('scripts/hyperlpr-json.py'),...frames.keys()],{timeout:45000,maxBuffer:4*1024*1024,windowsHide:true},(e,out)=>e?reject(Error('补采车牌识别失败或超时')):done(out))));
  const anchors=parseSampledPlates(parsed,frames,target);
  if(Array.isArray(parsed)&&parsed.some(item=>item.error))report.warnings.push('部分补采画面OCR失败，未作为身份依据');
  report.candidateCount=anchors.length;return {anchors,report};
 }catch{report.warnings.push('补采未完成，保留原有轨迹和证据缺口');return {anchors:[],report};}
 finally{report.elapsedMs=Date.now()-started;await rm(directory,{recursive:true,force:true});}
}
