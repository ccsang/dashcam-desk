import {cachedFileJson} from './file-cache.ts';
import { execFile } from 'node:child_process';
import type { GeoPoint } from './types.ts';
import type { GpsTrackPoint } from './gps-dat.ts';

export async function exiftoolJson(path: string, tags: string[]): Promise<Record<string, unknown>> {
  return new Promise((resolve,reject) => execFile(process.env.EXIFTOOL_PATH || 'exiftool', ['-j','-n',...tags.map(tag=>`-${tag}`),path],
    {encoding:'utf8',timeout:30_000,maxBuffer:8*1024*1024},(error,stdout,stderr)=>{
      if (error) {reject(new Error(`ExifTool 不可用或读取失败：${stderr.trim() || error.message}`));return;}
      try { const data=JSON.parse(stdout); if(!Array.isArray(data)||!data[0]||data[0].Error) throw new Error('ExifTool 未返回有效元数据。'); resolve(data[0]); }
      catch(error){reject(error);}
    }));
}

export function gpsFromExiftool(data: Record<string,unknown>): GeoPoint | null {
  const latitude=data.GPSLatitude;const longitude=data.GPSLongitude;
  if(typeof latitude!=='number'||!Number.isFinite(latitude)||Math.abs(latitude)>90||typeof longitude!=='number'||!Number.isFinite(longitude)||Math.abs(longitude)>180)return null;
  return {latitude,longitude,...(typeof data.GPSAltitude==='number'?{altitudeMeters:data.GPSAltitude}:{})};
}

/** Embedded GPS is read only for matched event clips, never to analyze all footage. */
export async function readEmbeddedGpsTrack(path: string): Promise<GpsTrackPoint[]> {
  const raw = await cachedFileJson(path,`gps-track-v1:${process.env.EXIFTOOL_PATH||'exiftool'}`,()=>new Promise<string>((resolve,reject) => execFile(process.env.EXIFTOOL_PATH || 'exiftool',
    ['-ee','-n','-q','-q','-p','$GPSDateTime|$GPSLatitude|$GPSLongitude',path],
    {encoding:'utf8',timeout:30_000,maxBuffer:8*1024*1024},(error,stdout)=>error?reject(error):resolve(stdout || '')))).catch(()=> '');
  return raw.split(/\r?\n/).flatMap(line => {
    const [date,lat,lon]=line.trim().split('|');
    if(!date||!lat||!lon)return [];
    const iso=date.replace(/^(\d{4}):(\d{2}):(\d{2}) /,'$1-$2-$3T');
    const capturedAt=new Date(/[Zz]|[+-]\d{2}:?\d{2}$/.test(iso)?iso:`${iso}Z`);
    const gps=gpsFromExiftool({GPSLatitude:Number(lat),GPSLongitude:Number(lon)});
    return gps && Number.isFinite(capturedAt.getTime()) ? [{capturedAt,gps,rawMotionValue:null}] : [];
  }).sort((left,right)=>left.capturedAt.getTime()-right.capturedAt.getTime());
}

/** Read the written file through an independent tool, comparing every required field. */
export async function verifyEvidenceExif(path: string, expectedDate: string, gps: GeoPoint): Promise<Record<string,unknown>> {
  const data=await exiftoolJson(path,['DateTimeOriginal','CreateDate','GPSLatitude','GPSLongitude','GPSLatitudeRef','GPSLongitudeRef','GPSDateStamp','GPSTimeStamp']);
  const actual=gpsFromExiftool(data);
  if(data.DateTimeOriginal!==expectedDate || data.CreateDate!==expectedDate || !actual || Math.abs(actual.latitude-gps.latitude)>1e-6 || Math.abs(actual.longitude-gps.longitude)>1e-6 || data.GPSLatitudeRef!==(gps.latitude<0?'S':'N') || data.GPSLongitudeRef!==(gps.longitude<0?'W':'E')) throw new Error('ExifTool 回读与最终确认的时间/GPS 不一致，案件包未生成。');
  return data;
}
