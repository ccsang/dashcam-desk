import { randomUUID } from 'node:crypto';
import type { MediaIndex } from '../storage/media-index.ts';
import type { SubmissionArchive } from '../submission/types.ts';
import type { UsageIdentity } from '../telemetry/schema.ts';
import { activeExport, contentFingerprint } from './lifecycle-server.ts';
import {
  archiveBatchRevision,
  archiveProgressDismissalsKey,
  type ArchiveProgressDismissals,
} from './archive-progress.ts';
import {
  archiveCaseExport,
  cleanupArchivedExport,
  withArchiveOperation,
} from './archive.ts';

export interface ManualArchiveTarget {
  caseId: string;
  exportId: string;
  fingerprint?: string;
}
export interface ManualArchivePreview extends ManualArchiveTarget {
  fingerprint: string;
  plate: string;
  eventTime: string;
}
export interface ManualArchiveJob extends ManualArchivePreview {
  id: string;
  batchId: string;
  createdAt: string;
  updatedAt: string;
  usage?: UsageIdentity;
  /** Legacy jobs begin at zero; each transition advances even when the clock is unchanged. */
  revision?: number;
  archive: SubmissionArchive;
}
type Work = (
  job: ManualArchiveJob,
  signal: AbortSignal,
  progress: (message: string) => void,
) => Promise<{ deletedBytes: number; retained: string[]; recoveredReport?: boolean }>;

