import {execFile} from 'node:child_process';
import {stat,lstat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {probeUpload} from '../export/upload-video.ts';
/** Temporary AI-only derivative. Never used as evidence or as a replacement source. */
export async function createAiProxy(source:string,destination:string,eventOffsetSeconds:number,contextSeconds=10) {
 if(resolve(source)===resolve(destination))throw new Error('AI副本不得覆盖原片。');
 try {await lstat(destination);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  if(![10,15].includes(contextSeconds))throw Error('AI窗口无效。');
  return encodeProxy(source,destination,eventOffsetSeconds,contextSeconds);
 }
 throw new Error('AI副本目标已存在。');
}
async function encodeProxy(source:string,destination:string,eventOffsetSeconds:number,contextSeconds:number) {
 const media=await probeUpload(source);
 if(!Number.isFinite(eventOffsetSeconds)||eventOffsetSeconds<0||eventOffsetSeconds>=media.durationSeconds)throw new Error('AI副本事件时间超出原片。');
 const startSeconds=Math.max(0,eventOffsetSeconds-contextSeconds);
 const durationSeconds=Math.min(media.durationSeconds-startSeconds,eventOffsetSeconds+contextSeconds-startSeconds);
 await new Promise<void>((done,reject)=>execFile('ffmpeg',['-v','error','-n','-ss',String(startSeconds),'-i',source,'-t',String(durationSeconds),'-map','0:v:0','-an','-map_metadata','-1','-vf',"scale=w='min(1280,iw)':h=-2",'-r','15','-c:v','libx264','-preset','veryfast','-b:v','700k','-maxrate','900k','-bufsize','1800k','-pix_fmt','yuv420p','-movflags','+faststart',destination],{timeout:120_000,maxBuffer:1024*1024,windowsHide:true},error=>error?reject(error):done()));
 const actual=await probeUpload(destination),bytes=(await stat(destination)).size;
 if(bytes>4_000_000||actual.hasAudio||actual.width>1280||actual.codec!=='h264'||Math.abs(actual.durationSeconds-durationSeconds)>0.25)throw new Error('AI副本时长、音轨或大小验证失败。');
 return {startSeconds,durationSeconds:actual.durationSeconds,bytes,codec:actual.codec,width:actual.width,height:actual.height,hasAudio:false,scope:'matched-video-only' as const};
}
