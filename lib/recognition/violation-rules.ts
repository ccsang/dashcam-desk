import {createHash} from 'node:crypto';
import {parseExifDateTime} from '../media/date.ts';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface ViolationRule {
  id: string; displayName: string; code: string | null;
  source?: string | null; effectiveFrom?: string | null; effectiveTo?: string | null;
}
export interface ViolationRules { schemaVersion:number; jurisdiction:string; rules:ViolationRule[]; revision?:string }

export function parseViolationRules(value: unknown): ViolationRules {
  const data=value as ViolationRules;
  if(!data || !Number.isInteger(data.schemaVersion) || typeof data.jurisdiction!=='string' || !Array.isArray(data.rules))throw new Error('违法规则文件格式无效。');
  const ids=new Set<string>();
  for(const rule of data.rules) {
    if(!rule || typeof rule.id!=='string' || !rule.id || ids.has(rule.id) || typeof rule.displayName!=='string' || !rule.displayName.trim() || !(rule.code===null || typeof rule.code==='string'))throw new Error('违法规则标识重复或内容无效。');
    for(const field of ['source','effectiveFrom','effectiveTo'] as const)if(rule[field]!=null&&typeof rule[field]!=='string')throw new Error('规则来源或日期字段无效。');
    const start=rule.effectiveFrom?ruleDate(rule.effectiveFrom):null,end=rule.effectiveTo?ruleDate(rule.effectiveTo):null;
    if(rule.effectiveFrom&&!start||rule.effectiveTo&&!end||start&&end&&end.getTime()<=start.getTime())throw new Error('规则生效日期无效或日期范围倒置。');
    ids.add(rule.id);
  }
  return data;
}
function ruleDate(value:unknown):Date|null {
 if(typeof value!=='string')return null;
 const expanded=/^\d{4}-\d{2}-\d{2}$/u.test(value)?`${value}T00:00:00+08:00`:value;
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(expanded))return null;
 return parseExifDateTime(expanded.replace(/^(\d{4})-(\d{2})-(\d{2})/u,'$1:$2:$3'));
}
export function activeRuleCode(rule: ViolationRule | undefined, eventTime: string): string {
 if(!rule?.code||typeof rule.source!=='string'||!rule.effectiveFrom)return '';
 try{const url=new URL(rule.source);if(url.protocol!=='https:'||!url.hostname||url.username||url.password)return '';}catch{return '';}
 const at=ruleDate(eventTime),start=ruleDate(rule.effectiveFrom),end=rule.effectiveTo?ruleDate(rule.effectiveTo):null;
 if(!at||!start||rule.effectiveTo&&!end)return '';
 return at.getTime()>=start.getTime()&&(!end||at.getTime()<end.getTime())?rule.code:'';
}
export async function loadViolationRules(): Promise<ViolationRules> {
 const raw=await readFile(resolve(process.cwd(),'config','violation-rules.json'),'utf8');
 return {...parseViolationRules(JSON.parse(raw)),revision:createHash('sha256').update(raw).digest('hex')};
}
