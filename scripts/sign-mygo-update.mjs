import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const ALLOWED_UPDATER_TARGETS = new Set([
  'darwin-arm64',
  'darwin-amd64',
  'windows-amd64',
]);

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * Normalize and validate an Ed25519 public key in Base64 (32 raw bytes, matching MyGo's ParsePublicKey).
 * @param {string} publicKeyBase64
 * @returns {Buffer}
 */
export function decodePublicKeyBytes(publicKeyBase64) {
  const raw = Buffer.from(String(publicKeyBase64 ?? '').trim(), 'base64');
  if (raw.length !== 32) {
    throw Error(`Ed25519 公钥必须是 32 字节（当前 ${raw.length} 字节）。`);
  }
  return raw;
}

/**
 * Normalize an Ed25519 private key in Base64 (accepts 64-byte Go key or 32-byte seed).
 * @param {string} privateKeyBase64
 * @returns {{ seed: Buffer, full64: Buffer | null }}
 */
export function decodePrivateKeyBytes(privateKeyBase64) {
  const raw = Buffer.from(String(privateKeyBase64 ?? '').trim(), 'base64');
  if (raw.length === 64) {
    return { seed: raw.subarray(0, 32), full64: raw };
  }
  if (raw.length === 32) {
    return { seed: raw, full64: null };
  }
  throw Error(`Ed25519 私钥必须是 32 或 64 字节（当前 ${raw.length} 字节）。`);
}

/**
 * Generate a fresh Ed25519 keypair encoded in MyGo-compatible raw Base64 format.
 * @returns {{ publicKey: string, privateKey: string }}
 */
export function generateUpdateKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  const rawPub = spki.subarray(spki.length - 32);
  const seed = pkcs8.subarray(pkcs8.length - 32);
  const rawPriv = Buffer.concat([seed, rawPub]);
  return {
    publicKey: rawPub.toString('base64'),
    privateKey: rawPriv.toString('base64'),
  };
}

/**
 * Sign a 32-byte SHA-256 digest using raw Ed25519 (matching Go's ed25519.Sign).
 * @param {Buffer} digest
 * @param {string} privateKeyBase64
 * @returns {string}
 */
export function signSha256Digest(digest, privateKeyBase64) {
  if (!Buffer.isBuffer(digest) || digest.length !== 32) {
    throw Error('SHA-256 摘要必须是 32 字节。');
  }
  const { seed } = decodePrivateKeyBytes(privateKeyBase64);
  const keyObj = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  return sign(null, digest, keyObj).toString('base64');
}

/**
 * Verify a Base64 Ed25519 signature against a 32-byte SHA-256 digest.
 * @param {Buffer} digest
 * @param {string} signatureBase64
 * @param {string} publicKeyBase64
 * @returns {boolean}
 */
export function verifySha256Digest(digest, signatureBase64, publicKeyBase64) {
  if (!Buffer.isBuffer(digest) || digest.length !== 32) {
    return false;
  }
  let rawPub;
  try {
    rawPub = decodePublicKeyBytes(publicKeyBase64);
  } catch {
    return false;
  }
  const sig = Buffer.from(String(signatureBase64 ?? '').trim(), 'base64');
  if (sig.length !== 64) {
    return false;
  }
  const keyObj = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
    format: 'der',
    type: 'spki',
  });
  return verify(null, digest, keyObj, sig);
}

/**
 * Compute SHA-256 digest and byte size of a file.
 * @param {string} filePath
 * @returns {Promise<{ size: number, digest: Buffer, sha256Hex: string }>}
 */
export async function hashFileSha256(filePath) {
  const fileStat = await stat(filePath);
  const hash = createHash('sha256');
  await new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', resolvePromise);
  });
  const digest = hash.digest();
  return {
    size: fileStat.size,
    digest,
    sha256Hex: digest.toString('hex'),
  };
}

function validateTarget(target) {
  if (!ALLOWED_UPDATER_TARGETS.has(target)) {
    throw Error(`不支持的更新目标平台：${target}`);
  }
  return target;
}

function validateVersion(version) {
  const clean = String(version ?? '').trim().replace(/^v/u, '');
  if (!/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/u.test(clean)) {
    throw Error(`无效的更新版本号：${version}`);
  }
  return clean;
}

