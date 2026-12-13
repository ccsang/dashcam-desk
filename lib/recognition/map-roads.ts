import {administrativeText,locationCoordinate,locationDirection,locationIdentifier,locationDistance,type LocationCoordinate} from './location-fields.ts';

export interface MapRoadCandidate {
 road:string;
 distanceMeters:number;
 id?:string;
 direction?:string;
 location?:LocationCoordinate;
}
/** Local ambiguity heuristic; distances are not probabilities of being on a road. */
export function mapRoadCandidates(value:unknown):{candidates:MapRoadCandidate[];ambiguous:boolean;distant:boolean}{
 const byName=new Map<string,MapRoadCandidate>();
 const entries=Array.isArray(value)?value:value&&typeof value==='object'?[value]:[];
 for(const raw of entries){
  if(!raw||typeof raw!=='object')continue;
  const item=raw as Record<string,unknown>;
  const name=administrativeText(item.name);
  const distance=locationDistance(item.distance);
  if(!name||distance===undefined||distance>500)continue;
  const candidate:MapRoadCandidate={road:name,distanceMeters:distance};
  const id=locationIdentifier(item.id);
  const direction=locationDirection(item.direction);
  const location=locationCoordinate(item.location);
  if(id)candidate.id=id;
  if(direction)candidate.direction=direction;
  if(location)candidate.location=location;
  const previous=byName.get(name);
  if(!previous||distance<previous.distanceMeters)byName.set(name,candidate);
 }
 const candidates=[...byName.values()].sort((a,b)=>a.distanceMeters-b.distanceMeters).slice(0,10);
 // Nearby alternatives within 30 m of the closest road require visual review.
 const ambiguous=candidates.length>1&&candidates[1].distanceMeters-candidates[0].distanceMeters<=30;
 // A distant nearest road is not a reliable match, even with no close alternative.
 const distant=candidates.length>0&&candidates[0].distanceMeters>50;
 return {candidates,ambiguous,distant};
}
