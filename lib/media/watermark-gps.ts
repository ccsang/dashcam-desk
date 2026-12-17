import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GeoPoint } from './types.ts';
import { exactFrame } from '../export/exact-frame.ts';
import { PlateRecognitionCoordinator } from '../plugins/plate-coordinator.ts';
import { legacyRecognizers } from '../plugins/legacy-plate.ts';
import type { VisionObservation } from '../recognition/event-analyzer.ts';

const VIDEO_EXT = /\.(?:mp4|mov|mkv|avi|ts|mts|m4v)$/iu;

// Prefix form: N:30.1234 E:120.5678 / N30.1234 E：120.5678 / E:120.5678 N:30.1234
const PREFIX_PAIR =
  /\b([NS])\s*[:：=]?\s*(\d{1,2}\.\d{3,8})°?[^\dNSEW]{0,12}([EW])\s*[:：=]?\s*(\d{1,3}\.\d{3,8})°?/iu;
const PREFIX_PAIR_REV =
  /\b([EW])\s*[:：=]?\s*(\d{1,3}\.\d{3,8})°?[^\dNSEW]{0,12}([NS])\s*[:：=]?\s*(\d{1,2}\.\d{3,8})°?/iu;
// Suffix form: 30.1234N 120.5678E / 30.1234°N, 120.5678°E
const SUFFIX_PAIR =
  /(?:^|[^\d.])(\d{1,2}\.\d{3,8})\s*°?\s*([NS])[^\d]{0,12}(\d{1,3}\.\d{3,8})\s*°?\s*([EW])\b/iu;
const SUFFIX_PAIR_REV =
  /(?:^|[^\d.])(\d{1,3}\.\d{3,8})\s*°?\s*([EW])[^\d]{0,12}(\d{1,2}\.\d{3,8})\s*°?\s*([NS])\b/iu;

function toValidPoint(latRaw: string, latHem: string, lonRaw: string, lonHem: string): GeoPoint | null {
  const latAbs = Number(latRaw);
  const lonAbs = Number(lonRaw);
  if (!Number.isFinite(latAbs) || !Number.isFinite(lonAbs)) return null;
  if (latAbs > 90 || lonAbs > 180) return null;
  if (latAbs === 0 && lonAbs === 0) return null;
  const latitude = latHem.toUpperCase() === 'S' ? -latAbs : latAbs;
  const longitude = lonHem.toUpperCase() === 'W' ? -lonAbs : lonAbs;
  return { latitude, longitude };
}

/**
 * Parses GPS coordinates burned into dashcam video/photo watermarks, e.g.:
 * - "N:30.1234 E：120.5678 29KM/H" (including full-width colons from Chinese OCR)
 * - "N30.1234 E120.5678"
 * - "30.1234°N 120.5678°E"
 * - "E:120.5678 N:30.1234"
 */
export function parseWatermarkGps(text: string): GeoPoint | null {
  if (!text || text.length > 240) return null;
  const normalized = text
    .replaceAll('\u3000', ' ')
    .replaceAll('：', ':')
    .replaceAll('，', ',')
    .replace(/(\d),(\d{3,8})/gu, '$1.$2');

  const p1 = PREFIX_PAIR.exec(normalized);
  if (p1) return toValidPoint(p1[2], p1[1], p1[4], p1[3]);

  const p2 = PREFIX_PAIR_REV.exec(normalized);
  if (p2) return toValidPoint(p2[4], p2[3], p2[2], p2[1]);

  const s1 = SUFFIX_PAIR.exec(normalized);
  if (s1) return toValidPoint(s1[1], s1[2], s1[3], s1[4]);

  const s2 = SUFFIX_PAIR_REV.exec(normalized);
  if (s2) return toValidPoint(s2[3], s2[4], s2[1], s2[2]);

  return null;
}

function isWatermarkBand(box: VisionObservation['box']): boolean {
  // Vision boundingBox uses bottom-left normalized coordinates: bottom strip is y <= 0.18, top strip is y + h >= 0.82.
  return box.y <= 0.18 || box.y + box.height >= 0.82;
}

/**
 * Extracts GPS coordinates strictly from top/bottom watermark strips of OCR observations,
 * supporting both single-line text and split adjacent observations on the same watermark row.
 */
export function extractWatermarkGpsFromObservations(
  observations: readonly VisionObservation[],
): GeoPoint | null {
  const band = observations.filter((obs) => obs.box && isWatermarkBand(obs.box));
  if (band.length === 0) return null;

  // 1. Direct single-observation match (highest confidence first).
  const byConf = [...band].sort((a, b) => b.confidence - a.confidence);
  for (const obs of byConf) {
    const parsed = parseWatermarkGps(obs.text);
    if (parsed) return parsed;
  }

  // 2. Fallback: join observations sitting on the same horizontal watermark band (left-to-right),
  //    in case OCR split "N:30.1234" and "E:120.5678" into two neighboring boxes.
  for (const isBottom of [true, false]) {
    const row = band
      .filter((obs) => (isBottom ? obs.box.y <= 0.18 : obs.box.y + obs.box.height >= 0.82))
      .sort((a, b) => a.box.x - b.box.x);
    if (row.length < 2) continue;
    const joined = row.map((obs) => obs.text.trim()).join(' ');
    const parsed = parseWatermarkGps(joined);
    if (parsed) return parsed;
  }

  return null;
}

export async function readWatermarkGpsFromImage(
  imagePath: string,
  coordinator = new PlateRecognitionCoordinator(legacyRecognizers()),
  signal?: AbortSignal,
): Promise<GeoPoint | null> {
  if (!imagePath || VIDEO_EXT.test(imagePath)) return null;
  const info = await stat(imagePath).catch(() => null);
  if (!info?.isFile()) return null;
  try {
    const read = await coordinator.stage('scene-ocr', [imagePath], { signal });
    for (const row of read.results) {
      const gps = extractWatermarkGpsFromObservations(row.observations ?? []);
      if (gps) return gps;
    }
  } catch {
    // Watermark OCR is strictly best-effort fallback.
  }
  return null;
}

export async function readWatermarkGpsFromVideoFrame(
  videoPath: string,
  offsetSeconds: number,
  coordinator = new PlateRecognitionCoordinator(legacyRecognizers()),
  signal?: AbortSignal,
): Promise<GeoPoint | null> {
  if (!videoPath || !Number.isFinite(offsetSeconds) || offsetSeconds < 0) return null;
  const info = await stat(videoPath).catch(() => null);
  if (!info?.isFile()) return null;
  const dir = await mkdtemp(join(tmpdir(), 'dashcam-wm-gps-'));
  try {
    const framePath = join(dir, 'frame.jpg');
    const frame = await exactFrame(videoPath, offsetSeconds);
    await writeFile(framePath, frame.jpeg);
    return await readWatermarkGpsFromImage(framePath, coordinator, signal);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
