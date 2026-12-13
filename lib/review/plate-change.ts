import type {EvidenceSelection} from './evidence.ts';
export function samePlateText(a:string,b:string):boolean {
 const normalize=(text:string)=>text.toUpperCase().replace(/[·•.。\s:_-]/gu,'');
 return normalize(a)===normalize(b);
}
/** The selected frames remain available, but their confirmation belongs to the old target. */
export function resetEvidenceForPlateChange(previous:string,next:string,frames:readonly EvidenceSelection[]):EvidenceSelection[]{
 return samePlateText(previous,next)?[...frames]:frames.map(frame=>({...frame,manualConfirmed:false,plateReadable:false}));
}
