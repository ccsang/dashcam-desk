import assert from 'node:assert/strict';
import { cp, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export const desktopIdentities = {
  production: { name: '证据台', bundleId: 'com.accidant.desktop' },
  test: { name: '证据台测试版', bundleId: 'com.accidant.desktop.test' },
};

/** @param {Record<string, string | undefined>} environment */
export function desktopProfile(
  descriptor,
  environment = process.env,
  fallback = process.cwd(),
) {
  if (descriptor?.schemaVersion >= 2)
    assert.ok(Object.hasOwn(desktopIdentities, descriptor.channel), 'Desktop channel is required');
  const channel = descriptor?.channel ?? 'production';
  assert.ok(
    Object.hasOwn(desktopIdentities, channel),
    'Unknown desktop channel',
  );
  if (channel === 'production') {
    return {
      channel: /** @type {const} */ ('production'),
      ...desktopIdentities.production,
      workspaceRoot: resolve(
        environment.ACCIDANT_WORKSPACE_ROOT?.trim() ||
          descriptor?.workspaceRoot ||
          fallback,
      ),
    };
  }
  assert.ok(
    typeof descriptor.testRoot === 'string' && isAbsolute(descriptor.testRoot),
    'Test root must be absolute',
  );
  const testRoot = resolve(descriptor.testRoot);
  const workspaceRoot = join(testRoot, 'workspace');
  assert.equal(
    descriptor.workspaceRoot,
    workspaceRoot,
    'Test workspace must be isolated',
  );
  return {
    channel: /** @type {const} */ ('test'),
    ...desktopIdentities.test,
    testRoot,
    workspaceRoot,
    userData: join(testRoot, 'user-data'),
    home: join(testRoot, 'home'),
    temporary: join(testRoot, 'tmp'),
    exports: join(testRoot, 'exports'),
    samples: join(workspaceRoot, 'samples'),
  };
}

/** A test launch never imports the login shell or inherited production configuration.
 * @param {Extract<ReturnType<typeof desktopProfile>, {channel: 'test'}>} profile
 * @param {Record<string, string | undefined>} inherited
 * @returns {Record<string, string | undefined>}
 */
export function desktopTestEnvironment(profile, inherited = process.env) {
  assert.equal(profile.channel, 'test');
  const environment = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ']) {
    if (inherited[key]) environment[key] = inherited[key];
  }
  return {
    ...environment,
    HOME: profile.home,
    TMPDIR: profile.temporary,
    ACCIDANT_DESKTOP_CHANNEL: 'test',
    ACCIDANT_TEST_ROOT: profile.testRoot,
    ACCIDANT_WORKSPACE_ROOT: profile.workspaceRoot,
    LOCAL_DATABASE_PATH: join(
      profile.workspaceRoot,
      '.data/media-index.sqlite',
    ),
    LOCAL_SUBMISSION_PROFILE_PATH: join(
      profile.testRoot,
      'private/submission-profile.json',
    ),
    LOCAL_MEDIA_CACHE_DIR: join(profile.workspaceRoot, '.data/media-cache'),
    LOCAL_OCR_CACHE_DIR: join(profile.workspaceRoot, '.data/ocr-cache'),
    LOCAL_TELEMETRY_ROOT: join(profile.workspaceRoot, '.data/telemetry'),
  };
}

/** @param {Extract<ReturnType<typeof desktopProfile>, {channel: 'test'}>} profile */
export async function prepareDesktopTestWorkspace(profile, appRoot) {
  assert.equal(profile.channel, 'test');
  for (const directory of [
    profile.testRoot,
    profile.workspaceRoot,
    profile.userData,
    profile.home,
    profile.temporary,
    profile.exports,
    profile.samples,
    join(profile.testRoot, 'private'),
    join(profile.workspaceRoot, '.data'),
    join(profile.workspaceRoot, 'scripts'),
    join(profile.workspaceRoot, 'config'),
  ]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const canonicalRoot = await realpath(profile.testRoot);
    const canonical = await realpath(directory);
    assert.ok(
      canonical === canonicalRoot || canonical.startsWith(canonicalRoot + '/'),
      'Test directory escapes its root',
    );
  }
  await copyWorkspaceResources(profile.workspaceRoot, appRoot);
}

// The MyGo production alias has its own empty workspace on first launch.
export async function prepareMyGoWorkspace(profileRoot, appRoot) {
  assert.ok(isAbsolute(profileRoot), 'MyGo profile must be absolute');
  const root = await realpath(profileRoot);
  for (const relative of ['workspace', 'workspace/.data', 'workspace/scripts', 'workspace/config', 'exports', 'private']) {
    const path = join(root, relative);
    await mkdir(path, { recursive: true, mode: 0o700 });
    assert.ok((await lstat(path)).isDirectory(), 'MyGo profile contains a linked directory');
  }
  const workspace = join(root, 'workspace');
  await copyWorkspaceResources(workspace, appRoot, ['scripts/reverse-geocode-json.swift']);
  return workspace;
}

async function copyWorkspaceResources(workspaceRoot, appRoot, extra = []) {
  // Local recognizers resolve these packaged resources from the workspace.
  for (const file of [
    'scripts/hyperlpr-json.py',
    'scripts/plate-target-json.py',
    'scripts/track-target.py',
    'scripts/vision-text-json.swift',
    'config/violation-rules.json',
    ...extra,
  ]) {
    const target = join(workspaceRoot, file);
    await rm(target, { force: true });
    await cp(join(appRoot, file), target);
  }
}
