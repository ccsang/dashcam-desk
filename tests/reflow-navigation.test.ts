import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

void test('shared top-level navigation config drives both desktop sidebar and narrow semantic nav', () => {
  const dashboard = read('components/dashboard.tsx');
  assert.match(dashboard, /const TOP_LEVEL_NAV_ITEMS:\s*readonly TopLevelNavItem\[\]\s*=\s*\[/u);
  for (const id of ['exports', 'submissions', 'chain', 'statistics', 'settings']) {
    assert.match(dashboard, new RegExp(`id:\\s*'${id}'`, 'u'));
  }
  assert.match(dashboard, /label:\s*'插件链路'/u);
  assert.match(dashboard, /view === 'chain' \|\| view === 'plugins'/u);

  const usages = dashboard.match(/TOP_LEVEL_NAV_ITEMS\.map\(/gu) ?? [];
  assert.equal(usages.length, 2, 'both desktop sidebar and narrow fallback bar should render from TOP_LEVEL_NAV_ITEMS');

  assert.match(
    dashboard,
    /<nav aria-label="主导航" className="mb-4 flex shrink-0 flex-wrap gap-2 lg:hidden">[\s\S]*?aria-current=\{active \? 'page' : undefined\}/u,
  );
});

void test('MyGo workspace shell and titlebar use flex-column layout and wrap below 1024px', () => {
  const css = read('app/mygo.css');
  assert.match(css, /\.mygo-workspace\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/u);
  assert.match(css, /\.mygo-titlebar\s*\{[^}]*min-height:\s*var\(--mygo-nav-height\);[^}]*height:\s*auto;/u);
  assert.match(
    css,
    /\.mygo-desktop-body,\s*\.mygo-workspace \.review-workspace\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*0;[^}]*height:\s*auto;/u,
  );
  assert.match(css, /\.mygo-brand\s*\{[^}]*padding-left:\s*var\(--mygo-titlebar-inset-left,\s*72px\);/u);
  assert.match(
    css,
    /@media \(max-width:\s*1023px\)\s*\{[\s\S]*?\.mygo-titlebar\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto;[\s\S]*?\.mygo-primary-nav\s*\{[\s\S]*?flex-wrap:\s*wrap;/u,
  );
  const narrowMediaMatch = css.match(/@media \(max-width:\s*1023px\)\s*\{([\s\S]*?)\n\}/u);
  assert.ok(narrowMediaMatch, 'expected @media (max-width: 1023px) block in app/mygo.css');
  assert.doesNotMatch(
    narrowMediaMatch[1],
    /\.mygo-brand\s*\{[^}]*padding-left:\s*0\b/u,
    '.mygo-brand must keep --mygo-titlebar-inset-left inside @media (max-width: 1023px) to avoid macOS traffic-light overlap',
  );
});

void test('review-actionbar wraps cleanly without fixed height or horizontal scroll', () => {
  const dashboard = read('components/dashboard.tsx');
  const globalsCss = read('app/globals.css');
  const mygoCss = read('app/mygo.css');

  assert.match(
    dashboard,
    /<footer aria-label="研判操作" className="review-actionbar flex min-h-14 h-auto shrink-0 flex-wrap/u,
  );
  assert.doesNotMatch(dashboard, /review-actionbar[^"]*flex-nowrap/u);
  assert.doesNotMatch(dashboard, /review-actionbar[^"]*overflow-x-auto/u);

  assert.match(
    globalsCss,
    /@media \(max-width:\s*767px\)\s*\{[\s\S]*?\.review-actionbar > div:last-child > \[data-slot='button'\]\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/u,
  );
  assert.match(
    mygoCss,
    /\.mygo-workspace \.review-actionbar\s*\{[^}]*min-height:\s*48px;[^}]*height:\s*auto;/u,
  );
});

void test('signal chain reflows into responsive CSS Grid and hides decorative cables below 900px', () => {
  const css = read('app/mygo.css');
  assert.match(
    css,
    /@media \(max-width:\s*899px\)\s*\{[\s\S]*?\.mygo-signal-rack\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?\.mygo-signal-nodes\s*\{[\s\S]*?grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*220px\),\s*1fr\)\);[\s\S]*?\.mygo-signal-cable\s*\{[^}]*display:\s*none;/u,
  );
});
