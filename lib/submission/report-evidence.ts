import { createHash } from 'node:crypto';
import type { ReportEvidenceIdentity } from './types.ts';

function identifiers(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 10) return;
  const hashes: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 8192) return;
    try {
      const url = new URL(item.trim());
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      // Keep every URL component: stripping a query could merge different objects.
      hashes.push(createHash('sha256').update(url.href).digest('hex'));
    } catch { return; }
  }
  return hashes.sort();
}

export function reportEvidenceIdentity(body: Record<string, unknown>): ReportEvidenceIdentity | undefined {
  const images = identifiers(body.img_url_list ?? body.img_list);
  const videos = identifiers(body.video_url_list);
  if (images && videos) return { version: 1, images, videos };
}

export function sameReportEvidence(row: Record<string, unknown>, expected?: ReportEvidenceIdentity): boolean {
  const actual = reportEvidenceIdentity(row);
  return Boolean(expected?.version === 1 && actual &&
    JSON.stringify(actual.images) === JSON.stringify(expected.images) &&
    JSON.stringify(actual.videos) === JSON.stringify(expected.videos));
}
