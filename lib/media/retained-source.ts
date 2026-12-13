import { dirname, resolve } from 'node:path';

export interface RetainedReviewSource {
  caseId: string;
  exportId: string;
  generation: string;
  referencePhotoId: string;
  kind: 'original' | 'submitted';
  sha256: string;
}
export function retainedReviewSource(
  metadata: unknown,
): RetainedReviewSource | null {
  const source = (
    metadata as { retainedReviewSource?: RetainedReviewSource } | null
  )?.retainedReviewSource;
  return source &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(source.caseId) &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(source.generation) &&
    typeof source.exportId === 'string' &&
    typeof source.referencePhotoId === 'string' &&
    ['original', 'submitted'].includes(source.kind) &&
    /^[a-f0-9]{64}$/.test(source.sha256)
    ? source
    : null;
}
export function retainedReviewRoot(
  databasePath: string,
  caseId: string,
  generation: string,
): string {
  if (
    !/^[a-zA-Z0-9_-]{1,128}$/.test(caseId) ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(generation)
  )
    throw Error('本地选材来源标识无效。');
  return resolve(dirname(databasePath), 'review-sources', caseId, generation);
}
