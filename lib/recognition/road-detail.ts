import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
/** Original-pixel road crop. No enhancement, generated markings, or alteration of source evidence. */
export async function roadDetail(jpeg:Buffer, centerX=.5):Promise<Buffer>{
 const left=Math.max(0,Math.min(.5,centerX-.25));
 if(!Number.isFinite(left))throw Error('道路裁切坐标无效。');
 const directory=await mkdtemp(join(tmpdir(),'road-detail-'));
 try{
  const source=join(directory,'source.jpg'),output=join(directory,'road.jpg');
  await writeFile(source,jpeg);
  await new Promise<void>((done,reject)=>execFile('ffmpeg',['-hide_banner','-loglevel','error','-y','-i',source,'-vf',`crop=floor(iw*0.5/2)*2:floor(ih*0.34/2)*2:floor(iw*${left}/2)*2:floor(ih*0.58/2)*2`,'-frames:v','1','-q:v','2',output],{timeout:20000,windowsHide:true},error=>error?reject(Error('道路细节提取失败。')):done()));
  return await readFile(output);
 }finally{await rm(directory,{recursive:true,force:true});}
}
