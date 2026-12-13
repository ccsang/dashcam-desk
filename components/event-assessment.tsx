'use client';
import { Button } from './ui/button';

import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  MapPin,
  Target,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';

import type {
  EventAssessment,
  EventAssessmentStage,
} from '@/lib/review/event-assessment';

const statusLabel: Record<EventAssessment['status'], string> = {
  待分析: '待分析',
  需选目标: '需选目标',
  证据不足: '证据不足',
  待核对: '待核对',
};

const statusClass: Record<EventAssessment['status'], string> = {
  待分析: 'border-slate-300/30 bg-slate-300/10 text-foreground',
  需选目标: 'border-amber-300/30 bg-amber-300/10 text-amber-800',
  证据不足: 'border-rose-300/30 bg-rose-300/10 text-destructive',
  待核对: 'border-primary/20 bg-primary/10 text-primary',
};

function Stage({
  stage,
  onSeek,
}: {
  stage: EventAssessmentStage;
  onSeek?: (stage: EventAssessmentStage) => void;
}) {
  const Icon = stage.covered ? CheckCircle2 : AlertTriangle;
  return (
    <div className="grid gap-1 border-b border-border py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-sm font-medium">
          <Icon
            className={
              stage.covered ? 'size-4 text-primary' : 'size-4 text-amber-800'
            }
            aria-hidden="true"
          />
          {stage.label}
        </span>
        <span className="text-[13px] text-muted-foreground">
          {stage.observationCount} 个目标观测
        </span>
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground">
        {stage.reason}
      </p>
      {stage.frame && onSeek ? (
        <Button
          variant="ghost"
          type="button"
          className="justify-self-start text-[13px] text-primary underline underline-offset-4"
          onClick={() => onSeek(stage)}
        >
          定位自动候选 · {stage.frame.offsetSeconds.toFixed(2)} 秒
        </Button>
      ) : null}
      {stage.currentFrame && !stage.frame ? (
        <span className="text-[13px] text-amber-800">
          {stage.currentFrameIsManual ? '已保留人工图' : '已保留当前图'} ·{' '}
          {stage.currentFrame.offsetSeconds.toFixed(2)} 秒
        </span>
      ) : null}
    </div>
  );
}

export function EventAssessmentCard({
  assessment,
  onSeek,
  onFocus,
}: {
  assessment: EventAssessment;
  onSeek?: (stage: EventAssessmentStage) => void;
  onFocus?: (issueCode: string) => void;
}) {
  const targetText = assessment.target.value || '尚未选择';
  return (
    <section className="text-foreground" aria-label="事件研判">
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Target className="size-4 text-primary" aria-hidden="true" />
            <h3 className="font-medium">事件研判</h3>
            <Badge className={statusClass[assessment.status]} variant="outline">
              {statusLabel[assessment.status]}
            </Badge>
          </div>
        </div>

        <div className="grid gap-2 text-sm ">
          <div className="border-b border-border pb-3">
            <p className="text-[13px] text-muted-foreground">目标</p>
            <p className="mt-1 font-medium">{targetText}</p>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {assessment.target.reason}
            </p>
            {assessment.target.candidates.length > 1 ? (
              <p className="mt-1 text-[13px] text-amber-800">
                候选：{assessment.target.candidates.join('、')}
              </p>
            ) : null}
          </div>
          <div className="border-b border-border pb-3">
            <p className="flex items-center gap-1 text-[13px] text-muted-foreground">
              <MapPin className="size-3" aria-hidden="true" />
              位置
            </p>
            <p className="mt-1 font-medium">
              {assessment.location.road || '未取得道路'}
            </p>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {assessment.location.reason}
            </p>
          </div>
          <div className="border-b border-border pb-3">
            <p className="flex items-center gap-1 text-[13px] text-muted-foreground">
              <CircleHelp className="size-3" aria-hidden="true" />
              行为依据
            </p>
            <p className="mt-1 font-medium">
              {assessment.behavior.description || '待人工描述'}
            </p>
            <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
              {assessment.behavior.reason}
            </p>
          </div>
        </div>

        <div className="grid gap-2 " aria-label="目标三阶段覆盖">
          {assessment.evidence.stages.map((stage) => (
            <Stage key={stage.role} stage={stage} onSeek={onSeek} />
          ))}
        </div>

        {assessment.issues.length ? (
          <div className="grid gap-1">
            <p className="text-[13px] font-medium text-amber-800">优先处理</p>
            {assessment.issues.slice(0, 4).map((item) => (
              <Button
                variant="ghost"
                key={item.code}
                type="button"
                className="h-auto min-h-8 justify-start whitespace-normal text-left text-[13px] leading-5 text-amber-800 underline-offset-4 hover:underline"
                onClick={() => onFocus?.(item.code)}
              >
                {item.title}：{item.reason}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
