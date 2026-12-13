'use client';
import { Input } from './ui/input';
import { Checkbox } from './ui/checkbox';
import { NativeSelect } from './ui/native-select';
import { useRef, useState } from 'react';
import { Button } from './ui/button';
import { cn } from '../lib/utils';
export { shouldPromptVideoClockCalibration } from '../lib/media/clock-calibration-prompt';
export interface ClockVideo {id:string;name:string;sourceFingerprint:string;clockRevision:string;streamUrl:string;startTime:string|null;timestampSource:string}
export function VideoClockEditor({
  videos,
  onSaved,
  disabled,
  unmatchedCount = 0,
  className,
}: {
  videos: ClockVideo[];
  onSaved: () => Promise<unknown>;
  disabled: boolean;
  unmatchedCount?: number;
  className?: string;
}) {
 const [id, setId] = useState('');
 const video = videos.find(item => item.id === id);
 const missingCount = videos.filter(item => !item.startTime).length;
 const summaryDetail = [
   missingCount ? `${missingCount} 段缺少拍摄时间` : '',
   unmatchedCount ? `${unmatchedCount} 张照片未匹配到视频` : '',
 ].filter(Boolean).join(' · ') || '仅在画面时间偏差时使用';
 return <details className={cn('mb-3 shrink-0 max-h-[42dvh] overflow-y-auto rounded-xl border border-border bg-card p-3.5', className)}>
  <summary className="cursor-pointer text-sm font-medium">校准视频起点（{summaryDetail}）</summary>
  <p className="my-2 text-xs leading-5 text-muted-foreground">何时使用：当视频文件（如 .mov）缺少拍摄时间、或导入的照片与视频对不上时刻时使用。改变什么：按你填写的画面北京时间反算视频起点并写入本地索引缓存，重新配对照片和视频；不修改原视频，已有复核需重新确认。</p>
  <NativeSelect aria-label="待校准视频" value={id} disabled={disabled} onChange={event => setId(event.target.value)} className="w-full rounded border p-2 text-sm">
   <option value="">请选择视频</option>{videos.map(v => <option key={v.id} value={v.id}>{v.name}{v.startTime ? '' : ' · 缺少起点'}</option>)}
  </NativeSelect>
  {video ? <ClockForm key={`${video.id}:${video.sourceFingerprint}:${video.clockRevision}`} video={video} onSaved={onSaved} disabled={disabled} /> : null}
 </details>;
}
function ClockForm({video,onSaved,disabled}:{video:ClockVideo;onSaved:()=>Promise<unknown>;disabled:boolean}){
 const player=useRef<HTMLVideoElement>(null);
 const [time,setTime]=useState(''),[confirmed,setConfirmed]=useState(false),[offset,setOffset]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function save(){
  if(!player.current||!confirmed||!time.trim())return;
  const localTime = time.trim().replace(' ', 'T');
  const frameTime = localTime.length === 16 ? `${localTime}:00` : localTime;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/u.test(frameTime)) {
   setError('请按 YYYY-MM-DD HH:mm:ss 输入画面时刻。');
   return;
  }
  player.current.pause();
  setBusy(true);setError('');
  try{
   const response=await fetch(`/api/local/video-clock/${encodeURIComponent(video.id)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sourceFingerprint:video.sourceFingerprint,clockRevision:video.clockRevision,frameOffsetSeconds:player.current.currentTime,frameTime:`${frameTime}+08:00`,confirmed:true})});
   if(!response.ok){const body=await response.json() as {error?:{message?:string}};throw new Error(body.error?.message??'校准保存失败，请重试。');}
   await onSaved();
  }catch(value){setError(value instanceof Error?value.message:String(value));}
  finally{setBusy(false);}
 }
 return <div className="mt-3 space-y-3 text-sm">
  {/* eslint-disable-next-line jsx-a11y/media-has-caption -- 原始行车记录仪视频没有字幕轨。 */}
  <video ref={player} src={video.streamUrl} controls preload="metadata" className="max-h-80 w-full" onPlay={()=>setConfirmed(false)} onTimeUpdate={()=>{const current=player.current?.currentTime??0;if(Math.abs(current-offset)>0.000001)setConfirmed(false);setOffset(current);}} />
  <p>当前起点：{video.startTime?new Date(video.startTime).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'待确认'}（北京时间）</p>
  <p>当前画面位于片内 {offset.toFixed(3)} 秒</p>
  <label htmlFor="video-clock-time" className="block">
   画面时刻（北京时间）
   <Input id="video-clock-time" placeholder="YYYY-MM-DD HH:mm:ss" autoComplete="off" spellCheck={false}
    value={time} onChange={event=>{setTime(event.target.value);setConfirmed(false);}} className="mt-1" />
  </label>
  <label htmlFor="video-clock-confirm" className="flex items-start gap-2"><Checkbox id="video-clock-confirm" checked={confirmed} onCheckedChange={checked=>{player.current?.pause();setConfirmed(checked);}} />我已核对这张暂停画面的时刻</label>
  <Button disabled={disabled||busy||!confirmed||!time} onClick={()=>{void save();}}>保存起点并重新匹配</Button>
  {error?<p role="alert" className="text-red-300">{error}</p>:null}
 </div>;
}
