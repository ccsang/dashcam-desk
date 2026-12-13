import type {PlateObservation} from '../recognition/plate-conflicts.ts';
import {mergeAutomaticSuggestions,type DirtyFields} from './guards.ts';

/** Text agreement is a suggestion only, never evidence of user confirmation. */
export function unambiguousPlateSuggestion(candidates:readonly (PlateObservation & {inferredPrefix?:boolean})[]):string {
 if(!candidates.length||candidates.some(candidate=>candidate.inferredPrefix))return '';
 const normalized=candidates.map(candidate=>candidate.text.replace(/[·•.。\s:_-]/gu,'').toUpperCase());
 if(new Set(normalized).size!==1)return '';
 return candidates[0].text;
}

/** Clear stale automatic fields when new recognition cannot support them. */
export function mergeRecognitionSuggestions<T extends string>(current:Readonly<Record<T,string>>,suggestions:Partial<Record<T,string>>,dirty:DirtyFields<T>,uncertain:readonly T[]):Record<T,string>{
 const next=mergeAutomaticSuggestions(current,suggestions,dirty);
 for(const field of uncertain)if(!dirty[field])next[field]='';
 return next;
}
