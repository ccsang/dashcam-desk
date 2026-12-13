import {parseExifDateTime} from './date.ts';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import type {MediaIndex} from '../storage/media-index.ts';
import {probeVideo} from './ffprobe.ts';

export interface ManualVideoClock {revision:string;sourceFingerprint:string;confirmedAt:string;frameTime:string;frameOffsetSeconds:number;startTime:string}
export function videoClockRevision(metadata:unknown):string {
 return createHash('sha256').update(JSON.stringify(metadata??null)).digest('hex');
}
export async function saveManualVideoClock(index:MediaIndex,id:string,input:unknown):Promise<ManualVideoClock>{
 if(!input||typeof input!=='object')throw new Error('缺少视频时间校准信息。');
 const body=input as Record<string,unknown>;
 if(body.confirmed!==true)throw new Error('请先核对画面时刻并确认。');
 if(typeof body.frameTime!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(body.frameTime)||!Number.isFinite(Date.parse(body.frameTime)))throw new Error('画面时刻必须是带时区的有效时间。');
 if(typeof body.frameOffsetSeconds!=='number'||!Number.isFinite(body.frameOffsetSeconds)||body.frameOffsetSeconds<0)throw new Error('画面偏移无效。');
 const file=index.getMediaById(id);
 if(!file||file.kind!=='video')throw new Error('找不到视频，请重新扫描。');
 if(index.fingerprint(file)!==body.sourceFingerprint||videoClockRevision(file.metadata)!==body.clockRevision)throw new Error('素材或起点已变化，请重新扫描后校准。');
 const info=await lstat(file.path);
 if(!info.isFile()||info.isSymbolicLink()||await realpath(file.path)!==file.path||info.size!==file.size||Math.trunc(info.mtimeMs)!==Math.trunc(file.mtimeMs))throw new Error('源视频已变化，请重新扫描。');
 const probe=await probeVideo(file.path);
 if(!probe.durationMs||body.frameOffsetSeconds>=probe.durationMs/1000)throw new Error('校准画面超出视频范围。');
 // Recheck after asynchronous file/probe operations, before committing synchronously.
 const latestInfo=await lstat(file.path);
 if(latestInfo.size!==file.size||Math.trunc(latestInfo.mtimeMs)!==Math.trunc(file.mtimeMs)||latestInfo.isSymbolicLink())throw new Error('校准期间源视频已变化，请重新扫描。');
 const current=index.getMediaById(id);
 if(!current||videoClockRevision(current.metadata)!==body.clockRevision||index.fingerprint(current)!==body.sourceFingerprint)throw new Error('校准期间素材或起点已变化，请重试。');
 const parsed=parseExifDateTime(body.frameTime.replace(/^(\d{4})-(\d{2})-(\d{2})/u,'$1:$2:$3'));
 if(!parsed)throw new Error('画面日期不存在或时区无效。');
 const startTime=new Date(parsed.getTime()-body.frameOffsetSeconds*1000).toISOString();
 const manualClock={revision:randomUUID(),sourceFingerprint:index.fingerprint(file),confirmedAt:new Date().toISOString(),frameTime:new Date(body.frameTime).toISOString(),frameOffsetSeconds:body.frameOffsetSeconds,startTime};
 const metadata=(current.metadata??{}) as Record<string,unknown>;
 const warnings=Array.isArray(metadata.warnings)?metadata.warnings.filter((value:unknown)=>typeof value==='string'&&!/^(?:片段起点待确认|录像水印|片段过短)/u.test(value)):[];
 index.setMediaMetadata(id,{...metadata,capturedAt:startTime,timestampSource:'manual',manualClock,warnings:[...warnings,'视频起点由人工核对画面时刻后校准。']});
 return manualClock;
}
