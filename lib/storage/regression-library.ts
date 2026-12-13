import {mkdir,readFile,writeFile,copyFile,rename,rm,stat,mkdtemp} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve,extname} from 'node:path';
import type {MediaIndex} from './media-index.ts';
export async function saveRegressionCase(index:MediaIndex,eventId:string,revision:number,root=resolve('.data/regression-library'),feedback?:{category:string;note:string}){
 const review=index.getReview(eventId);
 if(!review||review.revision!==revision)throw Error('复核版本已变化，请保存最新复核后再标记OK。');
 if(!feedback&&review.draft.status!=='confirmed')throw Error('请先完成案件核对并导出，再标记OK加入回测库。');
 if(review.draft.sourceKey!==index.reviewSourceKey(eventId,review.draft.videoId,review.draft.timeOffsetSeconds))throw Error('素材已变化，请重新复核。');
 const id=createHash('sha256').update(`${eventId}:${revision}:${review.draft.sourceKey}${feedback?":"+JSON.stringify(feedback):""}`).digest('hex').slice(0,24);
 const directory=join(root,id),manifestPath=join(directory,'case.json');
 try{await readFile(manifestPath);return {id,path:directory,alreadySaved:true};}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 await mkdir(root,{recursive:true});const staging=await mkdtemp(join(root,'.pending-'));
 try{
  const media:Array<{id:string;name:string;file:string;kind:string;sha256:string;size:number;sourceFingerprint:string;metadata:unknown}>=[];
  for(const mediaId of new Set([eventId,review.draft.videoId,...(review.draft.evidence??[]).map(e=>e.videoId)])){
   const file=index.getMediaById(mediaId);if(!file)throw Error('回测素材缺失，请重新连接原始素材。');
   const before=await stat(file.path);
   if(before.size!==file.size||Math.abs(before.mtimeMs-file.mtimeMs)>1)throw Error('原始素材已变化，请重新扫描。');
   const name=`${media.length}${extname(file.path).toLowerCase()}`,destination=join(staging,name);
   await copyFile(file.path,destination);
   const after=await stat(file.path);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('保存期间原始素材发生变化。');
   const hash=createHash('sha256');for await(const chunk of createReadStream(destination))hash.update(chunk);
   media.push({id:file.id,name:file.name,file:name,kind:file.kind,sha256:hash.digest('hex'),size:before.size,sourceFingerprint:index.fingerprint(file),metadata:file.metadata});
  }
  if(index.getReview(eventId)?.revision!==revision||review.draft.sourceKey!==index.reviewSourceKey(eventId,review.draft.videoId,review.draft.timeOffsetSeconds))throw Error('保存期间复核已修改，请重试。');
  await writeFile(join(staging,'case.json'),JSON.stringify({schemaVersion:1,id,acceptedAt:new Date().toISOString(),label:feedback?'user-reported-badcase':'user-confirmed-ok',feedback,labelMeaning:feedback?'用户报告问题，当前字段不自动视为正确答案':'用户认可最终案件，不代表原始模型输出全部正确',review,measurements:index.getReviewMeasurements?.(eventId)??[],media},null,2));
  try{await rename(staging,directory);}catch(error){try{await readFile(manifestPath);}catch{throw error;}}
  return {id,path:directory,alreadySaved:false};
 }finally{await rm(staging,{recursive:true,force:true});}
}
