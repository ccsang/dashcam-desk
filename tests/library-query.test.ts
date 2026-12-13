import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLibraryQuery,
  libraryDateBounds,
  DEFAULT_LIBRARY_QUERY,
} from '../lib/ui/library-query.ts';
void test('restores query including page after remount', () => {
  const q = {
    search: '粤B',
    date: '2026-09-15',
    status: 'awaiting_export',
    submission: 'not_submitted',
    offset: 60,
  };
  assert.deepEqual(parseLibraryQuery(JSON.stringify(q)), q);
});
void test('invalid persisted state cannot break list requests', () => {
  for (const raw of ['null', '{broken', '[]'])
    assert.deepEqual(parseLibraryQuery(raw), DEFAULT_LIBRARY_QUERY);
  assert.deepEqual(
    parseLibraryQuery(
      JSON.stringify({ status: 'bad', offset: -30, search: 12, date: 'bad' }),
    ),
    DEFAULT_LIBRARY_QUERY,
  );
});

void test('Shanghai date range crosses month and year without including the next day',()=>{
  assert.deepEqual(libraryDateBounds('2026-12-31'),{from:'2026-12-31T00:00:00+08:00',before:'2026-12-31T16:00:00.000Z'});
  assert.deepEqual(libraryDateBounds('2026-09-30','2026-10-02'),{from:'2026-09-30T00:00:00+08:00',before:'2026-10-02T16:00:00.000Z'});
});

void test('library persists supported page sizes and ordering, rejects invalid values', () => {
  const saved=parseLibraryQuery(JSON.stringify({pageSize:50,sort:'plate',direction:'asc'}));
  assert.equal(saved.pageSize,50);
  assert.equal(saved.sort,'plate');
  assert.equal(saved.direction,'asc');
  const invalid=parseLibraryQuery(JSON.stringify({pageSize:999,sort:'DROP TABLE',direction:'down'}));
  assert.equal(invalid.pageSize,undefined);
  assert.equal(invalid.sort,undefined);
  assert.equal(invalid.direction,undefined);
});
