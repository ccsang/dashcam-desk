import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_MEDIA_TIME_ZONE,
  parseExifDateTime,
  parseFilenameTimestamp,
} from '../lib/media/date.ts';

void test('filename timestamps default to Asia/Shanghai', () => {
  assert.equal(DEFAULT_MEDIA_TIME_ZONE, 'Asia/Shanghai');
  assert.equal(
    parseFilenameTimestamp(
      '/camera/DCIM/VID_20260904_123456_F.MP4',
    )?.toISOString(),
    '2026-09-04T04:34:56.000Z',
  );
  assert.equal(
    parseFilenameTimestamp('2026-09-04_12-34-56-front.mp4')?.toISOString(),
    '2026-09-04T04:34:56.000Z',
  );
  assert.equal(
    parseFilenameTimestamp('FILE_2026_0904_123456_125.jpg')?.toISOString(),
    '2026-09-04T04:34:56.125Z',
  );
});

void test('filename parser honors explicit offsets and time-zone overrides', () => {
  assert.equal(
    parseFilenameTimestamp('20260904T123456Z.mp4')?.toISOString(),
    '2026-09-04T12:34:56.000Z',
  );
  assert.equal(
    parseFilenameTimestamp('20260904_123456.mp4', {
      timeZone: 'America/Los_Angeles',
    })?.toISOString(),
    '2026-09-04T19:34:56.000Z',
  );
});

void test('date helpers reject normalized and malformed calendar dates', () => {
  assert.equal(parseFilenameTimestamp('VID_20260230_120000.mp4'), null);
  assert.equal(parseFilenameTimestamp('VID_20260904_246000.mp4'), null);
  assert.equal(parseFilenameTimestamp('VID_123456.mp4'), null);
  assert.equal(parseExifDateTime('2026:02:30 12:00:00'), null);
  assert.equal(parseExifDateTime('not-a-date'), null);
});

void test('EXIF date helper uses OffsetTimeOriginal when supplied', () => {
  assert.equal(
    parseExifDateTime('2026:09:04 12:34:56.125', {
      offset: '+08:00',
    })?.toISOString(),
    '2026-09-04T04:34:56.125Z',
  );
  assert.equal(
    parseExifDateTime('2026:09:04 12:34:56-0530')?.toISOString(),
    '2026-09-04T18:04:56.000Z',
  );
});
