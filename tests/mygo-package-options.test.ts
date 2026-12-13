import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBundleVersion, resolveSigningMode } from '../desktop/mygo/package-options.mjs';

test('resolveSigningMode enforces certificate for production unless --allow-adhoc is passed without identity', () => {
  assert.throws(
    () => resolveSigningMode({ production: true, allowAdhoc: false, requestedIdentity: '' }),
    /ACCIDANT_MYGO_SIGN_IDENTITY/u,
  );
  assert.throws(
    () => resolveSigningMode({ production: true, allowAdhoc: false, requestedIdentity: '-' }),
    /ACCIDANT_MYGO_SIGN_IDENTITY/u,
  );

  assert.deepEqual(
    resolveSigningMode({ production: true, allowAdhoc: true, requestedIdentity: '' }),
    { requireCertificate: false, requested: '-' },
  );
  assert.deepEqual(
    resolveSigningMode({ production: true, allowAdhoc: true, requestedIdentity: ' - ' }),
    { requireCertificate: false, requested: '-' },
  );

  // Explicit identity remains mandatory even if --allow-adhoc is set.
  assert.deepEqual(
    resolveSigningMode({
      production: true,
      allowAdhoc: true,
      requestedIdentity: 'Developer ID Application: Example',
    }),
    { requireCertificate: true, requested: 'Developer ID Application: Example' },
  );

  assert.deepEqual(
    resolveSigningMode({ production: false, allowAdhoc: false, requestedIdentity: '' }),
    { requireCertificate: false, requested: '' },
  );
});

test('resolveBundleVersion resolves semver and prerelease versions and rejects invalid inputs', () => {
  assert.deepEqual(resolveBundleVersion('0.2.0', undefined), {
    shortVersion: '0.2.0',
    bundleVersion: '0.2.0',
  });
  assert.deepEqual(resolveBundleVersion('0.2.0', ' 0.3.0-beta.1 '), {
    shortVersion: '0.3.0-beta.1',
    bundleVersion: '0.3.0',
  });

  for (const invalid of ['v0.2.0', 'abc', '0.2.0;rm', '']) {
    if (invalid === '') continue;
    assert.throws(() => resolveBundleVersion('0.2.0', invalid), /版本无效/u);
  }
  assert.throws(() => resolveBundleVersion('', ''), /版本无效/u);
});
