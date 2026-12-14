import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildGoLdflags,
  resolveBundleVersion,
  resolveUpdaterConfig,
  resolveUpdaterTarget,
} from './package-options.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const usage = '用法（Windows）：node desktop/mygo/package-windows.mjs [--production] [--portable] [--bundle-node path] [--bundle-ffmpeg path] [输出目录]';
const {
  values: {
    production,
    portable,
    'bundle-node': bundleNodeArg,
    'bundle-ffmpeg': bundleFfmpegArg,
  },
  positionals,
} = parseArgs({
  options: {
    production: { type: 'boolean', default: false },
    portable: { type: 'boolean', default: false },
    'bundle-node': { type: 'string' },
    'bundle-ffmpeg': { type: 'string' },
  },
  allowPositionals: true,
});
if (process.platform !== 'win32' || positionals.length > 1) throw Error(usage);

async function resolveOptionalBinary(cliValue, envName, label) {
  const raw = cliValue?.trim() || process.env[envName]?.trim();
  if (!raw) return null;
  const resolved = resolve(raw);
  const info = await stat(resolved).catch(() => null);
  if (!info || !info.isFile()) {
    throw Error(`${label} 文件不存在：${resolved}`);
  }
  return resolved;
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
    const winPrebuilds = (entry) => entry.startsWith('win32-') &&
      entry.slice('win32-'.length).split('+').includes(process.arch);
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
            if (sub2 !== 'win32') return false;
            if (!sub3) return true;
            return sub3 === process.arch;
          }
        }
        if (folder === 'prebuilds') return !sub1 || winPrebuilds(sub1);
        return !folder.startsWith('.') && !folder.endsWith('.d.ts') &&
          !['node_modules', 'test', 'tests', 'types', 'deps', 'binding.cc', 'binding.gyp'].includes(folder);
      },
    });
    if (name === 'classic-level') {
      const prebuilds = join(target, 'prebuilds');
      for (const entry of (await readdir(prebuilds)).filter(winPrebuilds)) {
        const directory = join(prebuilds, entry);
        for (const file of await readdir(directory)) {
          if (file.endsWith('.node')) nativeBindings.push(join(directory, file));
        }
      }
      if (!nativeBindings.length) throw Error(`找不到本机的 classic-level Windows (${process.arch}) 预编译依赖。`);
    }
    if (name === 'onnxruntime-node') {
      const ortFiles = [];
      const binRoot = join(target, 'bin');
      const walkOrt = async (dir) => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            await walkOrt(full);
          } else if (entry.name.endsWith('.node') || entry.name.endsWith('.dll')) {
            ortFiles.push(full);
          }
        }
      };
      await walkOrt(binRoot).catch(() => {});
      if (
        !ortFiles.some((file) => file.endsWith('.node')) ||
        !ortFiles.some((file) => file.toLowerCase().endsWith('onnxruntime.dll'))
      ) {
        throw Error(`找不到本机的 onnxruntime-node Windows (${process.arch}) 预编译依赖。`);
      }
      nativeBindings.push(...ortFiles);
    }
    for (const dependency of Object.keys(dependencies ?? {})) await copyDependency(dependency, source);
  }
  await copyDependency('classic-level', root);
  await copyDependency('quickjs-wasi', root);
  await copyDependency('onnxruntime-node', root);
  return nativeBindings;
}

async function packageWindowsApp(output) {
  const bundledNode = await resolveOptionalBinary(bundleNodeArg, 'ACCIDANT_BUNDLE_NODE', '内嵌 Node.js');
  const bundledFfmpeg = await resolveOptionalBinary(bundleFfmpegArg, 'ACCIDANT_BUNDLE_FFMPEG', '内嵌 FFmpeg');

  const previousBundle = await lstat(output).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (previousBundle && !previousBundle.isDirectory()) {
    throw Error('输出位置已存在同名非目录文件，请指定另一输出目录。');
  }
  await mkdir(dirname(output), { recursive: true });
  const stage = await mkdtemp(join(dirname(output), '.mygo-win-package-'));
  const appDir = join(stage, 'Dashcam Desk');
  const resources = join(appDir, 'resources');
  const executable = join(appDir, 'dashcam-desk.exe');
  const backup = join(stage, 'previous');
  let preserveStage = false;
  try {
    await mkdir(resources, { recursive: true });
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
      'models/hyperlpr3',
      'config/violation-rules.json',
    ]) {
      const target = join(resources, entry);
      await mkdir(dirname(target), { recursive: true });
      await cp(join(root, entry), target, { recursive: true });
    }
    await copyServerDependencies(join(resources, 'dist/local/node_modules'));
    if (bundledNode || bundledFfmpeg) {
      const runtimeDir = join(resources, 'runtime');
      await mkdir(runtimeDir, { recursive: true });
      if (bundledNode) await copyFile(bundledNode, join(runtimeDir, 'node.exe'));
      if (bundledFfmpeg) await copyFile(bundledFfmpeg, join(runtimeDir, 'ffmpeg.exe'));
    }
    if (portable) {
      await writeFile(join(appDir, 'portable.flag'), '1\n');
    }
    await cp(join(root, 'THIRD_PARTY_NOTICES.txt'), join(appDir, 'THIRD_PARTY_NOTICES.txt'));
    await cp(join(root, 'desktop/mygo/assets/app-icon.ico'), join(appDir, 'app-icon.ico'));
    await writeFile(join(resources, 'package.json'), '{"type":"module"}\n');

    const { version: packageVersion } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const { shortVersion } = resolveBundleVersion(
      packageVersion,
      process.env.ACCIDANT_DESKTOP_BUILD_VERSION,
    );
    await writeFile(join(appDir, 'VERSION.txt'), `${shortVersion}\n`);

    const bundleId = production ? 'com.accidant.desktop.mygo' : 'com.accidant.desktop.mygo.trial';
    const updater = await resolveUpdaterConfig({
      root,
      target: resolveUpdaterTarget('win32', process.arch),
      production,
    });
    const ldflags = buildGoLdflags({
      production,
      platform: 'win32',
      shortVersion,
      bundleId,
      updater,
    });
    execFileSync('go', ['build', '-trimpath', `-ldflags=${ldflags}`, '-o', executable, '.'], {
      cwd: join(root, 'desktop/mygo'),
      stdio: 'inherit',
    });

    if (previousBundle) await rename(output, backup);
    try {
      await rename(appDir, output);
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

await lstat(join(root, 'dist/local/server.mjs')).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  throw Error('缺少本地服务构建，请先运行 pnpm build:local。');
});
const outRoot = resolve(positionals[0] ?? join(root, 'dist/mygo-win'));
console.log(await packageWindowsApp(join(outRoot, 'Dashcam Desk')));
