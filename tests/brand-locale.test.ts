import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { appBrandName, resolveAppLocale } from '../lib/ui/brand.ts';

void test('app brand name switches with locale and channel without exposing MyGo branding', () => {
  assert.equal(resolveAppLocale('system', 'zh-CN'), 'zh-CN');
  assert.equal(resolveAppLocale('system', 'en-US'), 'en');
  assert.equal(resolveAppLocale('zh-CN', 'en-US'), 'zh-CN');
  assert.equal(resolveAppLocale('en', 'zh-CN'), 'en');

  assert.equal(appBrandName('zh-CN', 'production'), '证据台');
  assert.equal(appBrandName('zh-CN', 'test'), '证据台测试版');
  assert.equal(appBrandName('en', 'production'), 'Dashcam Desk');
  assert.equal(appBrandName('en', 'test'), 'Dashcam Desk Preview');

  const dashboard = readFileSync(
    join(import.meta.dirname, '..', 'components/dashboard.tsx'),
    'utf8',
  );
  assert.doesNotMatch(dashboard, /研判试用功能/u);
  assert.doesNotMatch(dashboard, /onClick=\{\(\) => void resumeMyGoReview\(\)\}/u);
  assert.doesNotMatch(dashboard, /<SubmissionEvidence\s+offlineFeedback/u);
});
