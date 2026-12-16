import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { AnchorMediaFile } from '../lib/plugins/contracts.ts';
import { builtinPlugins } from '../plugins/builtin/index.ts';
import { builtinPluginFiles } from '../scripts/builtin-plugin-files.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function trackedFiles(): string[] {
  const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

async function listSourceFiles(dirs: string[]): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
        await walk(full);
      } else if (/\.(?:ts|tsx|js|mjs|cjs|go|sh|swift|py)$/u.test(entry.name)) {
        found.push(full);
      }
    }
  }
  for (const dir of dirs) {
    await walk(join(ROOT, dir));
  }
  return found;
}

void test('invariant: built-in plugins registry and build-local hash manifest stay 1:1 in sync', async () => {
  const registeredIds = builtinPlugins.map((plugin) => plugin.manifest.id).sort();
  const manifestIds = Object.keys(builtinPluginFiles).sort();
  assert.deepEqual(
    manifestIds,
    registeredIds,
    'Every built-in plugin in plugins/builtin/index.ts must have a matching entry in scripts/builtin-plugin-files.mjs',
  );

  const builtinEntries = await readdir(join(ROOT, 'plugins/builtin'), { withFileTypes: true });
  const actualFolders = builtinEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const declaredFolders = Object.values(builtinPluginFiles)
    .map(([folder]) => folder)
    .sort();
  assert.deepEqual(
    declaredFolders,
    actualFolders,
    'Every subfolder in plugins/builtin/ must be listed in scripts/builtin-plugin-files.mjs',
  );

  for (const [id, [folder, ...support]] of Object.entries(builtinPluginFiles)) {
    const entryPath = `plugins/builtin/${folder}/index.ts`;
    for (const relPath of [entryPath, ...support]) {
      const info = await stat(join(ROOT, relPath)).catch(() => null);
      assert.ok(info?.isFile(), `${id}: hashed file does not exist: ${relPath}`);
    }
    const folderFiles = await readdir(join(ROOT, 'plugins/builtin', folder));
    for (const fileName of folderFiles) {
      if (!fileName.endsWith('.ts') || fileName === 'index.ts') continue;
      const rel = `plugins/builtin/${folder}/${fileName}`;
      assert.ok(
        support.includes(rel),
        `${id}: helper file ${rel} must be listed in scripts/builtin-plugin-files.mjs so __MYGO_BUILTIN_HASHES__ covers it`,
      );
    }
  }
});

void test('invariant: repository never tracks databases, raw dashcam media, private keys, or ADMIN_TOKEN literals', async () => {
  const files = trackedFiles();
  const forbiddenExt = /\.(?:sqlite|sqlite3|db|p12|p8|pem|key|mp4|mov|dat)$/iu;
  const badFiles = files.filter((file) => file.startsWith('.data/') || forbiddenExt.test(file));
  assert.deepEqual(badFiles, [], `Forbidden tracked files found: ${badFiles.join(', ')}`);

  const privateKeyHeader = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u;
  const adminTokenAssignment = /\bADMIN_TOKEN\s*=\s*['"][^'"]+['"]/u;
  const sourceFiles = await listSourceFiles(['app', 'components', 'desktop', 'hooks', 'lib', 'local', 'plugins', 'scripts', 'vite']);
  for (const absPath of sourceFiles) {
    const text = await readFile(absPath, 'utf8');
    assert.equal(privateKeyHeader.test(text), false, `Private key material detected in ${absPath}`);
    assert.equal(adminTokenAssignment.test(text), false, `Hardcoded ADMIN_TOKEN assignment detected in ${absPath}`);
  }
});

void test('invariant: macOS signing never uses ad-hoc deep signing and host never reads private TCC APIs', async () => {
  const sourceFiles = await listSourceFiles(['desktop', 'scripts', 'lib']);
  const badCodesign = /codesign[^\n]*--deep[^\n]*--sign\s+-/u;
  const privateTcc = /\b(?:TCC\.db|kTCCService\w+|TCCAccessPreflight)\b/u;
  for (const absPath of sourceFiles) {
    const text = await readFile(absPath, 'utf8');
    assert.equal(badCodesign.test(text), false, `Forbidden ad-hoc deep codesign invocation in ${absPath}`);
    assert.equal(privateTcc.test(text), false, `Forbidden private TCC access in ${absPath}`);
  }
});

