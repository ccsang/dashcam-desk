import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  desktopProfile,
  desktopTestEnvironment,
  prepareDesktopTestWorkspace,
} from '../desktop/shared/desktop-profile.mjs';

const execute = promisify(execFile);

void test('test identity ignores production environment and keeps every mutable location separate', () => {
  const inherited = {
    PATH: '/usr/bin',
    HOME: '/real-home',
    TMPDIR: '/real-temp',
    ACCIDANT_WORKSPACE_ROOT: '/production',
    LOCAL_DATABASE_PATH: '/production/data.sqlite',
    LOCAL_SUBMISSION_PROFILE_PATH: '/production/login.json',
    ACCIDANT_NODE_PATH: '/production/node',
    LOCAL_MEDIA_CACHE_DIR: '/production/cache',
    GEMINI_API_KEY: 'secret',
    MAGPIE_TOKEN: 'secret',
    HTTPS_PROXY: 'http://gateway.invalid',
    NODE_OPTIONS: '--import /production/bootstrap.mjs',
  };
  const profile = desktopProfile(
    {
      channel: 'test',
      testRoot: '/private/test',
      workspaceRoot: '/private/test/workspace',
    },
    inherited,
  );
  assert.ok(profile.channel === 'test');
  assert.equal(profile.bundleId, 'com.accidant.desktop.test');
  assert.equal(profile.workspaceRoot, '/private/test/workspace');
  assert.equal(profile.userData, '/private/test/user-data');
  const environment = desktopTestEnvironment(profile, inherited);
  assert.equal(
    environment.LOCAL_DATABASE_PATH,
    '/private/test/workspace/.data/media-index.sqlite',
  );
  assert.equal(
    environment.LOCAL_SUBMISSION_PROFILE_PATH,
    '/private/test/private/submission-profile.json',
  );
  assert.equal(
    environment.LOCAL_MEDIA_CACHE_DIR,
    '/private/test/workspace/.data/media-cache',
  );
  assert.equal(environment.HOME, '/private/test/home');
  for (const key of [
    'GEMINI_API_KEY',
    'MAGPIE_TOKEN',
    'HTTPS_PROXY',
    'NODE_OPTIONS',
    'ACCIDANT_NODE_PATH',
  ])
    assert.equal(environment[key], undefined);
  assert.equal(
    inherited.GEMINI_API_KEY,
    'secret',
    'Parent configuration is unchanged',
  );
  assert.equal(
    desktopProfile({ workspaceRoot: '/production' }, {}).workspaceRoot,
    '/production',
  );
  assert.equal(
    desktopProfile({ workspaceRoot: '/production' }, inherited).workspaceRoot,
    '/production',
  );
  assert.throws(
    () =>
      desktopProfile({
        channel: 'test',
        testRoot: '/private/test',
        workspaceRoot: '/production',
      }),
    /isolated/,
  );
  assert.throws(() => desktopProfile({ channel: 'unknown' }), /channel/);
  assert.throws(() => desktopProfile({ schemaVersion: 2, workspaceRoot: '/production' }), /channel is required/);
});

