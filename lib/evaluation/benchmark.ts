import {normalizeComparison,projectAnalysis} from '../telemetry/snapshots.ts';
import {unambiguousPlateSuggestion} from '../review/recognition-suggestions.ts';
import {evidenceAnalysisKey} from '../review/evidence-analysis.ts';
import type {EvidenceSelection} from '../review/evidence.ts';
export const markingKinds=['solid','dashed','solid-dashed','double-solid','none','unknown'] as const;
type Marking=typeof markingKinds[number];
export interface EvaluationLabels {
  annotatedBy:string|null;
  annotatedAt:string|null;
  category:'routine'|'difficult'|'normal'|'insufficient'|null;
  plate:{readable:boolean|null;text:string|null};
  identity:Array<'same'|'different'|'unknown'|null>;
  road:string|null;
  markings:Array<{left:Marking|null;right:Marking|null}>;
  behavior:{status:'supported'|'no-event'|'insufficient'|null;phenomenonId:string|null};
  note:string;
}
export function emptyLabels():EvaluationLabels{return {annotatedBy:null,annotatedAt:null,category:null,plate:{readable:null,text:null},identity:[null,null,null],road:null,
  markings:[0,1,2].map(()=>({left:null,right:null})),behavior:{status:null,phenomenonId:null},note:''};}
