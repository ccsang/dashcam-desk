import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultClockPolicy} from '../plugins/source-policy.ts';
import { PlateRecognitionCoordinator } from '../plugins/plate-coordinator.ts';
import { legacyRecognizers } from '../plugins/legacy-plate.ts';
import type {NormalizedBox} from '../recognition/ocr-geometry.ts';
import {parseFilenameTimestamp} from './date.ts';

export interface ClockFrame {offsetSeconds:number;texts:string[]}
/** Agreement across advancing watermarks; a single OCR hit cannot establish a clock. */
export function clockFromWatermarks(frames:readonly ClockFrame[],timeZone='Asia/Shanghai'):Date|null {
 if(frames.length<2)return null;
 const anchors:number[]=[];
 let previousOffset=-1,previousTime=-Infinity;
 for(const frame of frames){
  if(!Number.isFinite(frame.offsetSeconds)||frame.offsetSeconds<0||frame.offsetSeconds<=previousOffset)return null;
  const dates=new Set<number>();
  for(const text of frame.texts){
   for(const match of text.matchAll(/\b(\d{4})[/-](\d{2})[/-](\d{2})\s+(\d{2}):(\d{2}):(\d{2})\b/gu)){
    const parsed=parseFilenameTimestamp(`${match[1]}${match[2]}${match[3]}_${match[4]}${match[5]}${match[6]}`,{timeZone});
    if(parsed)dates.add(parsed.getTime());
   }
  }
  if(dates.size!==1)return null;
  const time=[...dates][0];
  if(time<=previousTime)return null;
  anchors.push(time-frame.offsetSeconds*1000);
  previousTime=time;previousOffset=frame.offsetSeconds;
 }
 if(Math.max(...anchors)-Math.min(...anchors)>1000)return null;
 return new Date(Math.round(anchors.reduce((sum,value)=>sum+value,0)/anchors.length));
}

function run(command:string,args:string[]):Promise<string>{
 return new Promise((done,reject)=>execFile(command,args,{windowsHide:true,timeout:30_000,maxBuffer:2*1024*1024},(error,out)=>error?reject(error):done(out)));
}

export async function readVideoClock(path:string,durationSeconds:number,timeZone?:string,crop:NormalizedBox=defaultClockPolicy.watermarkCrop,recognition=new PlateRecognitionCoordinator(legacyRecognizers())):Promise<{start:Date|null;frames:ClockFrame[];warning?:string}>{
 if(durationSeconds<=2)return {start:null,frames:[],warning:'片段过短，无法交叉核对录像水印。'};
 const temp=await mkdtemp(join(tmpdir(),'evidence-video-clock-'));
 try{
  const offsets=durationSeconds>4?[0,2,4]:[0,2];
  const paths:string[]=[];
  for(const offset of offsets){
   const frame=join(temp,`${offset}.png`);paths.push(frame);
   await run('ffmpeg',['-v','error','-ss',String(offset),'-i',path,'-frames:v','1','-vf',`crop=iw*${crop.width}:ih*${crop.height}:iw*${crop.x}:ih*${crop.y}`,'-y',frame]);
  }
  const {results:result}=await recognition.stage('scene-ocr',paths,{});
  const frames=paths.map((path,index)=>({offsetSeconds:offsets[index],texts:(result.find(row=>row.path===path)?.observations??[]).filter(o=>Number.isFinite(o.confidence)&&o.confidence>=.8&&o.confidence<=1).map(o=>o.text)}));
  const start=clockFromWatermarks(frames,timeZone);
  return {start,frames,...(!start?{warning:'录像水印缺失或多帧时间不一致，无法确认片段起点。'}:{})};
 }catch(error){return {start:null,frames:[],warning:`录像水印核对失败：${error instanceof Error?error.message:String(error)}`};}
 finally{await rm(temp,{recursive:true,force:true});}
}
