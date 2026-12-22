import { execFileSync } from 'node:child_process';
import { constants, readFileSync } from 'node:fs';
import { access, chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseSigningIdentities } from '../../scripts/desktop-signing.mjs';
import {
  buildGoLdflags,
  resolveBundleVersion,
  resolveSigningMode,
  resolveUpdaterConfig,
  resolveUpdaterTarget,
} from './package-options.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const usage = '用法（macOS）：node desktop/mygo/package.mjs [--production [--allow-adhoc] [--shared-database 旧数据库绝对路径] [--plate-data 车牌识别数据目录绝对路径]] [--bundle-node path] [--bundle-ffmpeg path] [输出目录]';
const {
  values: {
    production,
    'allow-adhoc': allowAdhoc,
    'shared-database': sharedDatabase,
    'plate-data': plateData,
    'bundle-node': bundleNodeArg,
    'bundle-ffmpeg': bundleFfmpegArg,
  },
  positionals,
} = parseArgs({
  options: {
    production: { type: 'boolean', default: false },
    'allow-adhoc': { type: 'boolean', default: false },
    'shared-database': { type: 'string' },
    'plate-data': { type: 'string' },
    'bundle-node': { type: 'string' },
    'bundle-ffmpeg': { type: 'string' },
  },
  allowPositionals: true,
});

async function resolveOptionalBinary(cliValue, envName, label) {
  const raw = cliValue?.trim() || process.env[envName]?.trim();
  if (!raw) return null;
  const resolved = await realpath(resolve(raw)).catch(() => resolve(raw));
  const info = await stat(resolved).catch(() => null);
  if (!info || !info.isFile()) {
    throw Error(`${label} 文件不存在：${resolved}`);
  }
  await access(resolved, constants.X_OK);
  return resolved;
}
if (process.platform !== 'darwin' || positionals.length > 1) throw Error(usage);
if (allowAdhoc && !production) throw Error('--allow-adhoc 仅适用于 --production。');

let sharedDatabasePath;
if (sharedDatabase !== undefined) {
  if (!production) throw Error('--shared-database 仅适用于 --production。');
  if (!isAbsolute(sharedDatabase)) throw Error('--shared-database 需要绝对路径。');
  try {
    sharedDatabasePath = await realpath(sharedDatabase);
    if (!(await lstat(sharedDatabasePath)).isFile()) throw Error('路径不是普通文件。');
  } catch (cause) {
    throw Error(`--shared-database 必须指向已存在的普通文件：${sharedDatabase}`, { cause });
  }
}

let plateDataRoot;
if (plateData !== undefined) {
  if (!production) throw Error('--plate-data 仅适用于 --production。');
  if (!isAbsolute(plateData)) throw Error('--plate-data 需要绝对路径。');
  try {
    plateDataRoot = await realpath(plateData);
    if (!(await stat(plateDataRoot)).isDirectory()) throw Error('路径不是目录。');
    const python = join(plateDataRoot, 'hyperlpr-venv/bin/python');
    if (!(await stat(python)).isFile()) throw Error('Python 路径不是普通文件。');
    await access(python, constants.X_OK);
  } catch (cause) {
    throw Error(`--plate-data 必须指向包含可执行 hyperlpr-venv/bin/python 的现有目录：${plateData}`, { cause });
  }
}

const name = production ? 'Dashcam Desk' : 'Dashcam Desk Preview';
const zhDisplayName = production ? '证据台' : '证据台试用版';
const enDisplayName = production ? 'Dashcam Desk' : 'Dashcam Desk Preview';
const bundleId = production ? 'com.accidant.desktop.mygo' : 'com.accidant.desktop.mygo.trial';
const requestedIdentity = process.env.ACCIDANT_MYGO_SIGN_IDENTITY?.trim();
const signingMode = resolveSigningMode({ production, allowAdhoc, requestedIdentity });
const productionSigning = signingMode.requireCertificate ? findProductionSigning(signingMode.requested) : null;
const signingIdentity = productionSigning?.identity ?? (signingMode.requested || '-');

