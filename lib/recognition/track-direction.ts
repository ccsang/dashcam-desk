import type {GpsTrackPoint} from '../media/gps-dat.ts';
import {gpsDistanceMeters} from '../matcher/event-matcher.ts';

type Direction={value:string;bearingDegrees:number};
export interface TrackDirectionAssessment {
  direction:Direction|null;
  reason:'available'|'invalid-time'|'insufficient-track'|'discontinuous-track'|'conflicting-track'|'insufficient-motion'|'turning';
  evidence:{startTime:string;endTime:string;sampleCount:number;distanceMeters:number;beforeBearingDegrees:number|null;afterBearingDegrees:number|null}|null;
}
function bearing(from:GpsTrackPoint,to:GpsTrackPoint):number {
  const lat1=from.gps.latitude*Math.PI/180,lat2=to.gps.latitude*Math.PI/180;
  const deltaLon=(to.gps.longitude-from.gps.longitude)*Math.PI/180;
  return (Math.atan2(Math.sin(deltaLon)*Math.cos(lat2),Math.cos(lat1)*Math.sin(lat2)-Math.sin(lat1)*Math.cos(lat2)*Math.cos(deltaLon))*180/Math.PI+360)%360;
}
const rounded=(value:number)=>Math.round(value*10)/10;
/** Local movement heuristics, not a calibrated direction accuracy estimate.
 * Require movement on both sides of the event; an averaged corner is not a heading.
 */
export function analyzeTrackDirection(input:readonly GpsTrackPoint[],iso:string):TrackDirectionAssessment {
  const target=Date.parse(iso);
  const result=(reason:TrackDirectionAssessment['reason'],evidence:TrackDirectionAssessment['evidence']=null,direction:Direction|null=null):TrackDirectionAssessment=>({reason,evidence,direction});
  if(!Number.isFinite(target))return result('invalid-time');
  const points=input.filter(point=>Number.isFinite(point.capturedAt.getTime())&&Number.isFinite(point.gps.latitude)&&Math.abs(point.gps.latitude)<=90&&Number.isFinite(point.gps.longitude)&&Math.abs(point.gps.longitude)<=180).sort((a,b)=>a.capturedAt.getTime()-b.capturedAt.getTime());
  const before=points.findLast(point=>point.capturedAt.getTime()<=target-3000);
  const after=points.find(point=>point.capturedAt.getTime()>=target+3000);
  if(!before||!after||target-before.capturedAt.getTime()>15000||after.capturedAt.getTime()-target>15000)return result('insufficient-track');
  const segment=points.filter(point=>point.capturedAt>=before.capturedAt&&point.capturedAt<=after.capturedAt);
  const evidence:NonNullable<TrackDirectionAssessment['evidence']>={startTime:before.capturedAt.toISOString(),endTime:after.capturedAt.toISOString(),sampleCount:segment.length,distanceMeters:rounded(gpsDistanceMeters(before.gps,after.gps)),beforeBearingDegrees:null,afterBearingDegrees:null};
  for(let i=1;i<segment.length;i++){
    const seconds=(segment[i].capturedAt.getTime()-segment[i-1].capturedAt.getTime())/1000;
    const distance=gpsDistanceMeters(segment[i-1].gps,segment[i].gps);
    if(seconds===0&&distance>1)return result('conflicting-track',evidence);
    if(seconds>5||(seconds>0&&distance/seconds>70))return result('discontinuous-track',evidence);
  }
  const pivot=segment.reduce((nearest,point)=>Math.abs(point.capturedAt.getTime()-target)<Math.abs(nearest.capturedAt.getTime()-target)?point:nearest);
  if(Math.abs(pivot.capturedAt.getTime()-target)>1000)return result('insufficient-track',evidence);
  // Below 5 m per side, GPS noise can dominate the measured bearing.
  if(gpsDistanceMeters(before.gps,pivot.gps)<5||gpsDistanceMeters(pivot.gps,after.gps)<5)return result('insufficient-motion',evidence);
  const incoming=bearing(before,pivot),outgoing=bearing(pivot,after);
  evidence.beforeBearingDegrees=rounded(incoming)%360;evidence.afterBearingDegrees=rounded(outgoing)%360;
  const difference=Math.abs(((outgoing-incoming+540)%360)-180);
  if(difference>45)return result('turning',evidence);
  const combined=bearing(before,after);
  const labels=['向北','向东北','向东','向东南','向南','向西南','向西','向西北'];
  return result('available',evidence,{value:labels[Math.round(combined/45)%8],bearingDegrees:rounded(combined)%360});
}
/** Compatibility entry point for callers that only need a supported direction. */
export function trackDirection(points:readonly GpsTrackPoint[],iso:string):Direction|null {
  return analyzeTrackDirection(points,iso).direction;
}
