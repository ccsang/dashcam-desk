'use client';

import { CircleHelp } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';

/** Accessible help trigger using Base UI Tooltip to avoid focus-manager ping-pong flicker. */
export function EvidenceHelpTip() {
  return (
    <TooltipProvider delay={150} closeDelay={80}>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label="证据截图说明"
              className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <CircleHelp className="size-4" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent
          align="end"
          side="top"
          sideOffset={8}
          className="w-64 flex-col items-start gap-1.5 rounded-lg border border-border bg-card p-3 text-xs leading-5 text-foreground shadow-lg"
        >
          <p className="font-medium text-foreground">证据截图与清晰帧选择</p>
          <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
            <li>按时间顺序截取「事发前」「关键画面」「事发后」共 3 张原帧。</li>
            <li>勾选车牌最清楚的一张作为「已选清晰帧」。</li>
            <li>点击图片可定位原片，滚轮可放大细节，按 S 可快速替换当前帧。</li>
          </ul>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
