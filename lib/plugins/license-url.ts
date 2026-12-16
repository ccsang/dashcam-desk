/**
 * Resolves the browser-facing HTTPS license application URL for a controlled plugin.
 *
 * - Preserves publisher-declared `licenseUrl` verbatim so third-party / custom plugins
 *   always route users through their own authorization portal or payment flow.
 * - Maps legacy `/v1/applications` API URLs to the web portal `/apply?plugin=<id>`.
 * - Falls back to the plugin's own catalog source origin when `licenseUrl` is omitted.
 * - Rejects non-HTTPS schemes, embedded credentials, and control characters.
 */
export function resolveLicenseApplyUrl(
  pluginId: string,
  licenseUrl?: string,
  sourceUrl?: string,
): string | undefined {
  const safeParseHttps = (raw?: string): URL | null => {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.length > 2048) return null;
    for (let i = 0; i < trimmed.length; i += 1) {
      const code = trimmed.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) return null;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const declared = safeParseHttps(licenseUrl);
  if (declared) {
    if (declared.pathname === '/v1/applications') {
      return `${declared.origin}/apply?plugin=${encodeURIComponent(pluginId)}`;
    }
    return declared.toString();
  }

  const source = safeParseHttps(sourceUrl);
  if (source && !source.hostname.endsWith('.invalid')) {
    return `${source.origin}/apply?plugin=${encodeURIComponent(pluginId)}`;
  }

  return undefined;
}
