import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shouldPromptVideoClockCalibration } from '../lib/media/clock-calibration-prompt.ts';
import type { ClockVideo } from '../components/video-clock-editor.tsx';
import { resolvePostSubmitQueue } from '../lib/review/post-submit-queue.ts';

const root = join(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

void test('item 1: MyGo case table uses full desktop width, fixed sticky columns, and single-line overflow', () => {
  const library = read('components/case-library.tsx');
  const dashboard = read('components/dashboard.tsx');
  const css = read('app/mygo.css');
  assert.match(library, /<div\s+className="mygo-case-list min-h-0 flex-1 !shrink"/u);
  assert.match(library, /<table className="mygo-case-table">/u);
  assert.match(library, /className="mygo-case-name"[\s\S]*?title=\{plateLabel\}/u);
  assert.match(library, /<span title=\{statusText\}>\{statusText\}<\/span>/u);
  assert.match(library, /<div className="mygo-case-location" title=\{loc\.full\}>/u);
  assert.doesNotMatch(css, /\.mygo-library[^}]*max-width:\s*1060px/u);
  assert.doesNotMatch(dashboard, /max-w-\[1060px\]/u);
  assert.match(css, /\.mygo-library > \.mygo-case-list\s*\{[^}]*flex:\s*1 1 0%;[^}]*min-height:\s*0;/u);
  assert.match(css, /\.mygo-case-table\s*\{[^}]*width:\s*100%;[^}]*table-layout:\s*fixed;/u);
  assert.match(css, /\.mygo-case-table thead th\s*\{[^}]*position:\s*sticky;/u);
  assert.match(css, /\.mygo-case-name\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/u);
  assert.match(css, /\.mygo-case-cell-primary\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/u);
});

void test('item 2: video clock calibration only prompts in list when start time is missing or photos are unmatched', () => {
  const sampleVideo = (startTime: string | null): ClockVideo => ({
    id: 'v1',
    name: '20261211_120000.mp4',
    sourceFingerprint: 'fp-1',
    clockRevision: '1',
    streamUrl: '/api/local/media/v1',
    startTime,
    timestampSource: startTime ? 'filename' : 'unknown',
  });
  assert.equal(shouldPromptVideoClockCalibration([sampleVideo('2026-12-11T04:00:00.000Z')], 0), false);
  assert.equal(shouldPromptVideoClockCalibration([sampleVideo(null)], 0), true);
  assert.equal(shouldPromptVideoClockCalibration([sampleVideo('2026-12-11T04:00:00.000Z')], 2), true);
  assert.equal(shouldPromptVideoClockCalibration([], 2), false);

  const clockEditor = read('components/video-clock-editor.tsx');
  const dashboard = read('components/dashboard.tsx');
  assert.match(clockEditor, /何时使用：/u);
  assert.match(clockEditor, /改变什么：/u);
  assert.match(clockEditor, /mb-3 shrink-0/u);
  assert.match(dashboard, /shouldPromptVideoClockCalibration\(result\?\.clockVideos,\s*result\?\.stats\.unmatched\)/u);
});

void test('item 3: evidence cards expose compact Camera icon button with 用当前帧替换 tooltip and popover avoids overflow clipping', () => {
  const editor = read('components/evidence-editor.tsx');
  const css = read('app/mygo.css');
  assert.match(editor, /size="icon-xs"[\s\S]*?<Camera[\s\S]*?<TooltipContent[^>]*>用当前帧替换<\/TooltipContent>/u);
  assert.match(editor, /\{wideRail \? replaceAction : null\}/u);
  assert.match(editor, /const current = await capture\(\);\s*if \(current\) set\(current\.videoId, current\.offset\);/u);
  assert.match(editor, /<PopoverContent side=\{wideRail \? 'left' : 'bottom'\}[^>]*border border-border bg-card/u);
  const cardRule = /\.mygo-workspace \.review-evidence-layout \.review-evidence-card\s*\{([^}]*)\}/u.exec(css);
  assert.ok(cardRule, 'expected review-evidence-card rule in mygo.css');
  assert.equal(/overflow\s*:\s*hidden/u.test(cardRule[1]), false, 'card container must not clip popover');
});

void test('item 4: EvidenceHelpTip uses native Tooltip without focus-stealing Popover oscillation', () => {
  const tip = read('components/evidence-help-tip.tsx');
  assert.match(tip, /TooltipProvider/u);
  assert.match(tip, /TooltipContent/u);
  assert.doesNotMatch(tip, /useState\(/u);
  assert.doesNotMatch(tip, /Popover/u);
});

void test('items 5 & 6: MyGo enables 3-step ReviewGroupNavigation, removes 成品复核 gate, and stretches export preview', () => {
  const dashboard = read('components/dashboard.tsx');
  const css = read('app/mygo.css');
  assert.match(dashboard, /\{workspaceTab === 'review' \? \(\s*<ReviewGroupNavigation/u);
  assert.doesNotMatch(dashboard, /confirmedExportId|playableExportId|exportNeedsReview|UploadReview/u);
  assert.doesNotMatch(dashboard, /成品复核/u);
  assert.match(css, /\.mygo-workspace \.review-export-evidence-layout\s*\{[^}]*flex:\s*1;\s*min-height:\s*0;/u);
  assert.match(css, /\.mygo-workspace \.mygo-export-stage\s*\{[^}]*flex:\s*1;\s*min-height:\s*0;/u);
  assert.match(css, /\.mygo-workspace \.review-export-frame \.review-export-frame-image\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9;/u);
  const exportedVideo = read('components/exported-video.tsx');
  assert.match(exportedVideo, /autoPlay\s*=\s*true/u);
  assert.match(exportedVideo, /onCanPlay=\{event => attemptAutoPlay\(event\.currentTarget\)\}/u);
});

void test('item 7: in-progress submission keeps single 下一个待研判 enabled and notifies original case results', () => {
  const dashboard = read('components/dashboard.tsx');
  const queueDecision = resolvePostSubmitQueue({
    caseId: 'c1',
    exportId: 'e1',
    caseState: 'awaiting_submission',
    latestSubmitJob: { caseId: 'c1', exportId: 'e1', action: 'submit', state: 'uploading' },
    neighborState: 'ready',
    switching: false,
    navigationReady: true,
    isExporting: false,
    detachedAllowed: false,
    queueMode: 'review',
  });
  assert.equal(queueDecision.phase, 'in_progress');
  assert.equal(queueDecision.nextButtonDisabled, false);
  assert.equal(queueDecision.nextButtonLabel, '下一个待研判');

  assert.doesNotMatch(dashboard, /postSubmitBlockRef/u);
  const nextButtons = dashboard.match(/postSubmit\.nextButtonLabel/gu) ?? [];
  assert.equal(nextButtons.length, 1, 'bottom action bar must render only a single next-review button');
  assert.match(dashboard, /上一案后台提交中/u);
  assert.match(dashboard, /已完成后台提交/u);
  assert.match(dashboard, /后台提交需处理/u);
});

void test('item 8: playback controls have padding/border and review player compresses flexibly', () => {
  const css = read('app/mygo.css');
  assert.match(css, /\.mygo-workspace \.review-playback\s*\{[^}]*padding:\s*10px 12px;[^}]*border:\s*1px solid/u);
  assert.match(css, /\.mygo-workspace \.review-video-viewport\[data-compact='true'\]:not\(\[data-fullscreen='true'\]\)\s*\{[^}]*flex:\s*1 1 0;[^}]*contain:\s*size;/u);
  assert.doesNotMatch(css, /scrollbar-gutter:\s*stable/u);
});
