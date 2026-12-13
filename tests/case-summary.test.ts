import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  caseSummaryFromMetadata,
  caseSummaryRows,
  renderCaseSummary,
  renderCaseSummaryFromMetadata,
  type CaseSummarySnapshot,
} from '../lib/export/case-summary.ts';

const snapshot: CaseSummarySnapshot = {
  eventTime: '2026-09-07T01:22:57.000Z',
  timeZone: 'Asia/Shanghai',
  province: '广东省',
  city: '深圳市',
  district: '南山区',
  road: '南海大道',
  direction: '向南',
  nearbyIntersection: '高新北二道与南海大道辅路',
  plate: '京ADEMO10',
  violation: '压实线变道',
  violationCode: '未确认',
  description: '目标车辆从左侧车道驶入右侧车道，关键画面可见分道线。',
  upload: {
    file: 'upload.mp4',
    actualSizeBytes: 81_293_552,
    durationSeconds: 3.067,
    muteAudio: true,
    hasAudio: false,
  },
};

void test('renders a concise copy-ready summary from one measured snapshot', () => {
  assert.equal(
    renderCaseSummary(snapshot),
    [
      '举报信息',
      '事发时间：2026-09-07 09:22:57',
      '事发地点：深圳市南山区南海大道南行近高新北二道与南海大道辅路路口处',
      '车牌号码：京ADEMO10',
      '违法行为：压实线变道（代码：未确认）',
      '情况描述：目标车辆从左侧车道驶入右侧车道，关键画面可见分道线。',
      '附件：',
      '文件：upload.mp4',
      '大小：81.3 MB（81293552 字节）',
      '时长：3.07 秒',
      '声音：静音',
      '',
    ].join('\n'),
  );
  const rows = caseSummaryRows(snapshot);
  assert.equal(
    rows.find((row) => row.key === 'location')?.copyText,
    '事发地点：深圳市南山区南海大道南行近高新北二道与南海大道辅路路口处',
  );
  assert.equal(
    rows.find((row) => row.key === 'attachment')?.copyText,
    [
      '附件：',
      '文件：upload.mp4',
      '大小：81.3 MB（81293552 字节）',
      '时长：3.07 秒',
      '声音：静音',
    ].join('\n'),
  );
});

void test('legacy metadata renders through the same pure path without recognition claims', () => {
  const metadata = {
    event: {
      time: snapshot.eventTime,
      province: snapshot.province,
      city: snapshot.city,
      district: snapshot.district,
      road: snapshot.road,
      direction: snapshot.direction,
      nearbyIntersection: snapshot.nearbyIntersection,
      plate: snapshot.plate,
      violationType: snapshot.violation,
      violationCode: snapshot.violationCode,
      // A model result is deliberately present but is not a confirmed field.
      description: undefined,
    },
    recognition: {
      violation: { displayName: '模型猜测的另一种行为' },
    },
    upload: {
      file: snapshot.upload.file,
      actualSizeBytes: snapshot.upload.actualSizeBytes,
      durationSeconds: snapshot.upload.durationSeconds,
      hasAudio: false,
    },
  };
  const parsed = caseSummaryFromMetadata(metadata, {
    timeZone: snapshot.timeZone,
  });
  assert.ok(parsed);
  assert.equal(parsed.description, undefined);
  assert.equal(parsed.upload.muteAudio, undefined);
  assert.equal(
    renderCaseSummaryFromMetadata(metadata, { timeZone: snapshot.timeZone }),
    [
      '举报信息',
      '事发时间：2026-09-07 09:22:57',
      '事发地点：深圳市南山区南海大道南行近高新北二道与南海大道辅路路口处',
      '车牌号码：京ADEMO10',
      '违法行为：压实线变道（代码：未确认）',
      '附件：',
      '文件：upload.mp4',
      '大小：81.3 MB（81293552 字节）',
      '时长：3.07 秒',
      '声音：静音',
      '',
    ].join('\n'),
  );
});

void test('field text cannot inject extra report lines', () => {
  const output = renderCaseSummary({
    ...snapshot,
    description: '第一行\n第二行\r\n第三行',
  });
  assert.match(output, /情况描述：第一行 第二行 第三行/);
  assert.equal(output.includes('第一行\n第二行'), false);
});
