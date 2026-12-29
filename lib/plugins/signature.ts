import { createPublicKey, verify } from 'node:crypto';

export const OFFICIAL_PUBLISHER_KEY_ID = 'xxstudio-official-2026';

export const DEFAULT_TRUSTED_PUBLISHERS: Readonly<Record<string, string>> = Object.freeze({
  [OFFICIAL_PUBLISHER_KEY_ID]: [
    '-----BEGIN PUBLIC KEY-----',
    'MCowBQYDK2VwAyEABs9jywYBKbioOX+I2zzboRJ0FJw4x3hViEj6cSfiZpA=',
    '-----END PUBLIC KEY-----',
  ].join('\n'),
});

/** Only keys in this set are authorized to install and run `trusted-signed` native extensions. */
export const OFFICIAL_SIGNED_KEY_IDS: readonly string[] = Object.freeze([OFFICIAL_PUBLISHER_KEY_ID]);

export interface VerifiedLicensePayload {
  ver: 1;
  lid: string;
  pid: string;
  dev: string;
  iat: string;
  exp: string;
  kid: string;
}

function decodeBase64Url(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(text)) return null;
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    return Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

export function canonicalCatalogPayload(catalog: Record<string, unknown>): string {
  const {signature: _ignored, ...rest} = catalog;
  return `mygo-plugin-catalog-v1\n${canonicalJson(rest)}`;
}

export function canonicalPackagePayload(input: {id: string; version: string; contentHash: string}): string {
  return `mygo-plugin-package-v1\n${canonicalJson({
    contentHash: input.contentHash,
    id: input.id,
    version: input.version,
  })}`;
}

export function verifyEd25519Payload(
  payload: string,
  signatureBase64: string | undefined,
  keyId: string | undefined,
  trustedPublishers: Readonly<Record<string, string>> = DEFAULT_TRUSTED_PUBLISHERS,
  allowedKeyIds?: readonly string[],
): boolean {
  if (!signatureBase64 || !keyId || !/^[A-Za-z0-9+/]{86}==$/u.test(signatureBase64)) return false;
  if (allowedKeyIds && allowedKeyIds.length > 0 && !allowedKeyIds.includes(keyId)) return false;
  const spki = Object.hasOwn(trustedPublishers, keyId) ? trustedPublishers[keyId] : undefined;
  if (!spki) return false;
  try {
    const publicKey = createPublicKey(spki);
    return verify(null, Buffer.from(payload, 'utf8'), publicKey, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export function parseLicenseTokenPayload(
  token: string | undefined,
): VerifiedLicensePayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const payloadBytes = decodeBase64Url(parts[1]!);
  if (!payloadBytes) return null;
  let parsed: VerifiedLicensePayload;
  try {
    parsed = JSON.parse(payloadBytes.toString('utf8')) as VerifiedLicensePayload;
  } catch {
    return null;
  }
  if (
    parsed?.ver !== 1 ||
    typeof parsed.lid !== 'string' || !parsed.lid ||
    typeof parsed.pid !== 'string' || !parsed.pid ||
    typeof parsed.dev !== 'string' || !parsed.dev ||
    typeof parsed.kid !== 'string' || !parsed.kid ||
    typeof parsed.exp !== 'string'
  ) {
    return null;
  }
  const expMs = Date.parse(parsed.exp);
  if (!Number.isFinite(expMs)) return null;
  return parsed;
}

export function verifyLicenseToken(
  token: string | undefined,
  trustedPublishers: Readonly<Record<string, string>> = DEFAULT_TRUSTED_PUBLISHERS,
  expectedPluginId?: string,
  expectedDeviceHash?: string,
  nowOrOptions: number | { nowMs?: number; allowExpired?: boolean } = Date.now(),
): VerifiedLicensePayload | null {
  const nowMs = typeof nowOrOptions === 'number' ? nowOrOptions : (nowOrOptions?.nowMs ?? Date.now());
  const allowExpired = typeof nowOrOptions === 'object' && Boolean(nowOrOptions?.allowExpired);
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const sigBytes = decodeBase64Url(parts[2]!);
  if (!sigBytes || sigBytes.length !== 64) return null;
  const parsed = parseLicenseTokenPayload(token);
  if (!parsed) return null;
  if (expectedPluginId && parsed.pid !== expectedPluginId) return null;
  if (expectedDeviceHash && parsed.dev !== expectedDeviceHash) return null;
  const expMs = Date.parse(parsed.exp);
  if (!allowExpired && expMs <= nowMs) return null;
  const spki = Object.hasOwn(trustedPublishers, parsed.kid) ? trustedPublishers[parsed.kid] : undefined;
  if (!spki) return null;
  try {
    const publicKey = createPublicKey(spki);
    const ok = verify(null, Buffer.from(`v1.${parts[1]!}`, 'utf8'), publicKey, sigBytes);
    return ok ? parsed : null;
  } catch {
    return null;
  }
}
