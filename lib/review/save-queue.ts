import type { ReviewDraft, ReviewRecord } from './document.ts';

/** Serializes writes with revision checks and coalesces edits made during a request. */
export class ReviewSaveQueue {
  revision: number;
  private pending: ReviewDraft | null = null;
  private running: Promise<boolean> | null = null;
  private runningDraft: ReviewDraft | null = null;
  private savedDraft: ReviewDraft | null;
  private savedJson: string;
  private readonly write: (revision: number, draft: ReviewDraft) => Promise<ReviewRecord>;
  private readonly onSaved: (record: ReviewRecord) => void;
  private readonly onError: (message: string) => void;
  error: string | null = null;
  constructor(
    revision: number,
    initial: ReviewDraft | null,
    write: (revision: number, draft: ReviewDraft) => Promise<ReviewRecord>,
    onSaved: (record: ReviewRecord) => void,
    onError: (message: string) => void,
  ) {
    this.revision = revision;
    this.write = write;
    this.onSaved = onSaved;
    this.onError = onError;
    this.savedDraft = initial ? structuredClone(initial) : null;
    this.savedJson = this.savedDraft ? JSON.stringify(this.savedDraft) : '';
  }

  get isPending(): boolean { return this.pending !== null || this.running !== null; }

  /** The latest local value, including an edit currently being written. */
  get latestDraft(): ReviewDraft | null {
    const draft = this.pending ?? this.runningDraft ?? this.savedDraft;
    return draft ? structuredClone(draft) : null;
  }

  /** The last value confirmed by the local service. */
  get persistedDraft(): ReviewDraft | null {
    return this.savedDraft ? structuredClone(this.savedDraft) : null;
  }

  private nextRevision(record: ReviewRecord): number {
    // A successful write must advance the optimistic-concurrency token. If a
    // malformed response is accepted here, the next retry would submit an
    // obsolete token and could turn a committed edit into a false conflict.
    if (!record || !Number.isSafeInteger(record.revision) || record.revision <= this.revision) {
      throw new Error('保存服务返回了无效的复核版本。');
    }
    return record.revision;
  }

  enqueue(draft: ReviewDraft): void {
    if (JSON.stringify(draft) === this.savedJson && !this.running && !this.pending) return;
    this.pending = structuredClone(draft);
    if (!this.running && !this.error) void this.flush();
  }

  flush(): Promise<boolean> {
    if (this.running) return this.running.then(ok => ok && this.pending ? this.flush() : ok);
    this.error = null;
    this.running = this.drain().finally(() => {
      this.running = null;
      if (this.pending && !this.error) void this.flush();
    });
    return this.running;
  }

  private async drain(): Promise<boolean> {
    while (this.pending) {
      const draft = this.pending;
      this.pending = null;
      if (JSON.stringify(draft) === this.savedJson) continue;
      this.runningDraft = draft;
      try {
        const record = await this.write(this.revision, draft);
        this.revision = this.nextRevision(record);
        this.savedDraft = structuredClone(draft);
        this.savedJson = JSON.stringify(this.savedDraft);
        // Persistence has already succeeded.  A UI observer must not turn a
        // committed revision into a retryable failure (which would submit the
        // same draft with an obsolete expected revision and surface a false
        // conflict).
        try { this.onSaved(record); } catch { /* UI refresh failures are non-fatal. */ }
      } catch (error) {
        // Retain the most recent edit for explicit retry; do not report it saved.
        this.pending ??= draft;
        this.error = error instanceof Error ? error.message : '保存失败。';
        try { this.onError(this.error); } catch { /* UI error reporting is non-fatal. */ }
        return false;
      } finally {
        this.runningDraft = null;
      }
    }
    return true;
  }
}
