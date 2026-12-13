'use client';
import {usageIdentity} from '../lib/telemetry/client';
import * as React from 'react';
import {Dialog,DialogContent,DialogTitle} from './ui/dialog';
import {Button} from './ui/button';
import {Textarea} from './ui/textarea';
import {TaskFeedback} from './task-feedback';
export type OfflineCommand='transfer_offline'|'offline_reported'|'update_offline';
export function OfflineReferralDialog({open,onOpenChange,cases,action='transfer_offline',beforeCommand,onSaved,initialNote}: {
  open:boolean;onOpenChange:(open:boolean)=>void;
  cases:{caseId:string;plate?:string}[];action?:OfflineCommand;
  beforeCommand?:()=>Promise<boolean>;onSaved:()=>void;
  initialNote?:string;
}) {
  return <OfflineReferralForm key={`${open}:${action}:${cases.map(c=>c.caseId).join(',')}`} {...{open,onOpenChange,cases,action,beforeCommand,onSaved,initialNote}} />;
}
function OfflineReferralForm({open,onOpenChange,cases,action,beforeCommand,onSaved,initialNote}: {
  open:boolean;onOpenChange:(open:boolean)=>void;cases:{caseId:string;plate?:string}[];action:OfflineCommand;
  beforeCommand?:()=>Promise<boolean>;onSaved:()=>void;initialNote?:string;
}) {
  const [note,setNote]=React.useState(initialNote ?? (action==='transfer_offline' ? '车牌不清晰，需线下向交警反馈' : ''));
  const [remaining,setRemaining]=React.useState(cases);
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState('');
  const [progress,setProgress]=React.useState(0);
  const locked=React.useRef(false);
  const title=action==='transfer_offline' ? '转线下反馈' : action==='offline_reported' ? '记录已线下反馈' : '线下反馈备注';
  async function save() {
    if(locked.current)return;locked.current=true;setBusy(true);setError('');setProgress(0);
    try {
      if(beforeCommand && !await beforeCommand()) {setError('草稿尚未保存，请先重试保存。');return;}
      const failed:typeof cases=[],messages:string[]=[];
      for(const [i,item] of remaining.entries()) {
        try {
          const state=await fetch(`/api/local/history/${item.caseId}/state`);
          if(!state.ok)throw Error('无法读取案件状态');
          const {revision}=await state.json() as {revision:number};
          const response=await fetch(`/api/local/history/${item.caseId}/command`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({usage:usageIdentity(item.caseId),command:action,revision,requestId:crypto.randomUUID(),note})});
          const result=await response.json() as {error?:{message?:string}};if(!response.ok)throw Error(result.error?.message ?? '操作失败');
        } catch(e){failed.push(item);messages.push(`${item.plate || '案件'}：${e instanceof Error?e.message:'操作失败'}`);}
        setProgress(i+1);
      }
      setRemaining(failed);onSaved();
      if(!failed.length)onOpenChange(false);else setError(messages.join('；'));
    }catch(e){setError(e instanceof Error?e.message:'操作失败');}
    finally{locked.current=false;setBusy(false);}
  }
  return <Dialog open={open} onOpenChange={value=>{if(!busy)onOpenChange(value);}}>
    <DialogContent><DialogTitle>{title}{cases.length>1 ? ` · ${cases.length} 项` : ''}</DialogTitle>
      <p className="text-sm text-muted-foreground">{action==='transfer_offline' ? '保留证据，停止线上平台提交。车牌可留空，之后可在案件库集中处理。' : '记录联系交警的时间、方式及沟通情况。线下反馈不会标记为平台审核通过。'}</p>
      <Textarea aria-label="线下反馈备注" placeholder="转线下原因 / 联系方式 / 沟通情况（选填）" value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} disabled={busy} />
      {busy ? <TaskFeedback label={title} detail={`${progress} / ${remaining.length}`} value={remaining.length ? progress/remaining.length*100 : 100} /> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={()=>onOpenChange(false)}>取消</Button><Button disabled={busy} onClick={()=>void save()}>{error ? '重试未完成项' : title}</Button></div>
    </DialogContent>
  </Dialog>;
}
