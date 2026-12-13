import {createHash} from 'node:crypto';
import {unambiguousPlateSuggestion} from '../review/recognition-suggestions.ts';
import {evidenceAnalysisKey} from '../review/evidence-analysis.ts';
import type {ReviewRecord} from '../review/document.ts';
import {timingNames,cacheCountNames,comparisonFields,type OperationKind,type UsageIdentity} from './schema.ts';
export {comparisonFields} from './schema.ts';

const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const text=(value:unknown)=>typeof value==='string'?value.slice(0,3000):'';
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const pick=(value:unknown,keys:string[])=>Object.fromEntries(keys.filter(k=>{const v=object(value)[k];return v===null||typeof v==='string'||(typeof v==='number'&&Number.isFinite(v));}).map(k=>[k,object(value)[k]]));

function projectCloud(value:unknown){
  const cloud=object(value);
  return cloud.status?{model:text(cloud.model),status:text(cloud.status),phenomenonId:text(cloud.phenomenonId),
      startSeconds:number(cloud.startSeconds),durationSeconds:number(cloud.durationSeconds),eventTime:text(cloud.eventTime),
      target:{plate:text(object(cloud.target).plate),videoId:text(object(cloud.target).videoId),fingerprint:text(object(cloud.target).fingerprint),offsetSeconds:number(object(cloud.target).offsetSeconds)},
      explanation:text(cloud.explanation),initialExplanation:text(cloud.initialExplanation),processComplete:cloud.processComplete===true,
      missing:(Array.isArray(cloud.missing)?cloud.missing:[]).map(text),
      observations:(Array.isArray(cloud.observations)?cloud.observations:[]).map(value=>{const o=object(value);return {seconds:number(o.seconds),fact:text(o.fact),targetVisible:o.targetVisible===true,roadVisible:o.roadVisible===true};}),
      identityAudit:(Array.isArray(cloud.identityAudit)?cloud.identityAudit:[]).map(value=>{const o=object(value);return {observationIndex:number(o.observationIndex),matchesTarget:typeof o.matchesTarget==='boolean'?o.matchesTarget:null,
        leftMarking:text(o.leftMarking),rightMarking:text(o.rightMarking),crossing:text(o.crossing),roadClaimSupported:typeof o.roadClaimSupported==='boolean'?o.roadClaimSupported:null};}),
      usage:pick(cloud.usage,['inputTokens','outputTokens','thinkingTokens','estimatedUsd','pricingDate'])}:null;
}

/** Persist model observations, never request bodies, credentials, image bytes or proxy paths. */
export function projectAnalysis(value:unknown){
  const a=object(value);
  const plates=(Array.isArray(a.plates)?a.plates:[]).map(value=>{
    const p=object(value),box=object(p.bbox);
    return {text:text(p.text),confidence:number(p.confidence)??0,inferredPrefix:p.inferredPrefix===true,
      engine:text(p.engine),sourceVideoId:text(p.sourceVideoId),sourceFingerprint:text(p.sourceFingerprint),
      frameOffsetSeconds:number(p.frameOffsetSeconds),bbox:{x:number(box.x)??0,y:number(box.y)??0,width:number(box.width)??0,height:number(box.height)??0}};
  });
  return {analyzedAt:text(a.analyzedAt),evidenceKey:text(a.evidenceKey),confirmedPlate:text(a.confirmedPlate),
    location:Object.fromEntries(['road','direction','nearbyIntersection','province','city','district','provider'].map(k=>[k,text(object(a.location)[k])])),
    direction:{value:text(object(a.direction).value)},
    violation:Object.fromEntries(['displayName','candidateCode','phenomenonId','source'].map(k=>[k,text(object(a.violation)[k])])),
    plates,timingsMs:pick(a.timingsMs,[...timingNames]),cacheCounts:pick(a.cacheCounts,[...cacheCountNames]),recognitionVersions:pick(a.recognitionVersions,['pipeline','vision','plate']),
    cloudRounds:(Array.isArray(a.cloudRounds)?a.cloudRounds:[]).map(value=>{const r=object(value);return {phase:text(r.phase),judgment:projectCloud(r.judgment)};}),
    cloudJudgment:projectCloud(a.cloudJudgment)};
}
export function analysisSuggestions(value:unknown){
  const a=projectAnalysis(value);
  return {plate:unambiguousPlateSuggestion(a.plates),road:a.location.road,direction:a.direction.value,
    nearbyIntersection:a.location.nearbyIntersection,
    violationType:a.cloudJudgment?.status==='supported'?a.violation.displayName:'',
    violationCode:a.cloudJudgment?.status==='supported'?a.violation.candidateCode:''};
}
export function normalizeComparison(field:string,value:string){
  const trimmed=value.trim().normalize('NFKC');
  return field==='plate'?trimmed.toUpperCase().replace(/[·•.。\s:_-]/gu,''):trimmed.replace(/\s+/gu,' ');
}
export function compareSuggestions(suggestions:Record<string,string>,fields:Record<string,string|undefined>){
  return Object.fromEntries(comparisonFields.map(field=>{
    const raw=suggestions[field]??'',final=fields[field]??'';
    return [field,!raw.trim()?'missing_suggestion':raw===final?'unchanged':normalizeComparison(field,raw)===normalizeComparison(field,final)?'format_only':'changed'];
  }));
}
export interface ReviewMeasurement {id:string;eventId:string;kind:'analysis'|'confirmed';recordedAt:string;revision:number|null;payload:Record<string,unknown>}
export function analysisMeasurement(eventId:string,analysis:unknown,operation:OperationKind):ReviewMeasurement{
  const payload={operation,analysis:projectAnalysis(analysis)};
  return {id:createHash('sha256').update(eventId+JSON.stringify(payload)).digest('hex'),eventId,kind:'analysis',recordedAt:new Date().toISOString(),revision:null,payload};
}
export function confirmedMeasurement(review:ReviewRecord, usage?: UsageIdentity):ReviewMeasurement{
  const a=object(review.draft.analysis);
  const stale=typeof a.evidenceKey==='string' && a.evidenceKey!==evidenceAnalysisKey(review.draft.evidence??[]);
  const suggestions=analysisSuggestions(stale?null:a);
  const payload={sourceKey:review.draft.sourceKey,evidence:review.draft.evidence??[],
    analysisAt:text(a.analyzedAt),evidenceKey:stale?'':text(a.evidenceKey),
    fields:review.draft.fields,suggestions,comparison:compareSuggestions(suggestions,review.draft.fields),
    meaning:'用户确认的最终案件与机器建议差分；不是识别准确率真值'};
  const measured = {...payload, ...(usage ? {usage} : {})};
  const unique = usage ? String(review.revision) : '';
  return {id:createHash('sha256').update(review.eventId+unique+JSON.stringify(measured)).digest('hex'),eventId:review.eventId,kind:'confirmed',recordedAt:review.updatedAt,revision:review.revision,payload:measured};
}