function findProductionSigning(requested) {
  const identities = parseSigningIdentities(execFileSync('/usr/bin/security', [
    'find-identity', '-v', '-p', 'codesigning',
  ], { encoding: 'utf8', timeout: 10_000 }));
  const matches = identities.filter(({ identity, name }) =>
    identity === requested.toUpperCase() || name === requested);
  if (matches.length !== 1) {
    throw Error('ACCIDANT_MYGO_SIGN_IDENTITY 必须匹配一张可用证书，请使用完整证书名或 SHA-1 指纹。');
  }
  const [selected] = matches;
  if (!/^(Apple Development|Mac Developer|Developer ID Application):/u.test(selected.name)) {
    throw Error('正式版需要 Apple Development、Mac Developer 或 Developer ID Application 证书。');
  }
  return selected;
}

function sign(path, entitlementsPath) {
  const options = productionSigning ? [
    '--options', 'runtime',
    productionSigning.name.startsWith('Developer ID Application:') ? '--timestamp' : '--timestamp=none',
  ] : [];
  const entitlements = entitlementsPath ? ['--entitlements', entitlementsPath] : [];
  try {
    execFileSync('/usr/bin/codesign', ['--force', '--sign', signingIdentity, ...options, ...entitlements, path], { stdio: 'pipe' });
  } catch (cause) {
    throw Error(production
      ? `正式版签名失败，请检查签名证书、钥匙串权限和时间戳服务：${path}`
      : '试用版签名失败，请检查本机签名权限或使用默认临时签名。', { cause });
  }
}

async function findPackageManifest(require, name) {
  try {
    return require.resolve(`${name}/package.json`);
  } catch {
    if (name === 'quickjs-wasi') {
      return join(dirname(require.resolve('quickjs-wasi/quickjs.wasm')), 'package.json');
    }
    let dir = dirname(require.resolve(name));
    while (true) {
      const candidate = join(dir, 'package.json');
      try {
        const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
        if (parsed.name === name) return candidate;
      } catch {
        /* Continue walking up to package root. */
      }
      const parent = dirname(dir);
      if (parent === dir) {
        return join(dirname(require.resolve(name)), 'package.json');
      }
      dir = parent;
    }
  }
}

async function copyServerDependencies(destination) {
  const copied = new Map();
  const nativeBindings = [];
  async function copyDependency(name, from) {
    const require = createRequire(join(from, 'package.json'));
    const manifest = await findPackageManifest(require, name);
    const previous = copied.get(name);
    if (previous === manifest) return;
    if (previous) throw Error(`服务器依赖有多份版本：${name}`);
    copied.set(name, manifest);
    const source = dirname(manifest);
    const target = join(destination, name);
    const { dependencies } = JSON.parse(await readFile(manifest, 'utf8'));
    const macPrebuilds = (entry) => entry.startsWith('darwin-') &&
      entry.slice('darwin-'.length).split('+').includes(process.arch);
    await cp(source, target, {
      recursive: true,
      dereference: true,
      filter(file) {
        const parts = relative(source, file).split(sep);
        const [folder, sub1, sub2, sub3] = parts;
        if (name === 'onnxruntime-node') {
          if (folder === 'script') return false;
          if (folder === 'bin') {
            if (!sub1) return true;
            if (!sub1.startsWith('napi-v')) return false;
            if (!sub2) return true;
            if (sub2 !== 'darwin') return false;
            if (!sub3) return true;
            return sub3 === process.arch;
          }
        }
        if (folder === 'prebuilds') return !sub1 || macPrebuilds(sub1);
        return !folder.startsWith('.') && !folder.endsWith('.d.ts') &&
          !['node_modules', 'test', 'tests', 'types', 'deps', 'binding.cc', 'binding.gyp'].includes(folder);
      },
    });
    if (name === 'classic-level') {
      const prebuilds = join(target, 'prebuilds');
      for (const entry of (await readdir(prebuilds)).filter(macPrebuilds)) {
        const directory = join(prebuilds, entry);
        for (const file of await readdir(directory)) {
          if (file.endsWith('.node')) nativeBindings.push(join(directory, file));
        }
      }
      if (!nativeBindings.length) throw Error('找不到本机的 classic-level macOS 预编译依赖。');
    }
    if (name === 'onnxruntime-node') {
      const ortDylibs = [];
      const ortNodes = [];
      const binRoot = join(target, 'bin');
      const walkOrt = async (dir) => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            await walkOrt(full);
          } else if (entry.name.endsWith('.dylib')) {
            ortDylibs.push(full);
          } else if (entry.name.endsWith('.node')) {
            ortNodes.push(full);
          }
        }
      };
      await walkOrt(binRoot).catch(() => {});
      if (!ortDylibs.length || !ortNodes.length) {
        throw Error(`找不到本机的 onnxruntime-node macOS (${process.arch}) 预编译依赖。`);
      }
      // Sign dylib dependencies before the .node binding that loads them.
      nativeBindings.push(...ortDylibs, ...ortNodes);
    }
    for (const dependency of Object.keys(dependencies ?? {})) await copyDependency(dependency, source);
  }
  await copyDependency('classic-level', root);
  await copyDependency('quickjs-wasi', root);
  await copyDependency('onnxruntime-node', root);
  return nativeBindings;
}

