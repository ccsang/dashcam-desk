'use client';
import * as React from 'react';import {logUsage,beginUsageVisit,endUsageVisit,type VisitHandoff} from '../lib/telemetry/client';
import type {ReviewStep} from '../lib/telemetry/schema';
export function ReviewUsage({eventId,step,ready,group,interactive,featureBits,handoff}:{eventId:string;step?:ReviewStep;ready?:boolean;group:string;interactive:boolean;featureBits:number;handoff?:VisitHandoff}){
 const readyEvent=React.useRef<string|null>(null);
 const interactiveEvent=React.useRef<string|null>(null);
 React.useEffect(()=>{
  const visitId=beginUsageVisit(eventId,featureBits);
  readyEvent.current = null;
  interactiveEvent.current = null;
  const started=performance.now();let last=started,lastInteraction=started;
  logUsage('review_open',eventId);
  const interact=()=>{lastInteraction=performance.now();};
  const tick=()=>{const now=performance.now();if(document.visibilityState==='visible'&&document.hasFocus()&&now-lastInteraction<60000)logUsage('review_active',eventId,{durationMs:Math.min(now-last,15000)});last=now;};
  document.addEventListener('pointerdown',interact);document.addEventListener('keydown',interact);const timer=setInterval(tick,15000);
  return ()=>{tick();clearInterval(timer);document.removeEventListener('pointerdown',interact);document.removeEventListener('keydown',interact);logUsage('review_close',eventId,{visitId,durationMs:performance.now()-started});endUsageVisit(eventId,visitId);};
 },[eventId,featureBits]);
 React.useEffect(()=>{if(ready && readyEvent.current!==eventId){readyEvent.current=eventId;logUsage('review_ready',eventId);}},[eventId,ready]);
 React.useEffect(()=>{
  if (!interactive || interactiveEvent.current===eventId) return;
  interactiveEvent.current = eventId;
  logUsage('review_interactive',eventId);
  if (handoff) logUsage('navigation_ready',eventId,{previousVisitId:handoff.previousVisitId,durationMs:performance.now()-handoff.started});
 },[interactive,eventId,handoff]);
 React.useEffect(()=>{logUsage('group_view',eventId,{action:group});},[eventId,group]);
 React.useEffect(()=>{if(step)logUsage('step_change',eventId,{step});},[eventId,step]);
 return null;
}