/** Local-only jobs: never create receipts, touch audit state, log in or call the platform. */
export class ManualArchiveQueue {
  private stopped = false;
  private controller = new AbortController();
  private running: Promise<void> | null = null;
  private index: MediaIndex;
  private work: Work;
  private readonly onTransition?: (job: ManualArchiveJob, previous?: ManualArchiveJob) => void;
  constructor(index: MediaIndex, work?: Work, onTransition?: (job: ManualArchiveJob, previous?: ManualArchiveJob) => void) {
    this.index = index;
    this.onTransition = onTransition;
    this.work =
      work ??
      ((job, signal, progress) =>
        withArchiveOperation(index, job.caseId, job.exportId, async () => {
          signal.throwIfAborted();
          this.assertCurrent(job);
          progress('正在保存并校验归档材料');
          const saved = await archiveCaseExport(
            index,
            job.caseId,
            job.exportId,
            { materialOnly: true, signal },
          );
          if (saved.status !== 'ready')
            throw Error(
              `材料缺失：${saved.missing.map((path) => path.split('/').at(-1)).join('、')}；原导出已保留。`,
            );
          signal.throwIfAborted();
          this.assertCurrent(job);
          progress('归档已校验，正在清理导出副本');
          const result = await cleanupArchivedExport(index, job.caseId, job.exportId, {
            manualConfirmed: true,
            expectedFingerprint: job.fingerprint,
            signal,
          });
          return {
            ...result,
            recoveredReport: saved.manifest?.files.some((file) => file.restoredFrom?.method === 'export-metadata-v1'),
          };
        }));
    for (const job of this.list())
      if (job.archive.state === 'archiving')
        this.update(job, {
          state: 'queued',
          message: '继续上次未完成的手动归档',
        });
    queueMicrotask(() => void this.drain());
  }
  list() {
    return this.index.listManualArchiveJobs();
  }
  progressDismissals(): ArchiveProgressDismissals {
    try {
      const value: unknown = JSON.parse(
        this.index.getPreference(archiveProgressDismissalsKey) ?? '{}',
      );
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
      const batches = new Set(this.list().map((job) => job.batchId));
      return Object.fromEntries(
        Object.entries(value).filter(
          ([batchId, revision]) =>
            batches.has(batchId) && typeof revision === 'string',
        ),
      );
    } catch {
      return {};
    }
  }
  dismissProgress(
    batchId: unknown,
    revision: unknown,
  ): ArchiveProgressDismissals {
    if (this.stopped) throw Error('归档服务已停止。');
    if (typeof batchId !== 'string' || typeof revision !== 'string')
      throw Error('归档进度参数无效。');
    const batch = this.list().filter((job) => job.batchId === batchId);
    if (!batch.length) throw Error('归档批次不存在。');
    if (
      batch.some((job) => ['queued', 'archiving'].includes(job.archive.state))
    )
      throw Error('归档仍在进行，请结束后再关闭提示。');
    if (archiveBatchRevision(batch) !== revision)
      throw Error('归档进度已更新，请刷新后再关闭提示。');
    const dismissed = { ...this.progressDismissals(), [batchId]: revision };
    this.index.setPreference(
      archiveProgressDismissalsKey,
      JSON.stringify(dismissed),
    );
    return dismissed;
  }
  stop() {
    this.stopped = true;
    this.controller.abort();
  }
  private snapshot(target: ManualArchiveTarget): ManualArchivePreview {
    if (
      !target ||
      typeof target.caseId !== 'string' ||
      typeof target.exportId !== 'string'
    )
      throw Error('请选择已导出的案件。');
    const row = this.index.getHistoryCase(target.caseId),
      draft = row?.review?.draft;
    if (!draft || activeExport(draft, row!.exports)?.caseId !== target.exportId)
      throw Error(
        `${draft?.fields.plate || '案件'}：导出版本已变化或没有可归档材料，请重新导出后再归档。`,
      );
    if (
      this.index
        .listExportJobs()
        .some((job) => job.caseId === target.caseId && job.running)
    )
      throw Error('案件正在导出，请完成后再归档。');
    if (
      this.index
        .listAutomaticSubmissions()
        .some(
          (job) =>
            job.caseId === target.caseId &&
            !['succeeded', 'failed', 'cancelled'].includes(job.state),
        )
    )
      throw Error('案件正在提交或同步，请等待任务结束后归档。');
    const fingerprint = contentFingerprint(draft);
    if (target.fingerprint !== undefined && target.fingerprint !== fingerprint)
      throw Error('案件内容已变化，请重新确认归档版本。');
    return {
      ...target,
      fingerprint,
      plate: draft.fields.plate || '未填写车牌',
      eventTime: row!.eventTime || draft.eventTime,
    };
  }
  private assertCurrent(job: ManualArchiveJob) {
    this.snapshot(job);
  }
  preview(targets: ManualArchiveTarget[]) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 200)
      throw Error('每次请选择 1–200 个已导出的案件。');
    const seen = new Set<string>();
    return targets
      .map((target) => this.snapshot(target))
      .filter((target) => {
        const key = JSON.stringify([target.caseId, target.exportId]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }
  enqueue(targets: ManualArchiveTarget[], confirmed: boolean, usage?: UsageIdentity) {
    if (this.stopped) throw Error('归档服务已停止。');
    if (confirmed !== true) throw Error('请确认归档并清理所选案件。');
    if (
      !Array.isArray(targets) ||
      targets.some((target) => typeof target?.fingerprint !== 'string')
    )
      throw Error('请先预览并确认归档版本。');
    const preview = this.preview(targets),
      existing = this.list(),
      batchId = randomUUID(),
      now = new Date().toISOString();
    const jobs = preview.map((target) => {
      const previous = existing
        .toReversed()
        .find(
          (job) =>
            job.caseId === target.caseId &&
            job.exportId === target.exportId &&
            job.fingerprint === target.fingerprint,
        );
      if (
        previous?.archive.state === 'deleted' ||
        this.index
          .listAutomaticSubmissions()
          .some(
            (job) =>
              job.caseId === target.caseId &&
              job.exportId === target.exportId &&
              job.archive?.state === 'deleted',
          )
      )
        throw Error('归档材料已清理，请重新导出后再归档。');
      if (
        previous &&
        ['queued', 'archiving', 'succeeded'].includes(previous.archive.state)
      )
        return previous;
      return {
        ...target,
        id: randomUUID(),
        batchId,
        createdAt: now,
        updatedAt: now,
        usage,
        revision: 0,
        archive: {
          trigger: 'manual' as const,
          state: 'queued' as const,
          message: '等待手动归档',
        },
      };
    });
    const created = jobs.filter((job) => !existing.some((item) => item.id === job.id));
    this.index.saveManualArchiveJobs(created);
    for (const job of created) this.observeTransition(job);
    queueMicrotask(() => void this.drain());
    return jobs;
  }
  action(id: string, action: string) {
    if (this.stopped) throw Error('归档服务已停止。');
    const job = this.list().find((item) => item.id === id);
    if (!job) throw Error('归档任务不存在。');
    if (action === 'cancel' && job.archive.state === 'queued')
      return this.update(job, {
        state: 'skipped',
        message: '已取消手动归档，原导出保留',
      });
    if (action !== 'retry' || job.archive.state !== 'failed')
      throw Error('该任务当前不能重试或取消。');
    this.assertCurrent(job);
    const updated = this.update(job, {
      state: 'queued',
      message: '等待重试归档',
    });
    queueMicrotask(() => void this.drain());
    return updated;
  }
  private observeTransition(job: ManualArchiveJob, previous?: ManualArchiveJob) {
    if (previous?.archive.state === job.archive.state) return;
    try { this.onTransition?.(job,previous); } catch { /* Telemetry is optional. */ }
  }
  private update(job: ManualArchiveJob, patch: Partial<SubmissionArchive>) {
    const updated = {
      ...job,
      revision: (job.revision ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      archive: { ...job.archive, ...patch },
    };
    if (!this.stopped) {
      this.index.saveManualArchiveJobs([updated]);
      this.observeTransition(updated,job);
    }
    return updated;
  }
  drain(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }
  private async run() {
    while (!this.stopped) {
      let job = this.list().find((item) => item.archive.state === 'queued');
      if (!job) return;
      job = this.update(job, { state: 'archiving', message: '正在准备归档' });
      try {
        this.assertCurrent(job);
        const result = await this.work(
          job,
          this.controller.signal,
          (message) => {
            job = this.update(job!, { message });
          },
        );
        if (this.stopped) return;
        const { recoveredReport, ...summary } = result;
        this.update(job, {
          ...summary,
          state: 'succeeded',
          message: `已归档并清理${recoveredReport ? ' · 已补齐旧版举报信息' : ''} · 移除 ${(result.deletedBytes / 1_000_000).toFixed(1)} MB 导出副本${result.retained.length ? ` · ${result.retained.length} 个修改或源文件保留` : ''}`,
        });
      } catch (error) {
        if (this.stopped) return;
        this.update(job, {
          state: 'failed',
          message:
            error instanceof Error
              ? error.message
              : '归档未完成，原导出保留，可重试',
        });
      }
    }
  }
}
