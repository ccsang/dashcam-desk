export interface SemanticEvidence {processComplete:boolean|null;explanation:string;frames:Array<{frameIndex:number;targetAndRoadVisible:boolean|null;usefulness:number;reason:string}>}
export function spreadFrames<T>(frames:readonly T[],maximum=7):T[] {
 if(frames.length<=maximum)return [...frames];
 return Array.from({length:maximum},(_,i)=>frames[Math.round(i*(frames.length-1)/(maximum-1))]);
}
export function parseSemanticEvidence(value:unknown,frameCount:number):SemanticEvidence|null {
 if(!value||typeof value!=='object')return null;
 const data=value as SemanticEvidence;
 if(![true,false,null].includes(data.processComplete)||typeof data.explanation!=='string'||!Array.isArray(data.frames)||data.frames.length>frameCount)return null;
 const seen=new Set<number>();
 for(const frame of data.frames){
  if(!frame||!Number.isInteger(frame.frameIndex)||frame.frameIndex<0||frame.frameIndex>=frameCount||seen.has(frame.frameIndex)||![true,false,null].includes(frame.targetAndRoadVisible)||!Number.isFinite(frame.usefulness)||frame.usefulness<0||frame.usefulness>1||typeof frame.reason!=='string')return null;
  seen.add(frame.frameIndex);
 }
 return {processComplete:data.processComplete,explanation:data.explanation.slice(0,2000),frames:data.frames.map(frame=>({...frame,reason:frame.reason.slice(0,500)}))};
}