void test('test workspace copies only fixed runtime resources and preserves independent samples', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'desktop-test-profile-'));
  try {
    const source = join(temporary, 'app');
    await mkdir(join(source, 'scripts'), { recursive: true });
    await mkdir(join(source, 'config'), { recursive: true });
    await writeFile(join(source, 'config/violation-rules.json'), '{"rules":[]}');
    for (const file of [
      'hyperlpr-json.py',
      'plate-target-json.py',
      'track-target.py',
      'vision-text-json.swift',
    ])
      await writeFile(join(source, 'scripts', file), 'runtime fixture');
    await writeFile(join(source, '.env'), 'GEMINI_API_KEY=production-secret');
    const testRoot = join(temporary, 'test');
    const profile = desktopProfile({
      channel: 'test',
      testRoot,
      workspaceRoot: join(testRoot, 'workspace'),
    });
    assert.ok(profile.channel === 'test');
    await prepareDesktopTestWorkspace(profile, source);
    await writeFile(
      join(profile.samples!, 'preserved.txt'),
      'synthetic sample',
    );
    await prepareDesktopTestWorkspace(profile, source);
    assert.equal(
      await readFile(join(profile.samples!, 'preserved.txt'), 'utf8'),
      'synthetic sample',
    );
    await assert.rejects(readFile(join(profile.workspaceRoot, '.env')), {
      code: 'ENOENT',
    });
    assert.equal(
      await readFile(
        join(profile.workspaceRoot, 'scripts/plate-target-json.py'),
        'utf8',
      ),
      'runtime fixture',
    );
    await rm(join(profile.testRoot!, 'exports'), { recursive: true });
    await symlink(source, join(profile.testRoot!, 'exports'));
    await assert.rejects(
      prepareDesktopTestWorkspace(profile, source),
      /escapes/,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('test token access and writes reject production paths including symlinked parents', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'desktop-test-guards-'));
  try {
    const testRoot = join(temporary, 'test');
    const production = join(temporary, 'production');
    await mkdir(testRoot);
    await mkdir(production);
    await symlink(production, join(testRoot, 'outside'));
    const guard = pathToFileURL(resolve('lib/runtime/desktop-test.ts')).href;
    const script = `
      import assert from 'node:assert/strict';
      const {assertDesktopTestPath,assertWechatAccessAllowed}=await import(${JSON.stringify(guard)});
      await assertDesktopTestPath(process.env.ACCIDANT_TEST_ROOT+'/new/child');
      await assert.rejects(assertDesktopTestPath(process.env.PROFILE_PRODUCTION),/测试版/);
      await assert.rejects(assertDesktopTestPath(process.env.ACCIDANT_TEST_ROOT+'/outside/new'),/测试版/);
      assert.throws(() => assertWechatAccessAllowed(), /测试版/);
    `;
    await execute(
      process.execPath,
      ['--experimental-strip-types', '--input-type=module', '-e', script],
      {
        env: {
          ...process.env,
          ACCIDANT_DESKTOP_CHANNEL: 'test',
          ACCIDANT_TEST_ROOT: testRoot,
          PROFILE_PRODUCTION: production,
        },
      },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

void test('test network guard blocks fetch and native sockets while the local UI server still accepts requests', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'desktop-test-network-'));
  const server = createServer((_request, response) =>
    response.end('local fixture'),
  );
  try {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const script = `
      import assert from 'node:assert/strict';
      import http from 'node:http';
      import https from 'node:https';
      import net from 'node:net';
      import tls from 'node:tls';
      await assert.rejects(fetch('http://127.0.0.1:${address.port}/'),/测试版/);
      await assert.rejects(fetch('https://external.invalid/'),/测试版/);
      assert.throws(()=>http.request('http://127.0.0.1:${address.port}'),/测试版/);
      assert.throws(()=>https.get('https://external.invalid'),/测试版/);
      assert.throws(()=>net.connect(${address.port},'127.0.0.1'),/测试版/);
      assert.throws(()=>new net.Socket().connect(${address.port},'127.0.0.1'),/测试版/);
      assert.throws(()=>tls.connect(443,'external.invalid'),/测试版/);
      const server=http.createServer((_req,res)=>res.end('test UI'));
      server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
      process.stdin.once('data',()=>server.close());
    `;
    const { spawn } = await import('node:child_process');
    const child = spawn(
      process.execPath,
      [
        '--import',
        resolve('desktop/shared/test-network.mjs'),
        '--input-type=module',
        '-e',
        script,
      ],
      {
        env: { ...process.env, ACCIDANT_DESKTOP_CHANNEL: 'test' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), 10_000);
    try {
      const port = await new Promise<string>((done, fail) => {
        child.stdout.once('data', (chunk) => done(String(chunk).trim()));
        child.once('exit', () =>
          fail(Error(stderr || 'Network guard child exited')),
        );
      });
      assert.match(port, /^\d+$/u);
      assert.equal(
        await fetch(`http://127.0.0.1:${port}/`).then((response) =>
          response.text(),
        ),
        'test UI',
      );
      const exit = new Promise<number | null>((done) =>
        child.once('exit', done),
      );
      child.stdin.end('close');
      assert.equal(await exit, 0, stderr);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGTERM');
    }
  } finally {
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
    await rm(temporary, { recursive: true, force: true });
  }
});
