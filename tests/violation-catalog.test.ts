import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { MediaIndex } from '../lib/storage/media-index.ts';
import {
  configuredViolationType,
  defaultViolationCatalog,
  parseViolationCatalog,
  rankViolationEntries,
  readViolationCatalog,
  violationCatalogKey,
  serializeViolationCatalog,
} from '../lib/review/violation-catalog.ts';

void test('order behavior choices by recently submitted cases and the behavior of the submitted version', () => {
  const folder = mkdtempSync(join(tmpdir(), 'submitted-behavior-order-'));
  const file = join(folder, 'cases.sqlite');
  const index = new MediaIndex(file);
  const database = new DatabaseSync(file);
  const now = new Date('2026-12-01T02:00:00.000Z');
  const recent = '2026-11-24T02:00:00.000Z';
  const old = '2026-10-31T00:00:00.000Z';
  const solid = {violationType:'压实线（历史简称）', violationCode:'1117'};
  const turn = {violationType:'变更车道不按规定使用转向灯', violationCode:'81001'};
  try {
    const insertCase = database.prepare(`
      INSERT INTO case_history(case_id,event_id,first_seen_at_ms,last_seen_at_ms,updated_at_ms) VALUES(?,?,0,0,0)
    `);
    const insertReview = database.prepare(`
      INSERT INTO event_reviews(event_id,revision,updated_at,draft_json,status,exports_json) VALUES(?,?,?,?,'confirmed',?)
    `);
    const addCase = (
      id: string,
      fields = solid,
      exportFields: typeof fields | null = fields,
      revision = 1,
    ) => {
      insertCase.run(id, id);
      const output = {caseId:'material-1', revision:1, ...(exportFields ? {summary:exportFields} : {})};
      insertReview.run(id, revision, recent, JSON.stringify({fields}), JSON.stringify([output]));
    };
    const record = (id: string, caseId: string, date: string | null) => {
      database.prepare('INSERT INTO submission_records VALUES(?,?,?,?,?,?,NULL)')
        .run(id, caseId, 'material-1', '在线平台', date, recent);
    };

    addCase('submitted-before-edit', turn, solid, 2);
    record('first-success', 'submitted-before-edit', recent);
    record('same-case-second-success', 'submitted-before-edit', '2026-11-25T02:00:00.000Z');
    addCase('older-version-with-measurement', turn, null, 2);
    database.prepare('INSERT INTO review_measurements VALUES(?,?,?,?,?,?)')
      .run('saved-100', 'older-version-with-measurement', 'confirmed', recent, 1, JSON.stringify({fields:solid}));
    record('version-bound-success', 'older-version-with-measurement', recent);

    addCase('manual-submit', turn, null);
    database.prepare("INSERT INTO case_platform VALUES(?,?,NULL,NULL,?)")
      .run('manual-submit', 'material-1', recent);
    database.prepare("INSERT INTO case_submissions VALUES(?,'submitted',?,NULL,NULL,?)")
      .run('manual-submit', recent, recent);

    addCase('older-success');
    record('outside-window', 'older-success', old);
    addCase('attachment-only');
    record('attachment-without-submit-time', 'attachment-only', null);
    addCase('only-confirmed-draft');

    const counts = index.recentSubmittedBehaviors(now);
    assert.deepEqual(counts.toSorted((a, b) => b.count - a.count), [
      {name:solid.violationType, code:'1117', count:2},
      {name:turn.violationType, code:'81001', count:1},
    ]);
    const catalog = defaultViolationCatalog();
    const ranked = rankViolationEntries(catalog, counts);
    assert.deepEqual(ranked.slice(0,2).map(({entry,count}) => [entry.code,count]), [['1117',2],['81001',1]]);
    assert.deepEqual(ranked.slice(2).map(({entry}) => entry), catalog.filter(entry => !['1117','81001'].includes(entry.code)));
  } finally {
    database.close();
    index.close();
    rmSync(folder, {recursive:true,force:true});
  }
});

void test('new builtins merge into older saved catalogs without restoring removed entries or replacing custom mappings', () => {
  const defaults = defaultViolationCatalog();
  const old = defaults.filter(
    (entry) =>
      entry.id !== 'builtin-23' &&
      entry.code !== '49020' &&
      entry.code !== '1117',
  );
  old[0] = { ...old[0], name: '人工修订名称', reportType: 99 };
  let saved = JSON.stringify(old);
  const store = {
    getPreference: () => saved,
    setPreference: (_key: string, value: string) => {
      saved = value;
    },
  };
  const updated = readViolationCatalog(store);
  assert.equal(updated.filter((entry) => entry.code === '89370').length, 1);
  assert.equal(
    updated.some((entry) => entry.code === '49020'),
    false,
  );
  assert.equal(
    updated.some((entry) => entry.code === '1117'),
    false,
  );
  assert.deepEqual(updated[0], old[0]);
  assert.equal(JSON.parse(saved).schemaVersion, 1);
  const removed = updated.filter((entry) => entry.code !== '89370');
  saved = serializeViolationCatalog(removed);
  assert.equal(
    readViolationCatalog(store).some((entry) => entry.code === '89370'),
    false,
  );
  // A user may already have added the code with their own label and category.
  saved = JSON.stringify([
    ...old,
    { id: 'manual-parking', code: '89370', name: '自定义停车', reportType: 99 },
  ]);
  const existing = readViolationCatalog(store);
  assert.deepEqual(
    existing.filter((entry) => entry.code === '89370'),
    [
      {
        id: 'manual-parking',
        code: '89370',
        name: '自定义停车',
        reportType: 99,
      },
    ],
  );
});

void test('custom violation mappings survive restart, are exact and never guess other', () => {
  const folder = mkdtempSync(join(tmpdir(), 'violation-catalog-'));
  let index: MediaIndex | undefined;
  try {
    const file = join(folder, 'cases.sqlite');
    index = new MediaIndex(file);
    const entries = parseViolationCatalog([
      ...defaultViolationCatalog(),
      {
        id: 'custom-example',
        code: ' TEST1 ',
        name: ' 自定义行为 ',
        reportType: 99,
      },
    ]);
    index.setPreference(violationCatalogKey, JSON.stringify(entries));
    index.close();
    index = new MediaIndex(file);
    const saved = readViolationCatalog(index);
    assert.deepEqual(configuredViolationType('test1', '另一个名称', saved), {
      type: 99,
      source: 'manual',
    });
    assert.deepEqual(configuredViolationType('UNKNOWN', '自定义行为', saved), {
      type: undefined,
      source: 'verified',
    });
    assert.equal(
      configuredViolationType('49010', '高速停车', saved).type,
      undefined,
    );
    assert.equal(configuredViolationType('1117', '压实线', saved).type, 4);
    // Explicitly clearing a known mapping must not re-enable the built-in guess.
    const cleared = saved.map((entry) =>
      entry.code === '1117' ? { ...entry, reportType: null } : entry,
    );
    assert.equal(
      configuredViolationType('1117', '压实线', cleared).type,
      undefined,
    );
    assert.throws(
      () =>
        parseViolationCatalog([
          ...saved,
          { id: 'duplicate', code: 'test1', name: '重复代码', reportType: 99 },
        ]),
      /已经存在/,
    );
    assert.throws(
      () =>
        parseViolationCatalog([
          { id: 'bad', code: '', name: '行为', reportType: 123 },
        ]),
      /有效的举报类别/,
    );
    assert.throws(
      () =>
        parseViolationCatalog([
          { id: 'empty', code: '', name: ' ', reportType: null },
        ]),
      /违章名称/,
    );
  } finally {
    index?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
