import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatCaseLocationLines,
  formatCaseTimeParts,
} from '../lib/ui/case-location-display.ts';

void test('formatCaseLocationLines separates road and nearby intersection', () => {
  assert.deepEqual(
    formatCaseLocationLines('沙河西路', '地标：松坪村2期（约118米，方位：西）；路口：朗山路与沙河西路'),
    {
      primary: '沙河西路',
      secondary: '地标：松坪村2期（约118米，方位：西）；路口：朗山路与沙河西路',
      full: '沙河西路 地标：松坪村2期（约118米，方位：西）；路口：朗山路与沙河西路',
    },
  );
});

void test('formatCaseLocationLines splits semicolon-separated nearbyIntersection when road is empty', () => {
  assert.deepEqual(
    formatCaseLocationLines('', '地标：金地峰境瑞府（约21米，方位：南）；路口：华夏路与东明大道（约231米，方位：北）'),
    {
      primary: '地标：金地峰境瑞府（约21米，方位：南）',
      secondary: '路口：华夏路与东明大道（约231米，方位：北）',
      full: '地标：金地峰境瑞府（约21米，方位：南）；路口：华夏路与东明大道（约231米，方位：北）',
    },
  );
  assert.deepEqual(
    formatCaseLocationLines(null, 'S33南光高速 距麻布村第二工业区(东门)约77米'),
    {
      primary: 'S33南光高速 距麻布村第二工业区(东门)约77米',
      secondary: '',
      full: 'S33南光高速 距麻布村第二工业区(东门)约77米',
    },
  );
});

void test('formatCaseLocationLines handles road only and empty inputs cleanly', () => {
  assert.deepEqual(formatCaseLocationLines(' 深南大道 ', ''), {
    primary: '深南大道',
    secondary: '',
    full: '深南大道',
  });
  assert.deepEqual(formatCaseLocationLines(null, undefined), {
    primary: '',
    secondary: '',
    full: '',
  });
});

void test('formatCaseTimeParts splits formatted date and clock time', () => {
  assert.deepEqual(formatCaseTimeParts('2026/12/11 20:41:17'), {
    clock: '20:41:17',
    date: '2026/12/11',
    full: '2026/12/11 20:41:17',
  });
  assert.deepEqual(formatCaseTimeParts('时间未知'), {
    clock: '时间未知',
    date: '',
    full: '时间未知',
  });
});
