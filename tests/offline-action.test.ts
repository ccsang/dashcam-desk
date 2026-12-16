import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveOfflineFooterAction } from '../lib/review/offline-action.ts';

void test('resolveOfflineFooterAction: exporting state takes top priority', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: true,
      reviewStatus: 'confirmed',
      savePending: false,
      readinessCount: 0,
      isExporting: true,
    }),
    { kind: 'exporting' },
  );
});

void test('resolveOfflineFooterAction: missing required fields prompt fix_readiness', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: false,
      reviewStatus: 'unreviewed',
      savePending: false,
      readinessCount: 2,
      isExporting: false,
    }),
    { kind: 'fix_readiness', label: '补齐 2 项信息' },
  );
});

void test('resolveOfflineFooterAction: prompts export before any export exists', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: false,
      hasCurrentExport: false,
      reviewStatus: 'unreviewed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'export_offline', label: '导出线下材料' },
  );
});

void test('resolveOfflineFooterAction: switches automatically to 线下举报 when current export matches draft', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: true,
      reviewStatus: 'confirmed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'open_offline_report', label: '线下举报', variant: 'default' },
  );
});

void test('resolveOfflineFooterAction: prompts re-export when draft changed after export or save is still pending', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: false,
      reviewStatus: 'unreviewed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'reexport_offline', label: '重新导出线下材料' },
  );

  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: true,
      reviewStatus: 'unreviewed',
      savePending: true,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'reexport_offline', label: '重新导出线下材料' },
  );

  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: null,
      reviewStatus: 'unreviewed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'reexport_offline', label: '重新导出线下材料' },
  );
});

void test('resolveOfflineFooterAction: returns to 线下举报 if edited back to match exported fingerprint', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_pending',
      hasExport: true,
      hasCurrentExport: true,
      reviewStatus: 'unreviewed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    { kind: 'open_offline_report', label: '线下举报', variant: 'default' },
  );
});

void test('resolveOfflineFooterAction: shows 查看线下举报 outline button once reported', () => {
  assert.deepEqual(
    resolveOfflineFooterAction({
      caseState: 'offline_reported',
      hasExport: true,
      hasCurrentExport: true,
      reviewStatus: 'confirmed',
      savePending: false,
      readinessCount: 0,
      isExporting: false,
    }),
    {
      kind: 'open_offline_report',
      label: '查看线下举报',
      variant: 'outline',
    },
  );
});
