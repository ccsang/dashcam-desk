import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { MediaIndex } from '../storage/media-index.ts';
import { archiveLocation, caseArchiveStorageRoot } from '../history/archive.ts';
import { parseTelemetry } from '../telemetry/local.ts';
import {
  buildStatistics,
  type StorageStatistics,
  type UsageSample,
} from './model.ts';

export async function readStatisticsUsage(
  root = resolve(process.env.LOCAL_TELEMETRY_ROOT ?? '.data/telemetry'),
) {
  const samples: UsageSample[] = [];
  let warnings = 0;
  let excluded = new Set<string>();
  try {
    const value: unknown = JSON.parse(
      await readFile(join(root, 'excluded-sessions.json'), 'utf8'),
    );
    if (!Array.isArray(value) || value.some((s) => typeof s !== 'string'))
      throw new Error();
    excluded = new Set(value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warnings++;
  }
  let names: string[];
  try {
    names = (await readdir(root))
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warnings++;
    return { samples, warnings };
  }
  let lines = 0;
  for (const name of names) {
    try {
      const path = join(root, name);
      const info = await lstat(path);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size > 32 * 1024 * 1024
      ) {
        warnings++;
        continue;
      }
      const stream = createReadStream(path, { encoding: 'utf8' });
      const reader = createInterface({ input: stream, crlfDelay: Infinity });
      try {
        for await (const line of reader) {
          if (++lines > 1_000_000) {
            warnings++;
            return { samples, warnings };
          }
          if (!line) continue;
          try {
            if (line.length > 8192) throw new Error();
            const value = JSON.parse(line) as Record<string, unknown>;
            if (excluded.has(String(value.sessionId))) continue;
            const event = parseTelemetry(value);
            if (
              typeof value.receivedAt !== 'string' ||
              !Number.isFinite(Date.parse(value.receivedAt))
            )
              throw new Error();
            samples.push({
              ...event,
              name: String(event.name),
              eventId: String(event.eventId),
              sessionId: String(event.sessionId),
              receivedAt: value.receivedAt,
              durationMs: event.durationMs as number | undefined,
            });
          } catch {
            warnings++;
          }
        }
      } finally {
        reader.close();
        stream.destroy();
      }
    } catch {
      warnings++;
    }
  }
  return { samples, warnings };
}

/** File-size inventory only: never decodes, hashes, removes or follows links. */
export async function measureStatisticsStorage(
  index: MediaIndex,
): Promise<StorageStatistics> {
  const categories: StorageStatistics['categories'] = [
    { key: 'exports', label: '导出材料', bytes: 0, files: 0 },
    { key: 'archives', label: '创作归档', bytes: 0, files: 0 },
    { key: 'receipts', label: '提交回执', bytes: 0, files: 0 },
    { key: 'cache', label: '识别与预览缓存', bytes: 0, files: 0 },
  ];
  const seen = new Set<string>();
  let visited = 0,
    skipped = 0,
    missingExports = 0;
  async function walk(
    path: string,
    category: (typeof categories)[number],
    depth = 0,
  ): Promise<number> {
    if (++visited > 200_000 || depth > 20) {
      skipped++;
      return 0;
    }
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || (await realpath(path)) !== resolve(path)) {
        skipped++;
        return 0;
      }
      const identity = `${info.dev}:${info.ino}`;
      if (seen.has(identity)) return 0;
      seen.add(identity);
      if (info.isFile()) {
        category.bytes += info.size;
        category.files++;
        return info.size;
      }
      if (!info.isDirectory()) return 0;
      let bytes = 0;
      for (const name of await readdir(path))
        bytes += await walk(join(path, name), category, depth + 1);
      return bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skipped++;
      return 0;
    }
  }
  const records = new Map(index.statisticsRecords().map((r) => [r.caseId, r]));
  const cases: StorageStatistics['cases'] = [];
  for (const source of index.statisticsStorageSources()) {
    let bytes = 0;
    for (const item of source.exports) {
      try {
        const directory = resolve(item.path);
        if (
          (await realpath(directory)) !== directory ||
          !(await lstat(directory)).isDirectory()
        )
          throw new Error();
        const metadataPath = join(directory, 'metadata.json');
        const info = await lstat(metadataPath);
        if (
          !info.isFile() ||
          info.isSymbolicLink() ||
          info.size > 2 * 1024 * 1024
        )
          throw new Error();
        const metadata = JSON.parse(await readFile(metadataPath, 'utf8')) as {
          caseId?: string;
        };
        if (metadata.caseId !== item.exportId) throw new Error();
        bytes += await walk(directory, categories[0]);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          missingExports++;
        else skipped++;
      }
    }
    if (bytes)
      cases.push({
        caseId: source.caseId,
        plate: records.get(source.caseId)?.plate || '未记录车牌',
        bytes,
        approved: records.get(source.caseId)?.result === 'approved',
      });
  }
  const base = dirname(index.databasePath);
  if (!index.getPreference('archiveDirectory')) await walk(caseArchiveStorageRoot(index), categories[1]);
  for (const item of index.archiveExportIds()) {
    await walk(archiveLocation(index, item.caseId, item.exportId), categories[1]);
  }
  await walk(join(base, 'submissions'), categories[2]);
  for (const path of new Set(
    [
      resolve('.data/cache'),
      join(base, '.history-previews'),
      process.env.LOCAL_MEDIA_CACHE_DIR,
      process.env.LOCAL_OCR_CACHE_DIR,
    ].filter((p): p is string => Boolean(p)),
  ))
    await walk(resolve(path), categories[3]);
  return {
    measuredAt: new Date().toISOString(),
    categories,
    totalBytes: categories.reduce((sum, c) => sum + c.bytes, 0),
    skipped,
    missingExports,
    cases: cases.sort((a, b) => b.bytes - a.bytes),
  };
}

export function statisticsService(index: MediaIndex) {
  // Deduplicate concurrent refreshes; separate disk inventory from instant report counts.
  const reports = new Map<string, ReturnType<typeof report>>();
  let storage: {
    at: number;
    pending: boolean;
    promise: ReturnType<typeof measureStatisticsStorage>;
  } | null = null;
  async function report(month: string) {
    const usage = await readStatisticsUsage();
    return buildStatistics(
      index.statisticsRecords(),
      month,
      usage.samples,
      index.listAutomaticSubmissions(),
      usage.warnings,
    );
  }
  return {
    report(month: string) {
      const cached = reports.get(month);
      if (cached) return cached;
      const promise = report(month).finally(() => reports.delete(month));
      reports.set(month, promise);
      return promise;
    },
    storage(refresh = false) {
      if (
        storage &&
        (storage.pending || (!refresh && Date.now() - storage.at < 60_000))
      )
        return storage.promise;
      const item = {
        at: Date.now(),
        pending: true,
        promise: measureStatisticsStorage(index)
          .then((value) => {
            item.pending = false;
            return value;
          })
          .catch((error) => {
            if (storage === item) storage = null;
            throw error;
          }),
      };
      storage = item;
      return storage.promise;
    },
  };
}
