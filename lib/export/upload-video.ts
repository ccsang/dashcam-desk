import {execFile} from 'node:child_process';
import {stat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {parseMp4Metadata} from '../media/mp4-metadata.ts';
import {planUpload, type RequiredUploadRange} from './upload-plan.ts';
import {assessUploadQuality} from './upload-quality.ts';
import {hasConstantFrameRate} from './exact-frame.ts';
import {probeFfmpegCapabilities} from './ffmpeg-capabilities.ts';
import {videoKeyframes} from './range-info.ts';
import {formatVideoLimitMb, MAX_ALLOWED_VIDEO_BUDGET_BYTES, UPLOAD_TARGET_BYTES} from './upload-budget.ts';

function run(binary:string,args:string[]):Promise<string> {
  return new Promise((resolve,reject)=>execFile(binary,args,{encoding:'utf8',maxBuffer:4*1024*1024,windowsHide:true},(error,stdout,stderr)=>{
    if(error)reject(new Error(stderr.trim()||error.message));else resolve(stdout);
  }));
}
export interface UploadMedia {
  codec:string; width:number;height:number;frameRate:number;durationSeconds:number;
  videoBitrate:number|null;audioBitrate:number|null;audioCodec:string|null;hasAudio:boolean;
}
export async function probeUpload(path:string):Promise<UploadMedia> {
  const mp4=await parseMp4Metadata(path);
  if(mp4?.video&&mp4.video.width>0&&mp4.video.height>0&&mp4.video.frameRate>0&&mp4.durationSeconds!==null&&Number.isFinite(mp4.durationSeconds)&&mp4.durationSeconds>0) {
    return {
      codec:mp4.video.codec,width:mp4.video.width,height:mp4.video.height,frameRate:mp4.video.frameRate,durationSeconds:mp4.durationSeconds,
      videoBitrate:mp4.video.bitrate,audioBitrate:mp4.audio?.bitrate??null,audioCodec:mp4.audio?.codec??null,hasAudio:Boolean(mp4.audio),
    };
  }
  const data=JSON.parse(await run('ffprobe',['-v','error','-show_streams','-show_format','-of','json',path])) as {
    streams:Array<{codec_type:string;codec_name:string;width?:number;height?:number;avg_frame_rate?:string;bit_rate?:string}>;
    format:{duration:string};
  };
  const video=data.streams.find(stream=>stream.codec_type==='video');
  const audio=data.streams.find(stream=>stream.codec_type==='audio');
  const [num,den]=(video?.avg_frame_rate??'0/1').split('/').map(Number);
  const durationSeconds=Number(data.format?.duration);
  if(!video?.width||!video.height||!Number.isFinite(durationSeconds)||durationSeconds<=0)throw new Error('提交视频缺少可验证的画面或时长。');
  return {codec:video.codec_name,width:video.width,height:video.height,frameRate:den?num/den:0,durationSeconds,
    videoBitrate:video.bit_rate?Number(video.bit_rate):null,audioBitrate:audio?.bit_rate?Number(audio.bit_rate):null,
    audioCodec:audio?.codec_name??null,hasAudio:Boolean(audio)};
}
export interface UploadOptions {
  muteAudio?: boolean;
  codec?: 'h264' | 'hevc';
  targetBytes?: number;
  hardLimitBytes?: number | null;
  maxFps?: number;
  maxDurationSeconds?: number;
  minVideoBitrate1080p?: number;
  ssimFloor?: number;
  audioBitrate?: number;
  requiredRange?: RequiredUploadRange;
  qualityOffsets?: number[];
  contextSeconds?: number;
  onProgress?: (stage: string) => void;
  preprobedMedia?: UploadMedia;
  preferHardwareEncoding?: boolean;
}

function targetFpsFrom(options: UploadOptions): number {
  return typeof options.maxFps === 'number' && Number.isFinite(options.maxFps) && options.maxFps >= 1
    ? Math.round(options.maxFps)
    : 30;
}

function audioBitrateFrom(options: UploadOptions): number {
  return typeof options.audioBitrate === 'number' && Number.isFinite(options.audioBitrate) && options.audioBitrate >= 32_000
    ? Math.round(options.audioBitrate)
    : 64_000;
}

function withinVideoLimit(size: number, targetBytes: number, hardLimitBytes?: number | null): boolean {
  if (typeof hardLimitBytes === 'number' && hardLimitBytes > 0) {
    return size <= targetBytes && size < hardLimitBytes;
  }
  return size <= targetBytes;
}

function assertUnderHardLimit(size: number, hardLimitBytes?: number | null): void {
  if (typeof hardLimitBytes === 'number' && hardLimitBytes > 0 && size >= hardLimitBytes) {
    throw new Error(`导出视频超过 ${formatVideoLimitMb(hardLimitBytes)} 上限，未完成导出。`);
  }
}

/** Preserve audio by default; measure actual output and retry oversize encodes. */
async function encodeUploadVideo(ffmpeg:string,source:string,destination:string,workDirectory:string,options:UploadOptions={},contextLimit=Infinity) {
  const targetBytes=options.targetBytes??UPLOAD_TARGET_BYTES;
  const hardLimitBytes=options.hardLimitBytes;
  if(!Number.isSafeInteger(targetBytes)||targetBytes<100_000||targetBytes>MAX_ALLOWED_VIDEO_BUDGET_BYTES)throw new Error('视频大小预算无效。');
  const codec=options.codec??'h264';
  if(codec!=='h264'&&codec!=='hevc')throw new Error('提交视频编码设置无效。');
  const targetFps=targetFpsFrom(options);
  const targetAudioBitrate=audioBitrateFrom(options);
  const durationCeiling=typeof options.maxDurationSeconds==='number'&&Number.isFinite(options.maxDurationSeconds)&&options.maxDurationSeconds>0?options.maxDurationSeconds:Infinity;
  const media=options.preprobedMedia ?? await probeUpload(source);
  const preserveAudio=media.hasAudio&&!options.muteAudio;
  const audioArgs=preserveAudio?['-map','0:a:0','-c:a','aac','-b:a',String(targetAudioBitrate)]:['-an'];
  const sourceSize=(await stat(source)).size;
  const canCopy=contextLimit===Infinity&&media.durationSeconds<=durationCeiling+0.001&&withinVideoLimit(sourceSize,targetBytes,hardLimitBytes) && media.codec===codec&&Math.abs(media.frameRate-targetFps)<0.01&&await hasConstantFrameRate(source,targetFps);
  let plan={startOffsetSeconds:0,plannedDurationSeconds:media.durationSeconds,minimumVideoBitrate:0,targetVideoBitrate:0,contextShortened:false,qualityVerified:false};
  let common=['-hide_banner','-loglevel','error','-y','-i',source];
  const verify=async()=>{
    const actual=await probeUpload(destination);
    if(actual.hasAudio!==preserveAudio || (preserveAudio&&actual.audioCodec!=='aac'))throw new Error('提交视频音轨验证失败。');
    if(actual.codec!==codec||Math.abs(actual.frameRate-targetFps)>0.01)throw new Error('提交视频编码或帧率验证失败。');
    if(Math.abs(actual.durationSeconds-plan.plannedDurationSeconds)>0.25)throw new Error('提交视频时长发生异常变化。');
    return actual;
  };
  if(canCopy) {
    await run(ffmpeg,[...common,'-map','0:v:0','-c:v','copy',...audioArgs,...(codec==='hevc'?['-tag:v','hvc1']:[]),'-movflags','+faststart',destination]);
    if(withinVideoLimit((await stat(destination)).size,targetBytes,hardLimitBytes))return {...await verify(),...plan,targetBytes,encodingMode:'video-copy',attempts:1};
  }
  const effectiveBudget=typeof hardLimitBytes==='number'&&hardLimitBytes>0?Math.min(targetBytes,hardLimitBytes-1):targetBytes;
  plan=planUpload(media.durationSeconds,media.width,media.height,effectiveBudget,preserveAudio?targetAudioBitrate:0,options.requiredRange,contextLimit,{maxFps:targetFps,minVideoBitrate1080p:options.minVideoBitrate1080p,maxDurationSeconds:options.maxDurationSeconds});
  common=['-hide_banner','-loglevel','error','-y','-ss',plan.startOffsetSeconds.toFixed(6),'-i',source,'-t',plan.plannedDurationSeconds.toFixed(6)];
  let bitrate=plan.targetVideoBitrate;
  const height=Math.min(media.height,bitrate>=20_000_000?2160:bitrate>=8_000_000?1440:1080);
  const passLog=join(workDirectory,'upload-pass');
  const caps=options.preferHardwareEncoding===false?null:await probeFfmpegCapabilities(ffmpeg);
  const canUseVtEncoder=Boolean(caps&&(codec==='hevc'?caps.hevcVideotoolbox:caps.h264Videotoolbox));
  if(canUseVtEncoder){
    const canZeroCopy=Boolean(caps!.videotoolboxHwaccel&&(media.codec==='h264'||media.codec==='hevc')&&(height>=media.height||caps!.scaleVt));
    let useZeroCopy=canZeroCopy;
    let vtBitrate=plan.targetVideoBitrate;
    let hardwareFailed=false;
    for(let attempt=1;attempt<=3;attempt++){
      if(vtBitrate<plan.minimumVideoBitrate)break;
      const runVtAttempt=async(zeroCopy:boolean)=>{
        const vtInputArgs=[
          '-hide_banner','-loglevel','error','-y',
          ...(zeroCopy?['-hwaccel','videotoolbox','-hwaccel_output_format','videotoolbox_vld']:[]),
          '-ss',plan.startOffsetSeconds.toFixed(6),'-i',source,'-t',plan.plannedDurationSeconds.toFixed(6),
        ];
        const vtFilter=zeroCopy
          ?(height<media.height?`fps=${targetFps}:start_time=0,scale_vt=w=-2:h=${height}`:`fps=${targetFps}:start_time=0`)
          :`fps=${targetFps}:start_time=0,scale=-2:${height}:force_original_aspect_ratio=decrease`;
        const vtVideoArgs=[
          '-map','0:v:0',
          '-c:v',codec==='hevc'?'hevc_videotoolbox':'h264_videotoolbox',
          '-profile:v',codec==='hevc'?'main':'high',
          '-spatial_aq','1','-prio_speed','1',
          '-b:v',String(vtBitrate),
          '-maxrate',String(Math.floor(vtBitrate*1.05)),
          '-bufsize',String(vtBitrate*2),
          '-vf',vtFilter,
          '-r',String(targetFps),
          ...(zeroCopy?[]:['-pix_fmt','yuv420p']),
          ...(codec==='hevc'?['-tag:v','hvc1']:[]),
        ];
        await run(ffmpeg,[...vtInputArgs,...vtVideoArgs,...audioArgs,'-movflags','+faststart',destination]);
      };
      try{
        await runVtAttempt(useZeroCopy);
      }catch{
        if(useZeroCopy){
          useZeroCopy=false;
          try{
            await runVtAttempt(false);
          }catch{
            hardwareFailed=true;
            break;
          }
        }else{
          hardwareFailed=true;
          break;
        }
      }
      const size=(await stat(destination)).size;
      if(withinVideoLimit(size,targetBytes,hardLimitBytes)){
        return {...await verify(),...plan,targetBytes,encodingMode:codec==='h264'?'videotoolbox-h264':'videotoolbox-hevc',attempts:attempt};
      }
      vtBitrate=Math.floor(vtBitrate*(effectiveBudget/size)*0.94);
    }
    if(hardwareFailed||vtBitrate<plan.minimumVideoBitrate){
      // Fall back to software encoder for unsupported streams or tight bitrate floors.
    }
    bitrate=plan.targetVideoBitrate;
  }
  try {
    for(let attempt=1;attempt<=3;attempt++) {
      if(bitrate<plan.minimumVideoBitrate)throw new Error('视频时长过长，当前大小预算不足以保留清晰画面。请缩短上下文。');
      const videoArgs=['-map','0:v:0','-c:v',codec==='hevc'?'libx265':'libx264','-preset','veryfast','-b:v',String(bitrate),'-vf',`fps=${targetFps}:start_time=0,scale=-2:${height}:force_original_aspect_ratio=decrease`,'-r',String(targetFps),'-pix_fmt','yuv420p','-passlogfile',passLog];
      const nullSink=process.platform==='win32'?'NUL':'/dev/null';
      if(codec==='h264')await run(ffmpeg,[...common,...videoArgs,'-pass','1','-an','-f','mp4',nullSink]);
      await run(ffmpeg,[...common,...videoArgs,...(codec==='h264'?['-pass','2']:['-x265-params','log-level=error']),...audioArgs,...(codec==='hevc'?['-tag:v','hvc1']:[]),'-movflags','+faststart',destination]);
      const size=(await stat(destination)).size;
      if(withinVideoLimit(size,targetBytes,hardLimitBytes))return {...await verify(),...plan,targetBytes,encodingMode:codec==='h264'?'two-pass-h264':'target-bitrate-hevc',attempts:attempt};
      bitrate=Math.floor(bitrate*(effectiveBudget/size)*0.94);
    }
    throw new Error('提交视频在三次调整后仍超过大小预算，未完成导出。');
  } finally {
    await Promise.all(['-0.log','-0.log.mbtree'].map(suffix=>rm(passLog+suffix,{force:true})));
  }
}

/** Seek only to an independently decodable keyframe; retain original video packets. */
async function copyProtectedRange(ffmpeg:string,source:string,destination:string,media:UploadMedia,options:UploadOptions) {
  const targetBytes=options.targetBytes??UPLOAD_TARGET_BYTES,required=options.requiredRange;
  const targetFps=targetFpsFrom(options);
  const durationCeiling=typeof options.maxDurationSeconds==='number'&&Number.isFinite(options.maxDurationSeconds)&&options.maxDurationSeconds>0?options.maxDurationSeconds:Infinity;
  if(!required||media.codec!==(options.codec??'h264')||Math.abs(media.frameRate-targetFps)>.01)return null;
  const size=(await stat(source)).size;
  if(size<=targetBytes||!await hasConstantFrameRate(source,targetFps))return null;
  options.onProgress?.('定位无损截取范围');
  const keyframes = await videoKeyframes(source);
  const start=keyframes.filter(n=>Number.isFinite(n)&&n>=0&&n<=required.startSeconds).at(-1);
  if(start===undefined)return null;
  const duration=Math.min(media.durationSeconds-start,required.endSeconds-start+2/targetFps);
  if(duration>durationCeiling+0.001||size*duration/media.durationSeconds>targetBytes*.99)return null;
  options.onProgress?.('无损截取视频（保留原画质）');
  const audio=media.hasAudio&&!options.muteAudio;
  await run(ffmpeg,['-v','error','-y','-ss',start.toFixed(6),'-i',source,'-t',duration.toFixed(6),'-map','0:v:0','-c:v','copy',...(audio?['-map','0:a:0','-c:a',media.audioCodec==='aac'?'copy':'aac']:['-an']),...(media.codec==='hevc'?['-tag:v','hvc1']:[]),'-movflags','+faststart',destination]);
  const actual=await probeUpload(destination);
  if(!withinVideoLimit((await stat(destination)).size,targetBytes,options.hardLimitBytes)||actual.codec!==media.codec||actual.hasAudio!==audio||audio&&actual.audioCodec!=='aac'||Math.abs(actual.durationSeconds-duration)>.25)return null;
  return {...actual,startOffsetSeconds:start,plannedDurationSeconds:actual.durationSeconds,minimumVideoBitrate:0,targetVideoBitrate:0,contextShortened:true,qualityVerified:false,targetBytes,encodingMode:'keyframe-copy',attempts:1};
}

export class UploadQualityError extends Error {}

export async function makeUploadVideo(ffmpeg:string,source:string,destination:string,workDirectory:string,options:UploadOptions={}) {
  const targetBytes=options.targetBytes??UPLOAD_TARGET_BYTES;
  if(!Number.isSafeInteger(targetBytes)||targetBytes<100_000||targetBytes>MAX_ALLOWED_VIDEO_BUDGET_BYTES)throw new Error('视频大小预算无效。');
  const media=options.preprobedMedia ?? await probeUpload(source);
  if(options.requiredRange&&(!Number.isFinite(options.requiredRange.startSeconds)||!Number.isFinite(options.requiredRange.endSeconds)||options.requiredRange.startSeconds<0||options.requiredRange.endSeconds<=options.requiredRange.startSeconds||options.requiredRange.endSeconds>media.durationSeconds+0.001))throw new Error('关键证据时间范围无效。');
  const offsets=options.qualityOffsets??[];
  if(offsets.some(offset=>!Number.isFinite(offset)||offset<0||offset>=media.durationSeconds)||offsets.length>12)throw new Error('画质检查时刻无效。');
  if(offsets.length&&(!options.requiredRange||offsets.some(offset=>offset<options.requiredRange!.startSeconds||offset>options.requiredRange!.endSeconds)))throw new Error('画质检查时刻必须位于受保护证据范围内。');
  const context=options.contextSeconds??0;
  if(!Number.isFinite(context)||context<0||context>60)throw new Error('前后视频范围无效。');
  if(options.requiredRange&&context)options={...options,requiredRange:{startSeconds:Math.max(0,options.requiredRange.startSeconds-context),endSeconds:Math.min(media.durationSeconds-1/30,options.requiredRange.endSeconds+context)}};
  const targetFps=targetFpsFrom(options);
  const qualityPolicy={fps:targetFps,ssimFloor:options.ssimFloor};
  const copied=await copyProtectedRange(ffmpeg,source,destination,media,options);
  if(copied){
    options.onProgress?.('校验原画质与关键画面');
    const quality=await assessUploadQuality(ffmpeg,source,destination,copied.startOffsetSeconds,offsets,media.width,media.height,false,qualityPolicy);
    assertUnderHardLimit((await stat(destination)).size,options.hardLimitBytes);
    if(quality.status!=='degraded')return {...copied,quality,qualityAttempts:[{startOffsetSeconds:copied.startOffsetSeconds,durationSeconds:copied.durationSeconds,quality}]};
  }
  let contextLimit=typeof options.maxDurationSeconds==='number'&&Number.isFinite(options.maxDurationSeconds)&&options.maxDurationSeconds>0?options.maxDurationSeconds:Infinity;
  const qualityAttempts=[];
  for(let qualityAttempt=1;qualityAttempt<=4;qualityAttempt++) {
    options.onProgress?.(`压缩视频 · 第 ${qualityAttempt} 次（保留前后过程）`);
    const encoded=await encodeUploadVideo(ffmpeg,source,destination,workDirectory,{...options,preprobedMedia:media},contextLimit);
    options.onProgress?.('检查压缩后的关键画面');
    const quality=await assessUploadQuality(ffmpeg,source,destination,encoded.startOffsetSeconds,offsets,media.width,media.height,encoded.encodingMode!=='video-copy',qualityPolicy);
    qualityAttempts.push({startOffsetSeconds:encoded.startOffsetSeconds,durationSeconds:encoded.plannedDurationSeconds,quality});
    assertUnderHardLimit((await stat(destination)).size,options.hardLimitBytes);
    if(quality.status!=='degraded')return {...encoded,quality,qualityAttempts};
    const required=options.requiredRange!;
    const minimumDuration=Math.ceil((required.endSeconds-required.startSeconds+2/targetFps)*targetFps)/targetFps;
    // Reserve the final attempt for the smallest range that preserves every evidence frame.
    const next=qualityAttempt===3?minimumDuration:Math.max(minimumDuration,Math.floor(encoded.plannedDurationSeconds*0.75*targetFps)/targetFps);
    if(next>=encoded.plannedDurationSeconds||qualityAttempt===4)throw new UploadQualityError('提交视频关键画面压缩劣化，缩短上下文后仍未通过检查。请调整证据跨度或编码后重试。');
    contextLimit=next;
  }
  throw new Error('提交视频画质检查未完成。');
}
