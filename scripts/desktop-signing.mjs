import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** @param {Record<string, string | undefined>} environment */
export function desktopSigningConfigPath(environment = process.env) {
  return environment.ACCIDANT_DESKTOP_SIGNING_CONFIG?.trim() ||
    join(homedir(), 'Library/Application Support/证据台/build-signing.json');
}

export function parseSigningIdentities(output) {
  return [...output.matchAll(/^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"\n]+)"\s*$/gmu)]
    .map((match) => ({ identity: match[1].toUpperCase(), name: match[2] }));
}

export function selectSigningIdentity(identities, requested) {
  if (requested === '-') throw Error('桌面应用必须使用固定证书，不能使用临时签名。');
  let matches;
  if (requested) {
    matches = identities.filter((entry) =>
      entry.identity === requested.toUpperCase() || entry.name === requested);
  } else {
    matches = identities.filter((entry) => entry.name.startsWith('Developer ID Application:'));
    if (!matches.length)
      matches = identities.filter((entry) => /^(Apple Development|Mac Developer):/u.test(entry.name));
  }
  if (matches.length !== 1)
    throw Error(requested
      ? '配置的代码签名证书不可用或不唯一。请检查钥匙串后运行 pnpm desktop:signing。'
      : '未找到唯一可用的 Mac 签名证书。请指定 ACCIDANT_MAC_SIGN_IDENTITY 后运行 pnpm desktop:signing。');
  const selected = matches[0];
  if (/^(iPhone|Apple Distribution|Developer ID Installer|3rd Party Mac Developer Installer):?/u.test(selected.name))
    throw Error('请选择 Mac 应用代码签名证书，不能使用 iOS 或安装器证书。');
  return { ...selected, type: selected.name.startsWith('Developer ID Application:') ? 'distribution' : 'development' };
}

function availableIdentities() {
  return parseSigningIdentities(execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8', timeout: 10_000,
  }));
}

/** @param {Record<string, string | undefined>} environment */
export async function configureDesktopSigning(environment = process.env) {
  const path = desktopSigningConfigPath(environment);
  const selected = selectSigningIdentity(availableIdentities(), environment.ACCIDANT_MAC_SIGN_IDENTITY?.trim());
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const content = `${JSON.stringify({ schemaVersion: 1, identity: selected.identity }, null, 2)}\n`;
  try {
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(await readFile(path, 'utf8'));
    if (existing.identity !== selected.identity)
      throw Error('本机已经固定了另一张签名证书。请显式更新签名配置，并在迁移时使用 --allow-signing-migration。');
  }
  return { ...selected, path };
}

/** @param {Record<string, string | undefined>} environment */
export async function loadDesktopSigning(environment = process.env) {
  let requested = environment.ACCIDANT_MAC_SIGN_IDENTITY?.trim();
  if (!requested) {
    let configuration;
    try { configuration = JSON.parse(await readFile(desktopSigningConfigPath(environment), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') throw Error('尚未配置固定签名证书。请先运行 pnpm desktop:signing。');
      throw Error('本机签名配置无法读取，请检查 build-signing.json。');
    }
    if (configuration.schemaVersion !== 1 || !/^[A-Fa-f0-9]{40}$/u.test(configuration.identity))
      throw Error('本机签名配置无效，请检查 build-signing.json。');
    requested = configuration.identity;
  }
  return selectSigningIdentity(availableIdentities(), requested);
}

export function desktopSignOptions(signing) {
  return {
    identity: signing.identity,
    identityValidation: true,
    type: signing.type,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    strictVerify: true,
    optionsForFile: () => ({
      hardenedRuntime: true,
      ...(signing.type === 'development' ? { timestamp: 'none' } : {}),
    }),
  };
}

export function readDesktopSignature(bundle) {
  const result = execFileSync('/usr/bin/codesign', ['--display', '--verbose=4', '--requirements', '-', bundle], {
    encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const requirement = /^(?:#\s*)?designated => (.+)$/mu.exec(result)?.[1];
  if (!requirement) throw Error('无法读取客户端的签名身份，已停止安装。');
  return { requirement, adHoc: /^cdhash\s/iu.test(requirement) };
}

export async function verifyDesktopSignature(bundle, signing) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
    timeout: 30_000, stdio: 'pipe',
  });
  const signature = readDesktopSignature(bundle);
  if (signature.adHoc) throw Error('客户端仍为临时签名，已停止安装。');
  const directory = await mkdtemp(join(tmpdir(), 'evidence-signature-'));
  try {
    const prefix = join(directory, 'certificate-');
    execFileSync('/usr/bin/codesign', ['--display', `--extract-certificates=${prefix}`, bundle], {
      timeout: 15_000, stdio: 'pipe',
    });
    const certificate = new X509Certificate(await readFile(`${prefix}0`));
    if (certificate.fingerprint.replaceAll(':', '') !== signing.identity)
      throw Error('客户端签名与本机配置的固定证书不一致，已停止安装。');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return signature;
}

export function assertDesktopUpgradeIdentity(previousSignature, nextBundle, allowMigration = false) {
  if (!previousSignature) return { migration: false };
  if (!previousSignature.adHoc) {
    try {
      execFileSync('/usr/bin/codesign', [
        '--verify', '--deep', '--strict', '--test-requirement', `=${previousSignature.requirement}`, nextBundle,
      ], { timeout: 30_000, stdio: 'pipe' });
      return { migration: false };
    } catch { /* An identity change needs an explicit migration. */ }
  }
  if (!allowMigration)
    throw Error('新版无法沿用已安装客户端的签名身份。请核对签名证书；首次迁移可显式添加 --allow-signing-migration，安装后需重新添加完全磁盘访问权限。');
  return { migration: true };
}
