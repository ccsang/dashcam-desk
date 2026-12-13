/** Encoding budget is a guardrail, not proof that a number plate remains readable. */
import {MAX_ALLOWED_VIDEO_BUDGET_BYTES} from './upload-budget.ts';

export interface RequiredUploadRange { startSeconds: number; endSeconds: number }
export interface UploadPlanPolicy {
  maxFps?: number;
  minVideoBitrate1080p?: number;
  maxDurationSeconds?: number;
}
export function planUpload(durationSeconds:number, width:number, height:number, targetBytes:number, audioBitrate:number, required?:RequiredUploadRange, contextLimit=Infinity, policy:UploadPlanPolicy={}) {
  if(!Number.isSafeInteger(targetBytes)||targetBytes<100_000||targetBytes>MAX_ALLOWED_VIDEO_BUDGET_BYTES)throw new Error('视频大小预算无效。');
  const fps=typeof policy.maxFps==='number'&&Number.isFinite(policy.maxFps)&&policy.maxFps>=1?Math.round(policy.maxFps):30;
  const base1080Bitrate=typeof policy.minVideoBitrate1080p==='number'&&Number.isFinite(policy.minVideoBitrate1080p)&&policy.minVideoBitrate1080p>=250_000?policy.minVideoBitrate1080p:8_000_000;
  const durationCeiling=typeof policy.maxDurationSeconds==='number'&&Number.isFinite(policy.maxDurationSeconds)&&policy.maxDurationSeconds>0?policy.maxDurationSeconds:Infinity;
  // Default 8 Mbps at 1080p, scaled down for smaller originals; never reduce below 250 kbps.
  const minimumVideoBitrate=Math.max(250_000,Math.round(base1080Bitrate*Math.min(1,width*height/(1920*1080))));
  if(required && (!Number.isFinite(required.startSeconds)||!Number.isFinite(required.endSeconds)||required.startSeconds<0||required.endSeconds<required.startSeconds||required.endSeconds>=durationSeconds))throw new Error('关键证据时间范围无效。');
  const maximumDuration=Math.floor(Math.min(contextLimit,durationCeiling,targetBytes*8*0.95/(minimumVideoBitrate+audioBitrate))*fps)/fps;
  if(maximumDuration<1/fps)throw new Error('大小或时长预算不足以保留有效画面。');
  let startOffsetSeconds=0;
  let plannedDurationSeconds=durationSeconds;
  if(durationSeconds>maximumDuration) {
    if(!required)throw new Error('视频过长且未提供关键证据范围，无法安全缩短上下文。');
    // One extra frame at the right boundary keeps the final selected frame in the clip.
    const requiredEnd=Math.min(durationSeconds,required.endSeconds+1/fps);
    if(requiredEnd-required.startSeconds>maximumDuration)throw new Error('关键证据跨度超过清晰度或时长预算，无法在保留全部证据的同时满足限制。请缩短证据跨度。');
    plannedDurationSeconds=maximumDuration;
    startOffsetSeconds=Math.max(0,Math.min(durationSeconds-maximumDuration,(required.startSeconds+requiredEnd-maximumDuration)/2));
    startOffsetSeconds=Math.floor(startOffsetSeconds*fps)/fps;
    if(startOffsetSeconds+maximumDuration<requiredEnd)startOffsetSeconds=Math.ceil((requiredEnd-maximumDuration)*fps)/fps;
    if(startOffsetSeconds>required.startSeconds)throw new Error('关键证据跨度无法对齐输出帧边界。');
  }
  const targetVideoBitrate=Math.floor(targetBytes*8*0.95/plannedDurationSeconds)-audioBitrate;
  return {startOffsetSeconds,plannedDurationSeconds,minimumVideoBitrate,targetVideoBitrate,contextShortened:plannedDurationSeconds<durationSeconds,qualityVerified:false as const};
}
