import { legacySource } from '../plugins/legacy.ts';
import { sourceFile } from '../plugins/source-policy.ts';
import type { SourceDevice } from '../plugins/contracts.ts';
import type { IndexedMediaFile } from '../storage/media-index.ts';
interface Timing {
  startTime: string;
  durationSeconds: number;
}
/** Include both immediate neighbors, then cover the evidence context window. */
export async function contextChain(
  main: IndexedMediaFile,
  timing: Timing,
  eventTime: string,
  files: readonly IndexedMediaFile[],
  verify: (file: IndexedMediaFile) => Promise<Timing>,
  fingerprint: (file: IndexedMediaFile) => string,
  source: Pick<SourceDevice, 'contextKey'> = legacySource,
) {
  const result = [
    { id: main.id, fingerprint: fingerprint(main), path: main.path, ...timing },
  ];
  const visited = new Set([main.id]);
  const event = Date.parse(eventTime);
  const groups = new Map<string, Promise<string>>();
  const group = (file: IndexedMediaFile) => {
    let result = groups.get(file.id);
    if (!result) {
      result = Promise.resolve().then(() => source.contextKey(sourceFile(file))).catch(() => file.id);
      groups.set(file.id, result);
    }
    return result;
  };
  const identity = await group(main);
  for (const side of [-1, 1]) {
    let edge = timing;
    for (let step = 0; step < 128; step++) {
      const boundary =
        Date.parse(edge.startTime) +
        (side === 1 ? edge.durationSeconds * 1000 : 0);
      if (step > 0 && (side === -1 ? boundary <= event - 60_000 : boundary > event + 30_000))
        break;
      const nearby = files.filter((file) => {
        const meta = file.metadata as {
          capturedAt?: string;
          durationMs?: number;
        } | null;
        return (
          !visited.has(file.id) &&
          file.kind === 'video' &&
          file.rootPath === main.rootPath &&
          meta?.capturedAt &&
          Number.isFinite(meta.durationMs) &&
          meta.durationMs! > 0 &&
          Math.abs(
            Date.parse(meta.capturedAt) +
              (side === -1 ? meta.durationMs! : 0) -
              boundary,
          ) <= 1000
        );
      });
      const groups = await Promise.all(nearby.map(group));
      const candidates = nearby.filter((_file, index) => groups[index] === identity);
      if (candidates.length !== 1) break;
      const file = candidates[0];
      try {
        const verified = await verify(file),
          start = Date.parse(verified.startTime),
          end = start + verified.durationSeconds * 1000;
        if (
          !Number.isFinite(start) ||
          !Number.isFinite(verified.durationSeconds) ||
          verified.durationSeconds <= 0 ||
          Math.abs((side === -1 ? end : start) - boundary) > 1000 ||
          (side === -1 ? start >= boundary : end <= boundary)
        )
          break;
        visited.add(file.id);
        result.push({
          id: file.id,
          fingerprint: fingerprint(file),
          path: file.path,
          ...verified,
        });
        edge = verified;
      } catch {
        break;
      }
    }
  }
  return result;
}
