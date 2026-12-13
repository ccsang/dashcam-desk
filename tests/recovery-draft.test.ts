import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import {
  listRecoveryDrafts,
  MAX_RECOVERY_DRAFT_BYTES,
  persistRecoveryDraft,
  readRecoveryDraft,
  removeRecoveryDraft,
} from '../desktop/shared/recovery-draft.mjs';

function temporaryUserData() {
  return mkdtempSync(join(tmpdir(), 'evidence-desk-recovery-'));
}

void test('recovery drafts are private, atomic JSON snapshots and can be listed/read/removed', async () => {
  const userDataPath = temporaryUserData();
  const draft = {
    sourceKey: 'source-key',
    fields: { plate: '粤B·12345', road: '测试道路' },
    evidence: [{ role: 'during', offsetSeconds: 12.5 }],
  };
  const saved = await persistRecoveryDraft({
    userDataPath,
    eventId: 'event-123',
    draft,
  });
  assert.equal(saved.eventId, 'event-123');
  assert.deepEqual(
    (await readRecoveryDraft(userDataPath, saved.id)).draft,
    draft,
  );
  assert.deepEqual(
    (await listRecoveryDrafts(userDataPath)).map((item) => item.id),
    [saved.id],
  );

  const path = join(userDataPath, 'recovery-drafts', `${saved.id}.json`);
  assert.ok((statSync(path).mode & 0o777) <= 0o600);
  assert.equal(readFileSync(path, 'utf8').endsWith('\n'), true);
  assert.equal(await removeRecoveryDraft(userDataPath, saved.id), true);
  assert.equal(await removeRecoveryDraft(userDataPath, saved.id), false);
});

void test('recovery boundary rejects sensitive fields and oversized drafts', async () => {
  const userDataPath = temporaryUserData();
  await assert.rejects(
    persistRecoveryDraft({
      userDataPath,
      eventId: 'event',
      draft: { apiKey: 'must-not-persist' },
    }),
    /敏感字段/u,
  );
  await assert.rejects(
    persistRecoveryDraft({
      userDataPath,
      eventId: 'event',
      draft: { text: 'x'.repeat(MAX_RECOVERY_DRAFT_BYTES) },
    }),
    /过大/u,
  );
  assert.deepEqual(await listRecoveryDrafts(userDataPath), []);
});