async function packageApp(output) {
  const previousBundle = await lstat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (previousBundle) {
    const identifier = previousBundle.isDirectory() && execFileSync('/usr/bin/plutil', [
      '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(output, 'Contents', 'Info.plist'),
    ], { encoding: 'utf8' }).trim();
    if (identifier !== bundleId) throw Error('输出位置已有其他应用，请指定另一输出目录。');
  }
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), '.mygo-package-'));
  const app = join(stage, `${name}.app`);
  const contents = join(app, 'Contents');
  const resources = join(contents, 'Resources');
  const executable = join(contents, 'MacOS', 'evidence-mygo');
  const backup = join(stage, 'previous.app');
  let preserveStage = false;
  try {
    await mkdir(dirname(executable), { recursive: true });
    await mkdir(resources);
    if (sharedDatabasePath !== undefined) {
      await writeFile(join(resources, 'mygo-shared-database.json'), JSON.stringify({
        schemaVersion: 1,
        databasePath: sharedDatabasePath,
      }) + '\n');
    }
    if (plateDataRoot !== undefined) {
      await writeFile(join(resources, 'mygo-plate-data.json'), JSON.stringify({
        schemaVersion: 1,
        dataRoot: plateDataRoot,
      }) + '\n');
    }
    for (const entry of [
      'dist/local/server.mjs',
      'dist/local/recipe-worker.mjs',
      'dist/local/assets',
      'dist/local/client',
      'desktop/mygo/store.mjs',
      'desktop/shared/recovery-draft.mjs',
      'desktop/shared/test-network.mjs',
      'scripts/plate-target-json.py',
      'scripts/track-target.py',
      'scripts/vision-text-json.swift',
      'models/hyperlpr3',
      'config/violation-rules.json',
      ...(production ? [
        'scripts/reverse-geocode-json.swift',
      ] : []),
    ]) {
      const target = join(resources, entry);
      await mkdir(dirname(target), { recursive: true });
      await cp(join(root, entry), target, { recursive: true });
    }
    const nativeBindings = await copyServerDependencies(join(resources, 'dist/local/node_modules'));
    const bundledNodeSrc = await resolveOptionalBinary(bundleNodeArg, 'ACCIDANT_BUNDLE_NODE', '内嵌 Node.js');
    const bundledFfmpegSrc = await resolveOptionalBinary(bundleFfmpegArg, 'ACCIDANT_BUNDLE_FFMPEG', '内嵌 FFmpeg');
    let bundledNodeDest = null;
    let bundledFfmpegDest = null;
    let bundledVtSrDest = null;
    let bundledVisionOcrDest = null;
    const runtimeDir = join(resources, 'runtime');
    if (bundledNodeSrc || bundledFfmpegSrc || process.platform === 'darwin') {
      await mkdir(runtimeDir, { recursive: true });
      if (bundledNodeSrc) {
        bundledNodeDest = join(runtimeDir, 'node');
        await copyFile(bundledNodeSrc, bundledNodeDest);
        await chmod(bundledNodeDest, 0o755);
      }
      if (bundledFfmpegSrc) {
        bundledFfmpegDest = join(runtimeDir, 'ffmpeg');
        await copyFile(bundledFfmpegSrc, bundledFfmpegDest);
        await chmod(bundledFfmpegDest, 0o755);
      }
      if (process.platform === 'darwin') {
        bundledVisionOcrDest = join(runtimeDir, 'vision-ocr');
        execFileSync('/usr/bin/clang', [
          '-O2',
          '-fobjc-arc',
          '-mmacosx-version-min=13.0',
          '-framework', 'Foundation',
          '-framework', 'CoreGraphics',
          '-framework', 'ImageIO',
          '-framework', 'Vision',
          join(root, 'scripts/vision-ocr.m'),
          '-o', bundledVisionOcrDest,
        ], { stdio: 'inherit' });
        await chmod(bundledVisionOcrDest, 0o755);
      }
      if (process.arch === 'arm64') {
        bundledVtSrDest = join(runtimeDir, 'vt-sr-ocr');
        execFileSync('/usr/bin/clang', [
          '-O2',
          '-fobjc-arc',
          '-mmacosx-version-min=14.0',
          '-framework', 'Foundation',
          '-framework', 'AppKit',
          '-framework', 'CoreImage',
          '-framework', 'CoreMedia',
          '-framework', 'CoreVideo',
          '-framework', 'ImageIO',
          '-framework', 'VideoToolbox',
          '-framework', 'Vision',
          join(root, 'scripts/vt-sr-ocr.m'),
          '-o', bundledVtSrDest,
        ], { stdio: 'inherit' });
        await chmod(bundledVtSrDest, 0o755);
      }
    }
    await cp(join(root, 'THIRD_PARTY_NOTICES.txt'), join(resources, 'THIRD_PARTY_NOTICES.txt'));
    await cp(join(root, 'desktop/mygo/assets/app-icon.icns'), join(resources, 'app-icon.icns'));
    await writeFile(join(resources, 'package.json'), '{"type":"module"}\n');
    const { version: packageVersion } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const { shortVersion, bundleVersion } = resolveBundleVersion(
      packageVersion,
      process.env.ACCIDANT_DESKTOP_BUILD_VERSION,
    );
    await mkdir(join(resources, 'zh-Hans.lproj'), { recursive: true });
    await mkdir(join(resources, 'en.lproj'), { recursive: true });
    await writeFile(
      join(resources, 'zh-Hans.lproj', 'InfoPlist.strings'),
      `"CFBundleDisplayName" = "${zhDisplayName}";\n"CFBundleName" = "${zhDisplayName}";\n`,
    );
    await writeFile(
      join(resources, 'en.lproj', 'InfoPlist.strings'),
      `"CFBundleDisplayName" = "${enDisplayName}";\n"CFBundleName" = "${enDisplayName}";\n`,
    );
    await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>LSHasLocalizedDisplayName</key><true/>
  <key>CFBundleLocalizations</key>
  <array>
    <string>zh-Hans</string>
    <string>en</string>
  </array>
  <key>CFBundleExecutable</key><string>evidence-mygo</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${shortVersion}</string>
  <key>CFBundleVersion</key><string>${bundleVersion}</string>
  <key>CFBundleIconFile</key><string>app-icon.icns</string>
</dict>
</plist>
`);
    const updater = await resolveUpdaterConfig({
      root,
      target: resolveUpdaterTarget('darwin', process.arch),
      production,
    });
    const ldflags = buildGoLdflags({
      production,
      platform: 'darwin',
      shortVersion,
      bundleId,
      updater,
    });
    const buildFlags = ldflags ? [`-ldflags=${ldflags}`] : [];
    execFileSync('go', ['build', '-trimpath', ...buildFlags, '-o', executable, '.'], {
      cwd: join(root, 'desktop/mygo'),
      stdio: 'inherit',
    });
    for (const binding of nativeBindings) sign(binding);
    if (bundledNodeDest) sign(bundledNodeDest, join(root, 'desktop/mygo/entitlements-node.plist'));
    if (bundledFfmpegDest) sign(bundledFfmpegDest);
    if (bundledVisionOcrDest) sign(bundledVisionOcrDest);
    if (bundledVtSrDest) sign(bundledVtSrDest);
    sign(app);
    const requirement = productionSigning ? [
      '--test-requirement', `=identifier "${bundleId}" and certificate leaf = H"${signingIdentity}"`,
    ] : [];
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', ...requirement, app], { stdio: 'inherit' });
    if (previousBundle) await rename(output, backup);
    try {
      await rename(app, output);
    } catch (error) {
      if (previousBundle) {
        preserveStage = true;
        await rename(backup, output);
        preserveStage = false;
      }
      throw error;
    }
    return output;
  } finally {
    if (!preserveStage) await rm(stage, { recursive: true, force: true });
  }
}

await lstat(join(root, 'dist/local/server.mjs')).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  throw Error('缺少本地服务构建，请先运行 pnpm build:local。');
});
console.log(await packageApp(join(resolve(positionals[0] ?? join(root, 'dist/mygo')), `${name}.app`)));
