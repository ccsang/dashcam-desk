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
