import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  injectReleaseNotes,
  sanitizeInAppReleaseNotes,
} from '../scripts/sign-mygo-update.mjs';

void test('sanitizeInAppReleaseNotes removes web download guides and checksum sections', () => {
  const raw = [
    '## 更新亮点',
    '- 修复自动更新下载完成后无法切换至重启安装的问题。',
    '',
    '### 安装包选择说明',
    '- macOS (Apple Silicon): 下载 *-macOS-Apple-Silicon.dmg',
    '',
    '### 质量保障',
    '- 新增更新器状态机单元测试。',
    '',
    '---',
    '',
    '### 下载指引 / Downloads',
    '| 平台 | 文件 |',
    '| --- | --- |',
    '| macOS | dashcam-desk-v0.2.13-macOS-Apple-Silicon.dmg |',
  ].join('\n');

  const cleaned = sanitizeInAppReleaseNotes(raw);
  assert.match(cleaned, /修复自动更新下载完成后无法切换至重启安装的问题/);
  assert.match(cleaned, /新增更新器状态机单元测试/);
  assert.doesNotMatch(cleaned, /下载指引/);
  assert.doesNotMatch(cleaned, /安装包选择说明/);
  assert.doesNotMatch(cleaned, /macOS-Apple-Silicon\.dmg/);
});

void test('injectReleaseNotes writes sanitized notes to update manifests only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dashcam-updater-notes-'));
  try {
    const manifestPath = join(dir, 'update-darwin-arm64.json');
    await writeFile(
      manifestPath,
      JSON.stringify({ version: '0.2.13', notes: '', url: 'https://example.com/a.tar.gz', size: 1, signature: 'sig' }),
      'utf8',
    );
    await injectReleaseNotes({
      dir,
      notes: '## 改动\n- 自动更新修复\n\n---\n\n### 下载指引 / Downloads\n请下载 dmg',
    });
    const updated = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(updated.notes, '## 改动\n- 自动更新修复');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
