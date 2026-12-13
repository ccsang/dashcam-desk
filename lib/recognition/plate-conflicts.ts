export interface PlateObservation {
  text: string;
  frameOffsetSeconds: number | null;
  sourceVideoId?: string;
  sourceFingerprint?: string;
  bbox: {x:number;y:number;width:number;height:number};
}

function normalizedText(text:string):string {
  return text.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
}

/** Same-frame spatial overlap is evidence of conflicting OCR, not vehicle tracking. */
export function conflictingPlateReadings<T extends PlateObservation>(candidate:T, candidates:readonly T[]):string[] {
  const a=candidate.bbox;
  if(!validBox(a))return [];
  return [...new Set(candidates.filter(other=>{
    if(normalizedText(other.text)===normalizedText(candidate.text))return false;
    if(other.frameOffsetSeconds!==candidate.frameOffsetSeconds||other.sourceVideoId!==candidate.sourceVideoId||other.sourceFingerprint!==candidate.sourceFingerprint)return false;
    const b=other.bbox;
    if(!validBox(b))return false;
    const intersection=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
    // A clipped detection can lie almost entirely inside the complete plate box.
    return intersection/Math.min(a.width*a.height,b.width*b.height)>=0.7;
  }).map(other=>other.text))];
}

function validBox(box:PlateObservation['bbox']):boolean {
  return Object.values(box).every(Number.isFinite)&&box.x>=0&&box.y>=0&&box.width>0&&box.height>0&&box.x+box.width<=1.000001&&box.y+box.height<=1.000001;
}

/** Confidence usable for frame ranking; inferred/conflicting text is not clarity evidence. */
export function supportedPlateConfidence<T extends PlateObservation & {confidence:number;inferredPrefix?:boolean}>(candidates:readonly T[]):number {
 return candidates.reduce((best,candidate)=>{
  if(candidate.inferredPrefix||!Number.isFinite(candidate.confidence)||candidate.confidence<0||candidate.confidence>1||!validBox(candidate.bbox)||conflictingPlateReadings(candidate,candidates).length)return best;
  return Math.max(best,candidate.confidence);
 },0);
}
