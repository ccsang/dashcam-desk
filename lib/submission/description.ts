import type { ReviewFields } from '../review/document.ts';
import type { PlatformViolationType } from './catalog.ts';

export const MAX_SUBMISSION_DESCRIPTION_LENGTH = 1000;

export function defaultSubmissionDescription(
  fields: Pick<ReviewFields, 'violationCode' | 'violationType'>,
): string {
  return [fields.violationCode, fields.violationType].filter(Boolean).join(' ');
}

export function submissionDescription(
  fields: Pick<ReviewFields, 'violationCode' | 'violationType'>,
  type: PlatformViolationType,
  override?: unknown,
): string {
  if (override !== undefined && typeof override !== 'string')
    throw Error('提交说明必须是文字。');
  const description = typeof override === 'string' ? override.trim() : '';
  if (description.length > MAX_SUBMISSION_DESCRIPTION_LENGTH)
    throw Error(`提交说明不能超过 ${MAX_SUBMISSION_DESCRIPTION_LENGTH} 字。`);
  if (description && type !== 99)
    throw Error('仅“其他”举报类别支持编辑提交说明。');
  return description || defaultSubmissionDescription(fields);
}

export function parseDescriptionOverrides(
  value: unknown,
): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('提交说明格式无效。');
  return value as Record<string, unknown>;
}
