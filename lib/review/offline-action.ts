import type { CaseState } from '../history/lifecycle';
import type { ReviewStatus } from './document';

export interface OfflineFooterActionInput {
  caseState: CaseState;
  hasExport: boolean;
  /** Whether the server reports an export whose contentFingerprint matches the current draft. */
  hasCurrentExport: boolean | null;
  reviewStatus: ReviewStatus;
  /** True while local draft edits are still saving or awaiting the matching state refresh. */
  savePending: boolean;
  readinessCount: number;
  isExporting: boolean;
}

export type OfflineFooterAction =
  | { kind: 'exporting' }
  | { kind: 'fix_readiness'; label: string }
  | { kind: 'export_offline'; label: '导出线下材料' }
  | { kind: 'reexport_offline'; label: '重新导出线下材料' }
  | {
      kind: 'open_offline_report';
      label: '线下举报' | '查看线下举报';
      variant: 'default' | 'outline';
    };

/**
 * Resolve the primary footer action when a case targets the offline traffic-police
 * feedback workflow (`offline_pending` / `offline_reported`).
 */
export function resolveOfflineFooterAction(
  input: OfflineFooterActionInput,
): OfflineFooterAction {
  if (input.isExporting) {
    return { kind: 'exporting' };
  }
  if (input.readinessCount > 0) {
    return {
      kind: 'fix_readiness',
      label: `补齐 ${input.readinessCount} 项信息`,
    };
  }
  if (!input.hasExport) {
    return { kind: 'export_offline', label: '导出线下材料' };
  }
  const needsReexport =
    input.hasCurrentExport === false ||
    (input.reviewStatus !== 'confirmed' &&
      (input.savePending || input.hasCurrentExport === null));
  if (needsReexport) {
    return { kind: 'reexport_offline', label: '重新导出线下材料' };
  }
  if (input.caseState === 'offline_reported') {
    return {
      kind: 'open_offline_report',
      label: '查看线下举报',
      variant: 'outline',
    };
  }
  return {
    kind: 'open_offline_report',
    label: '线下举报',
    variant: 'default',
  };
}
