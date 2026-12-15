import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const DEFAULT_UPDATER_DOWNLOAD_BASE =
  'https://github.com/ccsang/dashcam-desk/releases/latest/download';

/**
 * Resolve bundle display version (`CFBundleShortVersionString`) and numeric build version (`CFBundleVersion`)
 * from package.json and an optional override environment variable.
 * @param {string} packageVersion
 * @param {string | undefined} envVersion
 * @returns {{ shortVersion: string, bundleVersion: string }}
 */
export function resolveBundleVersion(packageVersion, envVersion) {
  const shortVersion = envVersion?.trim() || packageVersion;
  if (!/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/u.test(shortVersion)) {
    throw Error('本机安装包版本无效。');
  }
  const bundleVersion = shortVersion.split('-')[0];
  return { shortVersion, bundleVersion };
}

/**
 * Determine whether `--production` packaging requires a fixed certificate or allows explicit ad-hoc fallback.
 * When a signing identity is explicitly requested, certificate verification remains mandatory even with `--allow-adhoc`.
 * @param {{ production: boolean, allowAdhoc: boolean, requestedIdentity?: string }} options
 * @returns {{ requireCertificate: boolean, requested: string }}
 */
export function resolveSigningMode({ production, allowAdhoc, requestedIdentity }) {
  const requested = requestedIdentity?.trim() || '';
  if (!production) {
    return { requireCertificate: false, requested };
  }
  if (requested && requested !== '-') {
    return { requireCertificate: true, requested };
  }
  if (allowAdhoc) {
    return { requireCertificate: false, requested: '-' };
  }
  throw Error('MyGo 正式版需要通过 ACCIDANT_MYGO_SIGN_IDENTITY 指定本机代码签名证书。');
}

/**
 * Map Node.js platform/arch to Go updater manifest target names.
 * @param {string} [platform]
 * @param {string} [arch]
 * @returns {string}
 */
export function resolveUpdaterTarget(platform = process.platform, arch = process.arch) {
  const goArch = arch === 'x64' ? 'amd64' : arch;
  if (platform === 'darwin') return `darwin-${goArch}`;
  if (platform === 'win32') return `windows-${goArch}`;
  return `${platform}-${goArch}`;
}

/**
 * Resolve updater feed URL and Base64 Ed25519 public key for production builds.
 * @param {{ root: string, target: string, production: boolean, env?: Record<string, string | undefined> }} options
 * @returns {Promise<{ enabled: boolean, feedUrl: string, publicKey: string }>}
 */
export async function resolveUpdaterConfig({
  root,
  target,
  production,
  env = process.env,
}) {
  if (!production || env.ACCIDANT_UPDATER_DISABLE === '1') {
    return { enabled: false, feedUrl: '', publicKey: '' };
  }

  let publicKey = env.ACCIDANT_UPDATER_PUBLIC_KEY?.trim() || '';
  if (!publicKey) {
    try {
      publicKey = (
        await readFile(join(root, 'desktop/mygo/updater-public-key.txt'), 'utf8')
      ).trim();
    } catch {
      publicKey = '';
    }
  }
  if (!publicKey) {
    return { enabled: false, feedUrl: '', publicKey: '' };
  }
  const keyBytes = Buffer.from(publicKey, 'base64');
  if (keyBytes.length !== 32 || /[\s'"]/u.test(publicKey)) {
    throw Error('在线更新 Ed25519 公钥格式无效（需要 32 字节 Base64）。');
  }

  const baseOrUrl = env.ACCIDANT_UPDATER_FEED_URL?.trim();
  const feedUrl = baseOrUrl || `${DEFAULT_UPDATER_DOWNLOAD_BASE}/update-${target}.json`;
  if (/[\s'"]/u.test(feedUrl)) {
    throw Error('在线更新 Feed URL 不能包含空白或引号。');
  }
  const parsed = new URL(feedUrl);
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw Error('在线更新 Feed URL 必须使用 HTTPS 协议。');
  }

  return { enabled: true, feedUrl, publicKey };
}

/**
 * Build `-ldflags` string passed to `go build` so both MyGo's native updater
 * and the application's own cross-platform updater receive identical metadata.
 * @param {{
 *   production: boolean,
 *   platform: 'darwin' | 'win32',
 *   shortVersion: string,
 *   bundleId: string,
 *   updater?: { enabled: boolean, feedUrl: string, publicKey: string },
 * }} options
 * @returns {string}
 */
export function buildGoLdflags({
  production,
  platform,
  shortVersion,
  bundleId,
  updater,
}) {
  const parts = [];
  if (platform === 'win32') {
    parts.push('-H=windowsgui');
  }
  if (production) {
    parts.push('-X main.appChannel=production');
    parts.push('-X github.com/egoist/mygo.production=1');
  }
  if (shortVersion) {
    parts.push(`-X main.appVersion=${shortVersion}`);
    parts.push(`-X github.com/egoist/mygo.packageVersion=${shortVersion}`);
  }
  if (bundleId) {
    parts.push(`-X github.com/egoist/mygo.packageIdentifier=${bundleId}`);
  }
  if (updater?.enabled && updater.feedUrl && updater.publicKey) {
    parts.push(`-X github.com/egoist/mygo.packageUpdateFeed=${updater.feedUrl}`);
    parts.push(`-X github.com/egoist/mygo.packageUpdateKey=${updater.publicKey}`);
    parts.push(`-X main.appUpdateFeed=${updater.feedUrl}`);
    parts.push(`-X main.appUpdatePublicKey=${updater.publicKey}`);
  }
  return parts.join(' ');
}