/**
 * Collect top-level Windows app entries excluding portable markers, user data, and update leftovers.
 * @param {string} appDir
 * @returns {Promise<string[]>}
 */
export async function collectWindowsArchiveEntries(appDir) {
  const entries = await readdir(appDir, { withFileTypes: true });
  const selected = [];
  for (const entry of entries) {
    const name = entry.name;
    if (
      name === 'portable.flag' ||
      name === '.mygo-files' ||
      name.startsWith('.') ||
      name.includes('.old-') ||
      name.endsWith('-data')
    ) {
      continue;
    }
    selected.push(name);
  }
  selected.sort();
  if (!selected.length) {
    throw Error(`Windows 应用目录为空，无法打更新包：${appDir}`);
  }
  return selected;
}

/**
 * Package a macOS `.app` or Windows app directory into `.tar.gz` and write signed `update-<target>.json`.
 */
export async function packageAndSignUpdate({
  target,
  version,
  inputPath,
  outputDir,
  downloadBaseUrl,
  privateKeyBase64,
  notes = '',
  date = new Date().toISOString(),
}) {
  validateTarget(target);
  const cleanVersion = validateVersion(version);
  const resolvedInput = resolve(inputPath);
  const resolvedOutputDir = resolve(outputDir);
  await mkdir(resolvedOutputDir, { recursive: true });

  const inputStat = await stat(resolvedInput).catch(() => null);
  if (!inputStat || !inputStat.isDirectory()) {
    throw Error(`待打包目录不存在：${resolvedInput}`);
  }

  const archiveName = `dashcam-desk-v${cleanVersion}-${target}.tar.gz`;
  const archivePath = join(resolvedOutputDir, archiveName);
  const manifestName = `update-${target}.json`;
  const manifestPath = join(resolvedOutputDir, manifestName);

  const tarEnv = { ...process.env, COPYFILE_DISABLE: '1' };
  if (target.startsWith('darwin-')) {
    if (!resolvedInput.endsWith('.app')) {
      throw Error(`macOS 更新源必须是 .app 目录：${resolvedInput}`);
    }
    execFileSync(
      'tar',
      ['-czf', archivePath, '-C', dirname(resolvedInput), basename(resolvedInput)],
      { env: tarEnv, stdio: 'pipe' },
    );
  } else {
    const entries = await collectWindowsArchiveEntries(resolvedInput);
    execFileSync(
      'tar',
      ['-czf', archivePath, '-C', resolvedInput, ...entries],
      { env: tarEnv, stdio: 'pipe' },
    );
  }

  const { size, digest } = await hashFileSha256(archivePath);
  const signature = signSha256Digest(digest, privateKeyBase64);
  const normalizedBase = String(downloadBaseUrl ?? '').replace(/\/+$/u, '');
  if (!normalizedBase) {
    throw Error('downloadBaseUrl 不能为空。');
  }

  const manifest = {
    version: cleanVersion,
    notes: sanitizeInAppReleaseNotes(notes),
    date,
    url: `${normalizedBase}/${archiveName}`,
    size,
    signature,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { archiveName, archivePath, manifestName, manifestPath, manifest };
}

/**
 * Verify a manifest JSON + archive pair against a Base64 public key.
 */
export async function verifyUpdateManifest({ manifestPath, archivePath, publicKeyBase64 }) {
  const manifest = JSON.parse(await readFile(resolve(manifestPath), 'utf8'));
  if (!manifest?.version || !manifest?.url || !manifest?.signature || typeof manifest?.size !== 'number') {
    throw Error('更新清单缺少必要字段。');
  }
  const { size, digest } = await hashFileSha256(resolve(archivePath));
  if (size !== manifest.size) {
    throw Error(`归档大小不匹配：清单声明 ${manifest.size}，实际 ${size}`);
  }
  if (!verifySha256Digest(digest, manifest.signature, publicKeyBase64)) {
    throw Error('更新归档 Ed25519 签名校验失败。');
  }
  return manifest;
}

/**
 * Strip web-only manual download guides and checksum sections from GitHub Release notes
 * so the in-app updater card only shows release changelog items.
 */
export function sanitizeInAppReleaseNotes(notes) {
  let text = String(notes ?? '').replace(/\r\n/gu, '\n');
  text = text.replace(/\n---\s*\n+#{2,4}\s*(?:下载指引|Downloads)[\s\S]*$/iu, '');
  text = text.replace(/\n#{2,4}\s*安装包选择说明[\s\S]*?(?=\n#{2,4}\s|\n---\s*\n|$)/iu, '');
  return text.trim();
}

/**
 * Inject generated release notes into all `update-*.json` manifests inside `distDir`.
 */
export async function injectReleaseNotes({ dir, notes }) {
  const resolvedDir = resolve(dir);
  const entries = await readdir(resolvedDir);
  const sanitizedNotes = sanitizeInAppReleaseNotes(notes);
  const updated = [];
  for (const name of entries) {
    if (!/^update-[a-z0-9-]+\.json$/u.test(name)) continue;
    const filePath = join(resolvedDir, name);
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    parsed.notes = sanitizedNotes;
    await writeFile(filePath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    updated.push(filePath);
  }
  return updated;
}

async function runCli(argv) {
  const [command, ...rest] = argv;
  if (!command) {
    throw Error('用法：sign-mygo-update.mjs <keygen|package-and-sign|verify|inject-notes> [选项]');
  }

  if (command === 'keygen') {
    const { values } = parseArgs({
      args: rest,
      options: {
        'pub-out': { type: 'string' },
        'priv-out': { type: 'string' },
      },
    });
    const { publicKey, privateKey } = generateUpdateKeypair();
    if (values['pub-out']) {
      await mkdir(dirname(resolve(values['pub-out'])), { recursive: true });
      await writeFile(resolve(values['pub-out']), `${publicKey}\n`, 'utf8');
    }
    if (values['priv-out']) {
      await mkdir(dirname(resolve(values['priv-out'])), { recursive: true });
      await writeFile(resolve(values['priv-out']), `${privateKey}\n`, { encoding: 'utf8', mode: 0o600 });
      await chmod(resolve(values['priv-out']), 0o600);
    }
    if (!values['pub-out'] && !values['priv-out']) {
      process.stdout.write(JSON.stringify({ publicKey, privateKey }) + '\n');
    } else if (values['pub-out']) {
      process.stdout.write(`Public key written to ${resolve(values['pub-out'])}\n`);
    }
    return;
  }

  if (command === 'package-and-sign') {
    const { values } = parseArgs({
      args: rest,
      options: {
        target: { type: 'string' },
        version: { type: 'string' },
        input: { type: 'string' },
        'output-dir': { type: 'string' },
        'download-base-url': { type: 'string' },
        'notes-file': { type: 'string' },
        'key-env': { type: 'string', default: 'MYGO_UPDATER_PRIVATE_KEY' },
      },
    });
    const privKey = process.env[values['key-env']];
    if (!privKey) {
      throw Error(`缺少签名私钥环境变量：${values['key-env']}`);
    }
    const notes = values['notes-file'] ? await readFile(resolve(values['notes-file']), 'utf8') : '';
    const result = await packageAndSignUpdate({
      target: values.target,
      version: values.version,
      inputPath: values.input,
      outputDir: values['output-dir'],
      downloadBaseUrl: values['download-base-url'],
      privateKeyBase64: privKey,
      notes,
    });
    process.stdout.write(`${result.manifestPath}\n${result.archivePath}\n`);
    return;
  }

  if (command === 'verify') {
    const { values } = parseArgs({
      args: rest,
      options: {
        manifest: { type: 'string' },
        archive: { type: 'string' },
        'pub-file': { type: 'string' },
        'pub-key': { type: 'string' },
      },
    });
    const publicKeyBase64 = values['pub-key']
      ?? (values['pub-file'] ? (await readFile(resolve(values['pub-file']), 'utf8')).trim() : '');
    const manifest = await verifyUpdateManifest({
      manifestPath: values.manifest,
      archivePath: values.archive,
      publicKeyBase64,
    });
    process.stdout.write(`Verified ${manifest.url} (v${manifest.version}, ${manifest.size} bytes)\n`);
    return;
  }

  if (command === 'inject-notes') {
    const { values } = parseArgs({
      args: rest,
      options: {
        dir: { type: 'string' },
        'notes-file': { type: 'string' },
      },
    });
    const notes = await readFile(resolve(values['notes-file']), 'utf8');
    const updated = await injectReleaseNotes({ dir: values.dir, notes });
    process.stdout.write(`Updated ${updated.length} manifest(s)\n`);
    return;
  }

  throw Error(`未知子命令：${command}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
