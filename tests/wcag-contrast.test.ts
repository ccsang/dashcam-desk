import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

function relativeLuminance(hex: string): number {
  const clean = hex.replace(/^#/u, '');
  const expanded =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = parseInt(expanded.slice(0, 2), 16) / 255;
  const g = parseInt(expanded.slice(2, 4), 16) / 255;
  const b = parseInt(expanded.slice(4, 6), 16) / 255;
  const linear = [r, g, b].map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVar(css: string, name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,6})\\s*;`, 'u').exec(
    css,
  );
  assert.ok(match, `expected CSS variable ${name}`);
  return match[1];
}

void test('shared CSS semantic color tokens meet WCAG 2.2 AA contrast thresholds', () => {
  const globals = read('app/globals.css');
  const mygo = read('app/mygo.css');
  const stats = read('components/statistics.css');

  const card = extractCssVar(globals, '--card');
  const background = extractCssVar(globals, '--background');
  const sidebarAccent = extractCssVar(globals, '--sidebar-accent');
  const sidebarAccentFg = extractCssVar(globals, '--sidebar-accent-foreground');
  const border = extractCssVar(globals, '--border');
  const input = extractCssVar(globals, '--input');

  // Interactive UI control boundaries >= 3.0:1 (WCAG 2.2 SC 1.4.11)
  assert.ok(contrastRatio(input, card) >= 3.0, 'input on card >= 3:1');
  assert.ok(contrastRatio(input, '#f7f7f9') >= 3.0, 'input on desk-content >= 3:1');
  assert.ok(contrastRatio(input, background) >= 3.0, 'input on background >= 3:1');

  // Decorative static hairlines remain light in default mode
  assert.equal(border.toLowerCase(), '#dfe2e7', '--border preserves subtle decorative hairline');

  // Active navigation text >= 4.5:1 (WCAG 2.2 SC 1.4.3)
  assert.ok(
    contrastRatio(sidebarAccentFg, sidebarAccent) >= 4.5,
    '.nav-item-active >= 4.5:1',
  );
  const statsNavMatch =
    /\.statistics-nav-active,\s*\.statistics-nav-active:hover\s*\{[^}]*background:\s*(#[0-9a-fA-F]{6})\s*!important;[^}]*color:\s*(#[0-9a-fA-F]{6})\s*!important;/u.exec(
      stats,
    );
  assert.ok(statsNavMatch, 'expected .statistics-nav-active rule');
  assert.ok(
    contrastRatio(statsNavMatch[2], statsNavMatch[1]) >= 4.5,
    '.statistics-nav-active >= 4.5:1',
  );

  // MyGo decorative hairline and bypassed plugin readout
  const mygoHairline = extractCssVar(mygo, '--mygo-hairline');
  assert.equal(
    mygoHairline.toLowerCase(),
    '#e1e3e9',
    '--mygo-hairline preserves subtle decorative hairline',
  );
  const bypassMatch =
    /\.chain-module\[data-led="bypass"\]\s+\.chain-readout-name\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})\s*;/u.exec(
      mygo,
    );
  assert.ok(bypassMatch, 'expected bypassed .chain-readout-name rule');
  assert.ok(
    contrastRatio(bypassMatch[1], '#fafbfc') >= 4.5,
    'bypassed .chain-readout-name >= 4.5:1',
  );

  // Statistics atlas tokens: single --atlas-muted definition, AA text contrast, decorative hairline preserved
  const atlasPaper = extractCssVar(stats, '--atlas-paper');
  const atlasMutedMatches = stats.match(/--atlas-muted:\s*#[0-9a-fA-F]{3,6}\s*;/gu) ?? [];
  assert.equal(
    atlasMutedMatches.length,
    1,
    'statistics.css must define --atlas-muted once without conflicting overrides',
  );
  const atlasMuted = extractCssVar(stats, '--atlas-muted');
  const atlasLine = extractCssVar(stats, '--atlas-line');
  assert.ok(
    contrastRatio(atlasMuted, atlasPaper) >= 4.5,
    '--atlas-muted on --atlas-paper >= 4.5:1',
  );
  assert.equal(
    atlasLine.toLowerCase(),
    '#dce1db',
    '--atlas-line preserves subtle decorative hairline',
  );

  // prefers-contrast: more must meaningfully increase contrast above default
  const globalsHighContrast = /@media\s*\(prefers-contrast:\s*more\)\s*\{([\s\S]*?)\n\}/u.exec(
    globals,
  );
  assert.ok(globalsHighContrast, 'expected prefers-contrast: more in globals.css');
  const hcBorder = extractCssVar(globalsHighContrast[1], '--border');
  const hcInput = extractCssVar(globalsHighContrast[1], '--input');
  assert.ok(
    contrastRatio(hcBorder, card) >= 3.0 &&
      contrastRatio(hcBorder, card) > contrastRatio(border, card),
    'prefers-contrast: more --border must exceed default contrast and reach >= 3:1',
  );
  assert.ok(
    contrastRatio(hcInput, card) >= contrastRatio(input, card) + 2.0,
    'prefers-contrast: more --input must meaningfully exceed default --input contrast',
  );

  const mygoHighContrast = /@media\s*\(prefers-contrast:\s*more\)\s*\{([\s\S]*?)\n\}/u.exec(
    mygo,
  );
  assert.ok(mygoHighContrast, 'expected prefers-contrast: more in mygo.css');
  const hcHairline = extractCssVar(mygoHighContrast[1], '--mygo-hairline');
  assert.ok(
    contrastRatio(hcHairline, '#ffffff') >= 3.0 &&
      contrastRatio(hcHairline, '#ffffff') > contrastRatio(mygoHairline, '#ffffff'),
    'prefers-contrast: more --mygo-hairline must exceed default contrast and reach >= 3:1',
  );
});

void test('statistics treemap inkPalette and tile styles preserve WCAG 2.2 AA contrast', () => {
  const charts = read('components/statistics-charts.tsx');
  const stats = read('components/statistics.css');

  const paletteMatch = /export const inkPalette\s*=\s*\[([\s\S]*?)\];/u.exec(
    charts,
  );
  assert.ok(paletteMatch, 'expected inkPalette array in statistics-charts.tsx');
  const colors = [...paletteMatch[1].matchAll(/#[0-9a-fA-F]{6}/gu)].map(
    (m) => m[0],
  );
  assert.equal(colors.length, 8, 'expected 8 colors in inkPalette');
  for (const fill of colors) {
    const ratio = contrastRatio('#fffaf0', fill);
    assert.ok(
      ratio >= 4.5,
      `inkPalette fill ${fill} against #fffaf0 must be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`,
    );
  }

  // No opacity reductions on treemap tile text/icons, and hover darkens instead of lightening
  const tileHover = /\.atlas-tile:hover\s*\{([^}]*)\}/u.exec(stats);
  assert.ok(tileHover, 'expected .atlas-tile:hover rule');
  assert.match(tileHover[1], /filter:\s*brightness\(0\.92\)/u);

  const tileCode = /\.atlas-tile-code\s*\{([^}]*)\}/u.exec(stats);
  assert.ok(tileCode, 'expected .atlas-tile-code rule');
  assert.doesNotMatch(tileCode[1], /opacity\s*:/u);

  const tileStrongSmall = /\.atlas-tile\s*>\s*strong small\s*\{([^}]*)\}/u.exec(
    stats,
  );
  assert.ok(tileStrongSmall, 'expected .atlas-tile > strong small rule');
  assert.doesNotMatch(tileStrongSmall[1], /opacity\s*:/u);

  const tileArrow = /\.atlas-tile-arrow\s*\{([^}]*)\}/u.exec(stats);
  assert.ok(tileArrow, 'expected .atlas-tile-arrow rule');
  assert.doesNotMatch(tileArrow[1], /opacity\s*:/u);
});
