export interface RoadCandidate {road:string;confidence:number;rawText:string;relativeSeconds:number|null}
/** A sign can name a destination; OCR alone does not establish the current road. */
export function roadCandidates(results:readonly {path:string;observations:readonly {text:string;confidence:number}[]}[],relativeByPath:ReadonlyMap<string,number>):RoadCandidate[] {
 const best=new Map<string,RoadCandidate>();
 for(const result of results)for(const observation of result.observations) {
  if(!Number.isFinite(observation.confidence)||observation.confidence<0||observation.confidence>1)continue;
  for(const match of observation.text.matchAll(/[\p{Script=Han}]{2,12}?(?:大道|公路|高速|快速路?|隧道|街|路)/gu)) {
   const road=match[0],candidate={road,confidence:observation.confidence,rawText:observation.text,relativeSeconds:relativeByPath.get(result.path)??null};
   if(!best.has(road)||best.get(road)!.confidence<candidate.confidence)best.set(road,candidate);
  }
 }
 return [...best.values()].sort((a,b)=>b.confidence-a.confidence).slice(0,20);
}
