'use client';
import {logUsage} from '../lib/telemetry/client';
import { Checkbox } from './ui/checkbox';
import * as React from 'react';
import {Button} from '@/components/ui/button';
type ResponseData={sha256:string;confirmation?:{confirmedAt:string};confirmedAt:string;error?:{message:string}};

export function UploadReview({eventId,caseId,inline=false,previewReady=false,onConfirmed}:{eventId:string;caseId:string;inline?:boolean;previewReady?:boolean;onConfirmed?:(exportId:string,confirmed:boolean)=>void}) {
 const base=`/api/local/exports/${encodeURIComponent(eventId)}/${encodeURIComponent(caseId)}`;
 const [opened,setOpened]=React.useState(inline);
 const [sha,setSha]=React.useState('');
 const [loaded,setLoaded]=React.useState(false);
 const [plate,setPlate]=React.useState(false),[processComplete,setProcessComplete]=React.useState(false);
 const [confirmed,setConfirmed]=React.useState<string|null>(null);
 const [error,setError]=React.useState(''),[saving,setSaving]=React.useState(false);
 React.useEffect(()=>{
  if(!opened)return;
  const controller=new AbortController();
  void fetch(base+'/quality',{signal:controller.signal}).then(async response=>{
   const data=await response.json() as ResponseData;if(!response.ok)throw new Error(data.error?.message??'无法读取提交视频。');
   if(controller.signal.aborted)return;
   setSha(data.sha256);setConfirmed(data.confirmation?.confirmedAt??null);
   onConfirmed?.(caseId, Boolean(data.confirmation));
  }).catch(failure=>{if(!controller.signal.aborted){setError(String(failure));onConfirmed?.(caseId,false);}});
  return ()=>controller.abort();
 },[opened,base,caseId,onConfirmed]);
 const save=async(confirmedBoth = false)=>{
  setSaving(true);setError('');
  try {
   const plateReadable = confirmedBoth || plate;
   const complete = confirmedBoth || processComplete;
   const response=await fetch(base+'/quality',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sha256:sha,plateReadable,processComplete:complete})});
   const data=await response.json() as ResponseData;if(!response.ok)throw new Error(data.error?.message??'确认保存失败。');
   setPlate(true);
   setProcessComplete(true);
   setConfirmed(data.confirmedAt);
   onConfirmed?.(caseId, true);
   logUsage('output_confirmed',eventId,{materialHash:sha});
  }catch(failure){setError(String(failure));}finally{setSaving(false);}
 };
 const ready=inline?previewReady:loaded;
 return <div className="upload-review grid gap-3 rounded-md border border-border p-3" aria-label="成品视频复核">
  {!inline ? <Button size="sm" variant="outline" onClick={()=>{setSha('');setConfirmed(null);setLoaded(false);setPlate(false);setProcessComplete(false);setError('');setOpened(value=>!value);}}>{opened?'收起提交视频':'播放并复核提交视频'}</Button> : <p className="text-sm font-medium">成品复核</p>}
  {opened?<>
   {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- 原始案件音轨未生成字幕，避免虚构证据转写。 */}
   {!inline ? <video key={sha} controls preload="metadata" src={sha?base+'/video?sha256='+encodeURIComponent(sha):undefined} className="aspect-video w-full bg-black" onLoadedData={()=>setLoaded(true)} onError={()=>{setLoaded(false);setError('无法播放该提交视频。可打开视频用本机播放器核对；H.265 不兼容时请选择 H.264 重新导出。');}} aria-label="实际导出的提交视频" /> : null}
   {!inline ? <a className="text-sm text-primary underline" href={base+'/video'} target="_blank" rel="noreferrer">打开实际提交视频</a> : null}
   {!inline ? <p className="text-xs text-muted-foreground">请播放实际成品，核对车牌、标线和完整过程。</p> : null}
   {confirmed?<output className="text-sm text-primary">已复核可提交：{new Date(confirmed).toLocaleString()}</output>:inline?<>
    <ul className="space-y-1 text-xs text-muted-foreground">
     <li>• 车牌、标线及成品信息清晰可辨</li>
     <li>• 违法过程完整，三张证据图与成品一致</li>
    </ul>
    <Button size="sm" disabled={!ready||!sha||saving} onClick={()=>void save(true)}>
     {saving?'正在保存…':!ready?'等待成品画面加载…':'确认成品无误'}
    </Button>
   </>:<>
    <label htmlFor={`upload-plate-${caseId}`} className="flex gap-2 text-sm"><Checkbox id={`upload-plate-${caseId}`} checked={plate} disabled={!ready||!sha} onCheckedChange={setPlate} />车牌、标线及成品信息清晰可辨</label>
    <label htmlFor={`upload-process-${caseId}`} className="flex gap-2 text-sm"><Checkbox id={`upload-process-${caseId}`} checked={processComplete} disabled={!ready||!sha} onCheckedChange={setProcessComplete} />违法过程完整，三张证据图与成品一致</label>
    <Button size="sm" disabled={!ready||!sha||!plate||!processComplete||saving} onClick={()=>void save()}>{saving?'保存中':'保存本视频复核结果'}</Button>
   </>}
   {error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}
  </>:null}
 </div>;
}
