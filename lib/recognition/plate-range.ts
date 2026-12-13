import type { ExportRange } from '../export/selected-range.ts';
export interface PlateCoverage {videoId:string;fingerprint:string;startSeconds:number;endSeconds:number}
export function rangeSegments(range:ExportRange,videos:readonly {id:string;fingerprint:string;durationSeconds:number}[]):PlateCoverage[] {
  if(!Number.isFinite(range.startSeconds)||!Number.isFinite(range.endSeconds)||range.startSeconds<0||range.endSeconds<=range.startSeconds||new Set(range.sourceVideoIds).size!==range.sourceVideoIds.length)throw Error('识别范围无效。');
  let offset=0;
  const segments=range.sourceVideoIds.flatMap(id=>{
    const video=videos.find(v=>v.id===id);if(!video||!Number.isFinite(video.durationSeconds)||video.durationSeconds<=0)throw Error('识别视频已变化。');
    const startSeconds=Math.max(0,range.startSeconds-offset),endSeconds=Math.min(video.durationSeconds,range.endSeconds-offset);
    offset+=video.durationSeconds;
    return endSeconds>startSeconds?[{videoId:id,fingerprint:video.fingerprint,startSeconds,endSeconds}]:[];
  });
  if(range.endSeconds>offset+.001)throw Error('识别范围超出视频。');
  return segments;
}
export function hasUnrecognizedRange(wanted:PlateCoverage[],coverage:PlateCoverage[]) {
  return wanted.some(segment=>{
    let end=segment.startSeconds;
    for(const seen of coverage.filter(c=>c.videoId===segment.videoId&&c.fingerprint===segment.fingerprint).sort((a,b)=>a.startSeconds-b.startSeconds)){
      if(seen.endSeconds<=end)continue;
      if(seen.startSeconds>end+.001)return true;
      end=Math.max(end,seen.endSeconds);if(end>=segment.endSeconds-.001)return false;
    }
    return end<segment.endSeconds-.001;
  });
}
/** Stable one-second source grid: overlapping ranges share the same frames. */
export function plateRangeSamples(segments:PlateCoverage[]) {
  return segments.flatMap(segment=>{
    const offsets=Array.from({length:Math.max(0,Math.ceil(segment.endSeconds)-Math.ceil(segment.startSeconds))},(_,i)=>Math.ceil(segment.startSeconds)+i);
    if(!offsets.length)offsets.push(segment.startSeconds);
    return offsets.map(offsetSeconds=>({videoId:segment.videoId,fingerprint:segment.fingerprint,offsetSeconds}));
  });
}
