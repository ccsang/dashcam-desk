import { archivedExportFile } from '../history/archive.ts';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {open,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pipeline} from 'node:stream/promises';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {MediaIndex} from '../storage/media-index.ts';

export async function openReviewedUpload(index:MediaIndex,eventId:string,caseId:string) {
 const record=index.getReview(eventId)?.exports.find(item=>item.caseId===caseId);
 if(!record)throw new Error('找不到该事件的导出记录。');
 const directory=resolve(record.casePath);let path=join(directory,'upload.mp4');
 try {if(await realpath(directory)!==directory||await realpath(path)!==path)throw new Error('提交视频路径已变化。');}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;path=await archivedExportFile(index,eventId,caseId,'upload.mp4');}
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try {
  const info=await handle.stat();
  if(!info.isFile())throw new Error('提交视频不可读取。');
  const hash=createHash('sha256');
  const stream=handle.createReadStream({autoClose:false,start:0});
  for await(const chunk of stream)hash.update(chunk);
  const sha256=hash.digest('hex');
  const after=await handle.stat();
  if(after.size!==info.size||after.mtimeMs!==info.mtimeMs)throw new Error('提交视频检查期间发生变化。');
  if(record.uploadSha256&&record.uploadSha256!==sha256)throw new Error('提交视频已被替换或修改，请重新导出。');
  return {handle,info,sha256,record,path};
 }catch(error){await handle.close();throw error;}
}
export async function uploadReviewStatus(index:MediaIndex,eventId:string,caseId:string) {
 const file=await openReviewedUpload(index,eventId,caseId);
 try{return {sha256:file.sha256,sizeBytes:file.info.size,confirmation:file.record.qualityReview?.sha256===file.sha256?file.record.qualityReview:null};}
 finally{await file.handle.close();}
}
export async function confirmUploadReview(index:MediaIndex,eventId:string,caseId:string,value:unknown) {
 const body=value as {sha256?:string;plateReadable?:boolean;processComplete?:boolean};
 if(!body||body.plateReadable!==true||body.processComplete!==true)throw new Error('请核对车牌/标线清晰度和违法过程完整性。');
 const file=await openReviewedUpload(index,eventId,caseId);
 try {
  if(body.sha256!==file.sha256)throw new Error('视频版本发生变化，请重新播放核对。');
  return index.confirmExportQuality(eventId,caseId,file.sha256);
 }finally{await file.handle.close();}
}
export async function streamUpload(request:IncomingMessage,response:ServerResponse,index:MediaIndex,eventId:string,caseId:string) {
 const file=await openReviewedUpload(index,eventId,caseId);
 try {
  if(response.destroyed)return;
  const expected=new URL(request.url??'/', 'http://localhost').searchParams.get('sha256');
  if(expected&&expected!==file.sha256)throw new Error('视频版本发生变化，请重新复核。');
  const size=file.info.size;let start=0,end=size-1;
  const range=request.headers.range;
  if(range) {
   const match=/^bytes=(\d*)-(\d*)$/.exec(range);
   if(!match||(!match[1]&&!match[2])){response.writeHead(416,{'Content-Range':`bytes */${size}`}).end();return;}
   start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
   end=match[1]&&match[2]?Math.min(size-1,Number(match[2])):size-1;
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start){response.writeHead(416,{'Content-Range':`bytes */${size}`}).end();return;}
  }
  response.writeHead(range?206:200,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Cache-Control':'no-store','Content-Length':size?end-start+1:0,...(range?{'Content-Range':`bytes ${start}-${end}/${size}`}:{})});
  if(request.method==='HEAD'||!size){response.end();return;}
  await pipeline(file.handle.createReadStream({start,end}),response);
 }finally{await file.handle.close();}
}