void test('invariant: browser client code never value-imports Node builtins or server-only modules', async () => {
  const clientFiles = await listSourceFiles(['app', 'components', 'hooks']);
  const forbiddenImport =
    /^\s*import\s+(?!type\b)(?:[^'"]+\s+from\s+)?['"](?:node:|(?:\.\.?\/)+lib\/(?:storage\/|plugins\/catalog(?:\.ts)?|history\/lifecycle-server(?:\.ts)?))['"]/gmu;
  for (const absPath of clientFiles) {
    const text = await readFile(absPath, 'utf8');
    const matches = [...text.matchAll(forbiddenImport)].map((m) => m[0].trim());
    assert.deepEqual(matches, [], `Client module ${absPath} has forbidden server/Node value import: ${matches.join('; ')}`);
  }
});

void test('invariant: CI workflow runs typecheck, Go tests, unit tests, local build, and local E2E', async () => {
  const ci = await readFile(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  for (const required of ['pnpm typecheck', 'go test', 'pnpm test', 'pnpm build:local', 'pnpm test:local']) {
    assert.ok(ci.includes(required), `.github/workflows/ci.yml must run "${required}"`);
  }
});

void test('invariant: every built-in event.anchor@1 plugin handles empty selection and invalid durations with valid labels', async () => {
  const anchorPlugins = builtinPlugins.filter((plugin) =>
    plugin.manifest.provides.includes('event.anchor@1'),
  );
  assert.ok(anchorPlugins.length > 0, 'Expected at least one built-in event.anchor@1 plugin');

  const edgeFiles: AnchorMediaFile[] = [
    { id: 'vid-zero', kind: 'video', relativePath: 'Event/zero.mp4', name: 'zero.mp4', extension: '.mp4', size: 1024, mtimeMs: 1, durationSeconds: 0 },
    { id: 'vid-neg', kind: 'video', relativePath: 'Event/neg.mp4', name: 'neg.mp4', extension: '.mp4', size: 1024, mtimeMs: 1, durationSeconds: -5 },
    { id: 'vid-nan', kind: 'video', relativePath: 'Event/nan.mp4', name: 'nan.mp4', extension: '.mp4', size: 1024, mtimeMs: 1, durationSeconds: Number.NaN },
    { id: 'vid-inf', kind: 'video', relativePath: 'Event/inf.mp4', name: 'inf.mp4', extension: '.mp4', size: 1024, mtimeMs: 1, durationSeconds: Number.POSITIVE_INFINITY },
    { id: 'img-1', kind: 'photo', relativePath: 'Photo/p1.jpg', name: 'p1.jpg', extension: '.jpg', size: 512, mtimeMs: 1 },
  ];

  for (const plugin of anchorPlugins) {
    assert.equal(
      typeof plugin.manifest.defaultPriority,
      'number',
      `${plugin.manifest.id} must declare numeric defaultPriority`,
    );
    const activation = await plugin.apply({
      config: {},
      configHash: 'invariant-probe',
      ref: {
        id: plugin.manifest.id,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        contentHash: 'invariant-probe',
      },
      secret: () => undefined,
    });
    const detector = activation.extensions['event.anchor@1'];
    assert.ok(detector, `${plugin.manifest.id} must return an event.anchor@1 detector`);

    const emptySelected = await detector.detectAnchors({ files: edgeFiles, selectedIds: [] });
    assert.deepEqual(emptySelected, [], `${plugin.manifest.id} must honor empty selectedIds`);

    const detected = await detector.detectAnchors({ files: edgeFiles });
    for (const anchor of detected) {
      assert.ok(
        typeof anchor.label === 'string' && anchor.label.trim().length > 0,
        `${plugin.manifest.id} must return a non-empty anchor label`,
      );
      assert.ok(anchor.reason.trim().length > 0, `${plugin.manifest.id} must return a non-empty anchor reason`);
      if (anchor.eventOffsetSeconds !== undefined) {
        assert.ok(
          Number.isFinite(anchor.eventOffsetSeconds) && anchor.eventOffsetSeconds >= 0,
          `${plugin.manifest.id} returned invalid eventOffsetSeconds: ${anchor.eventOffsetSeconds}`,
        );
      }
    }
  }
});

void test('invariant: built-in plugins avoid unsafe non-null assertions', async () => {
  const files = await listSourceFiles(['plugins/builtin']);
  const nonNullAssertion = /\w+![.[)]/u;
  for (const absPath of files) {
    const text = await readFile(absPath, 'utf8');
    assert.equal(nonNullAssertion.test(text), false, `Unsafe non-null assertion detected in ${absPath}`);
  }
});
