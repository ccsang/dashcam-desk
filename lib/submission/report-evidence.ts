import { createHash } from 'node:crypto';
import type { ReportEvidenceIdentity } from './types.ts';

const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeMediaIdentifier(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 8192 || hasControlChar(trimmed)) return;
  if (SCHEME_PATTERN.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      // Keep every URL component: stripping a query could merge different objects.
      return url.href;
    } catch {
      return;
    }
  }
  // Relative path or object-storage key returned by upload/detail APIs (e.g. /obs/.../file.mp4).
  if (/\s/u.test(trimmed) || !/[/.]/u.test(trimmed)) return;
  return trimmed;
}

function identifiers(value: unknown): string[] | undefined {
  const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null;
  if (!list || !list.length || list.length > 10) return;
  const hashes: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') return;
    const normalized = normalizeMediaIdentifier(item);
    if (!normalized) return;
    hashes.push(createHash('sha256').update(normalized).digest('hex'));
  }
  return hashes.sort();
}

export function reportEvidenceIdentity(body: Record<string, unknown>): ReportEvidenceIdentity | undefined {
  const images = identifiers(body.img_url_list ?? body.img_list);
  const videos = identifiers(body.video_url_list ?? body.video_url);
  if (images && videos) return { version: 1, images, videos };
}

export function sameReportEvidence(row: Record<string, unknown>, expected?: ReportEvidenceIdentity): boolean {
  const actual = reportEvidenceIdentity(row);
  return Boolean(expected?.version === 1 && actual &&
    JSON.stringify(actual.images) === JSON.stringify(expected.images) &&
    JSON.stringify(actual.videos) === JSON.stringify(expected.videos));
}
