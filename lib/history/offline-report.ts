import { lstat, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  caseSummaryFromMetadata,
  type OfflineReportMaterials,
} from '../export/case-summary.ts';
import type { MediaIndex } from '../storage/media-index.ts';
import { activeExport } from './lifecycle-server.ts';
import { openExportMetadata } from './preview.ts';
import { caseHistorySummary } from './store.ts';

interface ReportExportMetadata {
  caseId?: unknown;
  event?: { eventSourceVideoId?: string };
  source?: { files?: ReportSourceVideo[] };
}

interface ReportSourceVideo {
  id?: string;
  file?: string;
  sizeBytes?: number;
}

const originalFilename = /^original(?:_\d+)?\.(?:mp4|mov)$/iu;

export async function readOfflineReport(
  index: MediaIndex,
  caseId: string,
): Promise<Omit<OfflineReportMaterials, 'reporter'> | null> {
  const row = index.getHistoryCase(caseId);
  if (!row?.offlineReferral) return null;
  const draft = row.review?.draft;
  const currentExport = draft && activeExport(draft, row.exports);
  const latest = currentExport ?? row.exports.at(-1);
  const metadata = (
    latest
      ? await openExportMetadata(index, caseId, latest.caseId).catch(() => null)
      : null
  ) as ReportExportMetadata | null;
  const validVersion =
    metadata?.caseId === undefined || metadata.caseId === latest?.caseId;
  const exportedSnapshot = validVersion
    ? caseSummaryFromMetadata(metadata)
    : null;
  const exported = validVersion
    ? exportedSnapshot?.eventTime
      ? latest
      : currentExport
    : undefined;
  const summary = caseHistorySummary(row);
  const snapshot = exportedSnapshot?.eventTime
    ? exportedSnapshot
    : {
        eventTime:
          exported?.evidenceEventTime ??
          row.eventTime ??
          row.originalPhotoTime ??
          '',
        plate: summary.plate,
        road: summary.road,
        nearbyIntersection: summary.nearbyIntersection,
        violationType: summary.violationType,
        ...draft?.fields,
        upload: { file: '' },
      };
  let originalVideo: string | undefined;
  let exportFolder: string | undefined;
  if (exported && index.hasKnownExportPath(exported.casePath)) {
    const root = resolve(exported.casePath);
    if ((await realpath(root).catch(() => null)) === root) {
      exportFolder = root;
      const sources = metadata?.source?.files;
      const files: ReportSourceVideo[] = Array.isArray(sources)
        ? sources
        : (await readdir(root).catch(() => []))
            .filter((file) => originalFilename.test(file))
            .map((file) => ({ file }));
      const eventSource = metadata?.event?.eventSourceVideoId;
      const video =
        (eventSource
          ? files.find((file) => file?.id === eventSource)
          : undefined) ??
        files.find(
          (video) =>
            typeof video?.file === 'string' &&
            /^original\.(?:mp4|mov)$/iu.test(video.file),
        ) ??
        (files.length === 1 ? files[0] : undefined);
      if (
        typeof video?.file === 'string' &&
        originalFilename.test(video.file)
      ) {
        const info = await lstat(resolve(root, video.file)).catch(() => null);
        if (
          info?.isFile() &&
          info.size > 0 &&
          (video.sizeBytes === undefined || info.size === video.sizeBytes)
        )
          originalVideo = video.file;
      }
    }
  }
  return {
    snapshot,
    originalVideo,
    exportFolder,
    ...(exported && exported !== currentExport ? { needsReexport: true } : {}),
  };
}
