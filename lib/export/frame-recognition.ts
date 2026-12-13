/** Never associate OCR from another source/time with a manually replaced frame. */
export function matchingFrameOcr(recognition:unknown,videoId:string,fingerprint:string,offset:number) {
 const plates=recognition&&typeof recognition==='object'?(recognition as {plates?:unknown}).plates:null;
 if(!Array.isArray(plates))return [];
 return plates.flatMap(candidate=>{
  if(!candidate||typeof candidate!=='object'||candidate.sourceVideoId!==videoId||candidate.sourceFingerprint!==fingerprint||typeof candidate.frameOffsetSeconds!=='number'||!Number.isFinite(candidate.frameOffsetSeconds)||Math.abs(candidate.frameOffsetSeconds-offset)>0.001||typeof candidate.text!=='string'||typeof candidate.confidence!=='number'||!Number.isFinite(candidate.confidence)||candidate.confidence<0||candidate.confidence>1)return [];
  return [{text:candidate.text.slice(0,32),confidence:candidate.confidence,source:'matching-analysis-frame' as const}];
 });
}

/** Keep nearby vehicles as candidates, but never label them as the reviewed target. */
export function targetFrameOcr(candidates: ReturnType<typeof matchingFrameOcr>, target: string | undefined) {
 const normalize=(text:string)=>text.replace(/[·•.。\s:_-]/gu,'').toUpperCase();
 const plate=normalize(target??'');
 if(!plate)return null;
 return candidates.filter(candidate=>normalize(candidate.text)===plate).reduce<(typeof candidates)[number]|null>((best,candidate)=>!best||candidate.confidence>best.confidence?candidate:best,null);
}