export function parseLabels(value:unknown):EvaluationLabels{
  const l=value as EvaluationLabels;
  if(!l||!l.plate||!l.behavior||!Array.isArray(l.identity)||l.identity.length!==3||!Array.isArray(l.markings)||l.markings.length!==3)throw Error('标注结构无效。');
  const nullableText=(s:unknown)=>s===null||(typeof s==='string'&&s.length<=3000);
  if(!nullableText(l.annotatedBy)||!nullableText(l.annotatedAt)||!nullableText(l.road)||!nullableText(l.plate.text)||!nullableText(l.behavior.phenomenonId)||typeof l.note!=='string'||l.note.length>3000||
    ![null,'routine','difficult','normal','insufficient'].includes(l.category)||![null,true,false].includes(l.plate.readable)||
    l.identity.some(v=>![null,'same','different','unknown'].includes(v))||l.markings.some(m=>!m||![null,...markingKinds].includes(m.left)||![null,...markingKinds].includes(m.right))||
    ![null,'supported','no-event','insufficient'].includes(l.behavior.status))throw Error('标注字段无效。');
  const hasTruth=l.plate.readable!==null||l.road!==null||l.identity.some(v=>v!==null)||l.markings.some(m=>m.left!==null||m.right!==null)||l.behavior.status!==null;
  if(hasTruth&&(!l.annotatedBy?.trim()||!l.annotatedAt||!Number.isFinite(Date.parse(l.annotatedAt))))throw Error('填写真值后需记录标注人和标注时间。');
  if(l.plate.readable===true&&!l.plate.text?.trim())throw Error('车牌可辨时需填写整牌真值。');
  if(l.plate.readable!==true&&l.plate.text!==null)throw Error('不可辨或未标注的车牌不能填写号码真值。');
  if(l.behavior.status==='supported'&&!l.behavior.phenomenonId?.trim())throw Error('支持行为时需填写现象 id。');
  return l;
}
export interface EvaluationSample {id:string;groupKey:string;split:'development'|'validation';prediction:ReturnType<typeof projectAnalysis>;labels:EvaluationLabels;evidence?:EvidenceSelection[]}
function score(){return {labeled:0,predicted:0,correct:0,wrong:0,abstained:0};}
function observe(s:ReturnType<typeof score>,truth:unknown,prediction:unknown){
  s.labeled++;if(prediction===null||prediction===undefined||prediction==='unknown'||prediction===''){s.abstained++;return;}
  s.predicted++;if(truth===prediction)s.correct++;else s.wrong++;
}
export function evaluateSamples(samples:EvaluationSample[],highConfidence=.95){
  if(!Number.isFinite(highConfidence)||highConfidence<0||highConfidence>1)throw Error('高分阈值必须在 0～1。');
  const plateTop1=score(),plateTopN=score(),identity=score(),road=score(),marking=score(),behavior=score();
  const highScore={predicted:0,wrong:0};const refusal={insufficientLabeled:0,correct:0,normalLabeled:0,normalCorrect:0,judgeableLabeled:0,overRefused:0};
  const errors:Array<{id:string;field:string}>=[];
  let mismatchedIdentityScope=0;
  const keys=new Set<string>();
  for(const s of samples){if(keys.has(s.id))throw Error('重复样本 id。');keys.add(s.id);const l=parseLabels(s.labels),p=projectAnalysis(s.prediction);
    const unique=new Map<string,typeof p.plates[number]>();
    for(const x of p.plates.filter(x=>!x.inferredPrefix).sort((a,b)=>b.confidence-a.confidence)){const key=normalizeComparison('plate',x.text);if(!unique.has(key))unique.set(key,x);}
    const plates=[...unique.values()];
    const first=plates[0];
    if(l.plate.readable===true){
      const truth=normalizeComparison('plate',l.plate.text!);observe(plateTop1,truth,first?normalizeComparison('plate',first.text):null);
      observe(plateTopN,true,plates.length?plates.slice(0,3).some(x=>normalizeComparison('plate',x.text)===truth):null);
      const automatic=unambiguousPlateSuggestion(p.plates),accepted=plates.find(x=>normalizeComparison('plate',x.text)===normalizeComparison('plate',automatic));
      if(accepted&&accepted.confidence>=highConfidence){highScore.predicted++;if(normalizeComparison('plate',accepted.text)!==truth)highScore.wrong++;}
      if(first&&normalizeComparison('plate',first.text)!==truth)errors.push({id:s.id,field:'plate'});
    }
    const checks=p.cloudJudgment?.identityAudit??[];
    const selectedScope=Boolean(p.evidenceKey&&s.evidence?.length===3&&evidenceAnalysisKey(s.evidence)===p.evidenceKey);
    if(!selectedScope&&(l.identity.some(x=>x!==null)||l.markings.some(x=>x.left!==null||x.right!==null)))mismatchedIdentityScope++;
    for(let i=0;i<3;i++){
      if(!selectedScope)continue;
      const check=checks.find(c=>c.observationIndex===i);
      if(l.identity[i]!==null&&l.identity[i]!=='unknown')observe(identity,l.identity[i],check?.matchesTarget===true?'same':check?.matchesTarget===false?'different':null);
      for(const side of ['left','right'] as const){const truth=l.markings[i][side];if(truth!==null&&truth!=='unknown')observe(marking,truth,check?.[side==='left'?'leftMarking':'rightMarking']??null);}
    }
    if(l.road!==null)observe(road,normalizeComparison('road',l.road),normalizeComparison('road',p.location.road));
    if(l.behavior.status!==null){const predicted=p.cloudJudgment?.status??null;
      const matches=predicted===l.behavior.status&&(l.behavior.status!=='supported'||p.cloudJudgment?.phenomenonId===l.behavior.phenomenonId);
      observe(behavior,true,predicted?matches:null);
      if(l.behavior.status==='insufficient'){refusal.insufficientLabeled++;if(predicted==='insufficient')refusal.correct++;}
      else {refusal.judgeableLabeled++;if(predicted==='insufficient')refusal.overRefused++;if(l.behavior.status==='no-event'){refusal.normalLabeled++;if(predicted==='no-event')refusal.normalCorrect++;}}
    }
  }
  const groupSplits=new Map<string,Set<string>>();for(const s of samples){const splits=groupSplits.get(s.groupKey)??new Set();splits.add(s.split);groupSplits.set(s.groupKey,splits);}
  if([...groupSplits.values()].some(s=>s.size>1))throw Error('共享素材组跨开发／验证分组，请重新分组。');
  return {schemaVersion:1,mode:'saved-output',note:'对已保存的机器输出评分，不重跑 OCR 或云端；未标注字段不计准确率。Top-1 是最高分候选与人工目标整牌匹配，含目标选择错误；高分错牌只统计无歧义自动建议。分层样本结果不代表日常分布。',
    samples:samples.length,annotatedSamples:samples.filter(s=>s.labels.annotatedBy&&s.labels.annotatedAt).length,mismatchedIdentityScope,
    metrics:Object.fromEntries(Object.entries({plateTop1,plateTop3:plateTopN,identity,road,marking,behavior}).map(([name,s])=>[name,{...s,accuracy:s.predicted?s.correct/s.predicted:null,coverage:s.labeled?s.predicted/s.labeled:null}])),refusal,
    highConfidence:{threshold:highConfidence,...highScore,wrongRate:highScore.predicted?highScore.wrong/highScore.predicted:null,zeroErrorsUpper95:highScore.predicted&&highScore.wrong===0?1-Math.pow(.05,1/highScore.predicted):null},errors};
}
