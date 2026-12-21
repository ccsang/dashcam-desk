import type { PluginRef, PlatformTransport } from '../plugins/contracts.ts';
import type { SubmissionJob } from './types.ts';
import type { SubmissionTransportLease } from './queue.ts';
import {
  loginTransport,
  resolveSubmissionTransportTarget,
  type ExportTransportSnapshot,
  type SubmissionTransportRequest,
  type SubmissionTransportTarget,
  type TransportCandidate,
} from './transport-target.ts';

export interface TransportEntry {
  ref: PluginRef;
  capability: PlatformTransport;
}

export interface MaterialEntry {
  ref: PluginRef;
  capability: { deadlineMs?: number };
}

export interface TransportCaptureDeps {
  capture(): {
    transports: readonly TransportEntry[];
    materials: readonly MaterialEntry[];
    release(): void;
  };
  defaultMaterialId(): string | undefined;
  taskTransportId(jobId: string): string | undefined;
  exportSnapshot(caseId: string, exportId: string): ExportTransportSnapshot | 'unknown' | undefined;
  recordJob?(job: SubmissionJob, material: PluginRef | undefined, transport: PluginRef): void;
}

export function candidatesOf(entries: readonly TransportEntry[]): TransportCandidate[] {
  return entries.map((entry) => ({
    pluginId: entry.ref.id,
    materialId: entry.capability.materialId,
  }));
}

export function loginEntry<
  T extends { ref: { id: string }; capability: { materialId: string } },
>(entries: readonly T[], defaultMaterialId?: string): T | undefined {
  const chosen = loginTransport(
    entries.map((entry) => ({
      pluginId: entry.ref.id,
      materialId: entry.capability.materialId,
    })),
    defaultMaterialId,
  );
  return chosen ? entries.find((entry) => entry.ref.id === chosen.pluginId) : undefined;
}

export function localReadEntry<T extends TransportEntry>(
  entries: readonly T[],
  defaultMaterialId: string | undefined,
  expectedProvider?: string,
): { entry: T } | { error: 'unsupported' | 'switched' } {
  const entry = loginEntry(entries, defaultMaterialId);
  if (!entry) return { error: expectedProvider ? 'switched' : 'unsupported' };
  if (expectedProvider !== undefined && entry.ref.id !== expectedProvider) {
    return { error: 'switched' };
  }
  if (!entry.capability.readLocalToken) {
    return { error: 'unsupported' };
  }
  return { entry };
}

export function createTransportCapture(deps: TransportCaptureDeps): {
  target(request: SubmissionTransportRequest): SubmissionTransportTarget;
  capture(request?: SubmissionTransportRequest): SubmissionTransportLease | undefined;
} {
  function resolveInSnapshot(
    transports: readonly TransportEntry[],
    request: SubmissionTransportRequest,
  ): SubmissionTransportTarget {
    const boundTransportId =
      (request.reconciles ? deps.taskTransportId(request.reconciles) : undefined) ??
      (request.jobId ? deps.taskTransportId(request.jobId) : undefined);
    const exportSnapshot = boundTransportId
      ? undefined
      : deps.exportSnapshot(request.caseId, request.exportId);
    return resolveSubmissionTransportTarget({
      transports: candidatesOf(transports),
      defaultMaterialId: deps.defaultMaterialId(),
      targetMaterialId: request.materialId,
      boundTransportId,
      exportSnapshot,
    });
  }

  return {
    target(request) {
      const captured = deps.capture();
      try {
        return resolveInSnapshot(captured.transports, request);
      } finally {
        captured.release();
      }
    },
    capture(request) {
      const captured = deps.capture();
      const defaultMaterialId = deps.defaultMaterialId();
      const entry = request
        ? (() => {
            const resolved = resolveInSnapshot(captured.transports, request);
            return resolved.status === 'ready' && resolved.pluginId
              ? captured.transports.find((item) => item.ref.id === resolved.pluginId)
              : undefined;
          })()
        : loginEntry(captured.transports, defaultMaterialId);
      if (!entry) {
        captured.release();
        return undefined;
      }
      const material = captured.materials.find((item) => item.ref.id === entry.capability.materialId);
      return {
        adapter: entry.capability,
        deadlineMs: material?.capability.deadlineMs,
        pluginId: entry.ref.id,
        exclusive: captured.transports.length === 1,
        release: () => captured.release(),
        record(job) {
          deps.recordJob?.(job, material?.ref, entry.ref);
        },
      };
    },
  };
}
