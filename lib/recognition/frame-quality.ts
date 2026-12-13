import {blurRisk} from './blur-risk.ts';
import {execFile} from 'node:child_process';
export interface FrameQuality {offsetSeconds:number;sharpness:number;exposure:number;plateConfidence:number;score:number;blurRisk:number|null;blurMethod:string}
export function measurePixels(pixels:Uint8Array,width:number,height:number) {
 if(pixels.length!==width*height||width<3||height<3)throw new Error('清晰度采样尺寸无效。');
 let sum=0,squares=0,clipped=0,count=0;
 for(const value of pixels)if(value<12||value>243)clipped++;
 for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++) {
  const i=y*width+x,lap=pixels[i-1]+pixels[i+1]+pixels[i-width]+pixels[i+width]-4*pixels[i];
  sum+=lap;squares+=lap*lap;count++;
 }
 return {...blurRisk(pixels,width,height),sharpness:Math.max(0,squares/count-(sum/count)**2),exposure:1-clipped/pixels.length};
}
export async function measureFrame(path:string) {
 const pixels=await new Promise<Buffer>((resolve,reject)=>execFile('ffmpeg',['-v','error','-i',path,'-vf','scale=320:180,format=gray','-frames:v','1','-f','rawvideo','pipe:1'],{encoding:'buffer',maxBuffer:100_000,timeout:30_000,windowsHide:true},(error,stdout)=>error?reject(error):resolve(stdout)));
 return measurePixels(pixels,320,180);
}
export function scoreFrame(offsetSeconds:number,quality:{sharpness:number;exposure:number;blurRisk?:number|null;blurMethod?:string},plateConfidence:number):FrameQuality {
 const confidence=Math.max(0,Math.min(1,plateConfidence));
 const risk=quality.blurRisk??null;
 return {offsetSeconds,...quality,blurRisk:risk,blurMethod:quality.blurMethod??'unavailable',plateConfidence:confidence,score:(risk===null?0.4:0.25)*Math.min(1,Math.log1p(quality.sharpness)/Math.log(1001))+0.2*quality.exposure+0.4*confidence+(risk===null?0:0.15*(1-risk))};
}
export function recommendFrames(frames:readonly FrameQuality[],eventOffset:number) {
 const windows=[[-6,-1],[-1,3],[2,8]];
 const pools=windows.map(([start,end])=>frames.filter(frame=>frame.offsetSeconds>=eventOffset+start&&frame.offsetSeconds<=eventOffset+end));
 let best:FrameQuality[]=[];let bestScore=-Infinity;
 let bestWithPlate:FrameQuality[]=[];let bestWithPlateScore=-Infinity;
 for(const before of pools[0])for(const during of pools[1])for(const after of pools[2]) {
  if(during.offsetSeconds<=before.offsetSeconds||after.offsetSeconds<=during.offsetSeconds)continue;
  const score=before.score+during.score+after.score;
  const group=[before,during,after];
  if(score>bestScore){bestScore=score;best=group;}
  // An OCR-supported frame is worth retaining, but still requires human readability confirmation.
  if(group.some(frame=>frame.plateConfidence>=0.8)&&score>bestWithPlateScore){bestWithPlateScore=score;bestWithPlate=group;}
 }
 return bestWithPlate.length?bestWithPlate:best;
}
