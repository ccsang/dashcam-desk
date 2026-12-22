import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, readFile, stat } from 'node:fs/promises';
import { cpus, homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { VisionResult } from './event-analyzer.ts';
import { cachedOcr, type OcrCacheStats } from './ocr-cache.ts';

const execFileAsync = promisify(execFile);

export const HYPERLPR3_MODEL_FILES = {
  detector: {
    name: 'y5fu_640x_sim.onnx',
    sha256: '0306de937471b87f56eb3f5620815e7e7058f8ab7428e0734fc64627cc4d716c',
  },
  recognizer: {
    name: 'rpv3_mdict_160_r3.onnx',
    sha256: '8fb08b5db2adeccf43b05006bbbf409e4659d08d72e46a62631c00ff751eaeb3',
  },
} as const;

export const HYPERLPR3_TOKENS = [
  'blank', "'", '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L', 'M', 'N',
  'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
  '云', '京', '冀', '吉', '学', '宁', '川', '挂', '新', '晋', '桂', '民',
  '沪', '津', '浙', '渝', '港', '湘', '琼', '甘', '皖', '粤', '航', '苏',
  '蒙', '藏', '警', '豫', '贵', '赣', '辽', '鄂', '闽', '陕', '青', '鲁',
  '黑', '领', '使', '澳',
] as const;

const PLATE_TEXT_PATTERN =
  /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{5,6}$/u;

export interface BgrImage {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface NormalizedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawDetection {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  landmarks: [number, number][];
  layerNum: number;
}

export interface HyperLprObservation {
  text: string;
  confidence: number;
  box: NormalizedBox;
  detectionConfidence?: number;
  recognitionPass?: 'full-region';
}

export interface HyperLprRegion {
  text: string;
  confidence: number;
  detectionConfidence?: number;
  box: NormalizedBox;
}

export interface HyperLprRecognizeOptions {
  modelDir?: string;
  confidence?: number;
  signal?: AbortSignal;
  cacheKey?: string;
  ffmpegPath?: string;
  onStats?: (stats: OcrCacheStats) => void;
}

interface OnnxRuntimeModule {
  InferenceSession: {
    create(
      path: string,
      options?: Record<string, unknown>,
    ): Promise<OnnxSession>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
}

interface OnnxSession {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(
    feeds: Record<string, unknown>,
  ): Promise<Record<string, { data: Float32Array; dims: readonly number[] }>>;
  release?(): Promise<void>;
}

const sessionCache = new Map<
  string,
  Promise<{ ort: OnnxRuntimeModule; detector: OnnxSession; recognizer: OnnxSession; modelHash: string }>
>();

async function isModelDirReady(directory: string): Promise<boolean> {
  const det = join(directory, HYPERLPR3_MODEL_FILES.detector.name);
  const rec = join(directory, HYPERLPR3_MODEL_FILES.recognizer.name);
  try {
    const [detStat, recStat] = await Promise.all([stat(det), stat(rec)]);
    return detStat.isFile() && recStat.isFile();
  } catch {
    return false;
  }
}

export async function resolveHyperlprModelDir(configuredDir?: string): Promise<string> {
  const explicit = configuredDir?.trim();
  if (explicit) {
    if (!isAbsolute(explicit)) {
      throw new Error('HyperLPR3 模型目录须为绝对路径。');
    }
    if (!(await isModelDirReady(explicit))) {
      throw new Error('指定的 HyperLPR3 模型目录缺少必要 ONNX 文件。');
    }
    return explicit;
  }

  const moduleRoot = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.HYPERLPR_MODEL_DIR?.trim(),
    process.env.ACCIDANT_APP_ROOT?.trim()
      ? join(process.env.ACCIDANT_APP_ROOT.trim(), 'models', 'hyperlpr3')
      : undefined,
    resolve(moduleRoot, '../../models/hyperlpr3'),
    resolve(moduleRoot, '../models/hyperlpr3'),
    resolve('models/hyperlpr3'),
    join(homedir(), '.hyperlpr3', '20230229', 'onnx'),
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    if (await isModelDirReady(candidate)) {
      return candidate;
    }
  }

  throw new Error('HyperLPR3 ONNX 模型文件缺失。');
}

async function computeModelSetHash(modelDir: string): Promise<string> {
  const digest = createHash('sha256').update('hyperlpr3-onnx-v2');
  for (const spec of [HYPERLPR3_MODEL_FILES.detector, HYPERLPR3_MODEL_FILES.recognizer]) {
    const filePath = join(modelDir, spec.name);
    const bytes = await readFile(filePath);
    const fileHash = createHash('sha256').update(bytes).digest('hex');
    digest.update(`${spec.name}:${fileHash}:`);
  }
  return digest.digest('hex');
}

export async function checkHyperlprOnnxReady(configuredDir?: string): Promise<{
  ok: boolean;
  modelDir?: string;
  message: string;
}> {
  try {
    const modelDir = await resolveHyperlprModelDir(configuredDir);
    if (!configuredDir?.trim() && !process.env.HYPERLPR_MODEL_DIR?.trim()) {
      for (const spec of [HYPERLPR3_MODEL_FILES.detector, HYPERLPR3_MODEL_FILES.recognizer]) {
        const bytes = await readFile(join(modelDir, spec.name));
        const actual = createHash('sha256').update(bytes).digest('hex');
        if (actual !== spec.sha256) {
          return { ok: false, message: `内置模型校验失败：${spec.name}` };
        }
      }
    }
    await getHyperlprSessions(modelDir);
    return {
      ok: true,
      modelDir,
      message: 'HyperLPR3 内置 ONNX 引擎就绪。',
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'HyperLPR3 ONNX 引擎不可用。',
    };
  }
}

async function importOnnxRuntime(): Promise<OnnxRuntimeModule> {
  const mod = (await import('onnxruntime-node')) as unknown as {
    default?: OnnxRuntimeModule;
  } & OnnxRuntimeModule;
  return mod.default ?? mod;
}

export async function getHyperlprSessions(modelDir: string) {
  let pending = sessionCache.get(modelDir);
  if (!pending) {
    pending = (async () => {
      const [ort, modelHash] = await Promise.all([
        importOnnxRuntime(),
        computeModelSetHash(modelDir),
      ]);
      const baseSessionOptions = {
        executionProviders: ['cpu'],
        intraOpNumThreads: Math.min(4, Math.max(1, cpus().length)),
        interOpNumThreads: 1,
        logSeverityLevel: 3,
      };
      const detectorPath = join(modelDir, HYPERLPR3_MODEL_FILES.detector.name);
      const recognizerPath = join(modelDir, HYPERLPR3_MODEL_FILES.recognizer.name);
      const createDetector = async (): Promise<OnnxSession> => {
        if (process.platform === 'darwin' && process.env.HYPERLPR_DISABLE_COREML !== '1') {
          try {
            return await ort.InferenceSession.create(detectorPath, {
              ...baseSessionOptions,
              executionProviders: ['coreml', 'cpu'],
            });
          } catch {
            // Fall back cleanly to CPU when CoreML initialization fails.
          }
        }
        return ort.InferenceSession.create(detectorPath, baseSessionOptions);
      };
      const [detector, recognizer] = await Promise.all([
        createDetector(),
        ort.InferenceSession.create(recognizerPath, baseSessionOptions),
      ]);
      return { ort, detector, recognizer, modelHash };
    })().catch((error) => {
      sessionCache.delete(modelDir);
      throw error;
    });
    sessionCache.set(modelDir, pending);
  }
  return pending;
}

export async function disposeHyperlprSessions(): Promise<void> {
  const entries = [...sessionCache.values()];
  sessionCache.clear();
  for (const promise of entries) {
    try {
      const session = await promise;
      await Promise.all([
        session.detector.release?.(),
        session.recognizer.release?.(),
      ]);
    } catch {
      /* Ignore sessions that failed to initialize. */
    }
  }
}

export function parseImageDimensionsFromHeader(header: Uint8Array): {
  width: number;
  height: number;
} | null {
  const buf = Buffer.from(header.buffer, header.byteOffset, header.byteLength);
  if (buf.length < 16) return null;

  // PNG: signature + IHDR chunk
  if (
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
    buf.length >= 24 &&
    buf.toString('ascii', 12, 16) === 'IHDR'
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
      const height = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // JPEG: SOI + SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset++;
      }
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
        continue;
      }
      if (marker === 0xda) {
        break;
      }
      if (offset + 2 > buf.length) break;
      const segmentLength = buf.readUInt16BE(offset);
      if (segmentLength < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segmentLength;
    }
  }

  return null;
}

async function readFileHeaderBytes(imagePath: string, limit = 65_536): Promise<Buffer> {
  const handle = await open(imagePath, constants.O_RDONLY);
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error('image_unreadable');
    }
    const size = Math.min(limit, info.size);
    const buf = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(buf, offset, size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return buf.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function probeDimensionsWithFfmpeg(
  imagePath: string,
  ffmpegPath: string,
  signal?: AbortSignal,
): Promise<{ width: number; height: number } | null> {
  const { stderr } = await execFileAsync(
    ffmpegPath,
    ['-v', 'info', '-nostdin', '-i', imagePath, '-f', 'null', '-'],
    { signal, windowsHide: true, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 15_000 },
  );
  const match = /\bVideo:\s[^\n]*?,\s(\d{2,5})x(\d{2,5})\b/u.exec(stderr);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

export async function decodeImageToBgr(
  imagePath: string,
  ffmpegPath = 'ffmpeg',
  signal?: AbortSignal,
): Promise<BgrImage> {
  const header = await readFileHeaderBytes(imagePath);
  let dims = parseImageDimensionsFromHeader(header);
  if (!dims) {
    dims = await probeDimensionsWithFfmpeg(imagePath, ffmpegPath, signal);
  }
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    throw new Error('image_unreadable');
  }

  const { stdout } = await execFileAsync(
    ffmpegPath,
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      imagePath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgr24',
      'pipe:1',
    ],
    {
      signal,
      windowsHide: true,
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    },
  );
  const expected = dims.width * dims.height * 3;
  if (stdout.length !== expected) {
    throw new Error('image_unreadable');
  }
  return {
    data: new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.byteLength),
    width: dims.width,
    height: dims.height,
  };
}

export function axisOrigins(length: number, tile = 640, stride = 480): number[] {
  if (length <= 0 || stride <= 0 || stride > tile) {
    throw new Error('Invalid image or tile dimensions');
  }
  const last = Math.max(0, length - tile);
  const origins = new Set<number>();
  for (let pos = 0; pos <= last; pos += stride) {
    origins.add(pos);
  }
  origins.add(last);
  return [...origins].sort((a, b) => a - b);
}

export function detectionRegions(
  width: number,
  height: number,
): Array<[number, number, number, number]> {
  const regions: Array<[number, number, number, number]> = [[0, 0, width, height]];
  const seen = new Set<string>([`0,0,${width},${height}`]);
  const ys = axisOrigins(height);
  const xs = axisOrigins(width);
  for (const y of ys) {
    for (const x of xs) {
      const right = Math.min(width, x + 640);
      const bottom = Math.min(height, y + 640);
      const key = `${x},${y},${right},${bottom}`;
      if (!seen.has(key)) {
        seen.add(key);
        regions.push([x, y, right, bottom]);
      }
    }
  }
  return regions;
}

export function boxOverlap(a: NormalizedBox, b: NormalizedBox): number {
  const iw = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const ih = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return (iw * ih) / Math.max(1e-12, Math.min(a.width * a.height, b.width * b.height));
}

function cropBgrImage(
  image: BgrImage,
  x: number,
  y: number,
  right: number,
  bottom: number,
): BgrImage {
  const cw = right - x;
  const ch = bottom - y;
  const out = new Uint8Array(cw * ch * 3);
  const srcStride = image.width * 3;
  const dstStride = cw * 3;
  for (let row = 0; row < ch; row++) {
    const srcStart = (y + row) * srcStride + x * 3;
    out.set(image.data.subarray(srcStart, srcStart + dstStride), row * dstStride);
  }
  return { data: out, width: cw, height: ch };
}

function fillRegionLetterboxRgbNchw(
  image: BgrImage,
  rx: number,
  ry: number,
  cw: number,
  ch: number,
  targetSize: number,
  tensor: Float32Array,
): { ratio: number; left: number; top: number } {
  const plane = targetSize * targetSize;
  const plane2 = plane * 2;
  const inv255 = 1 / 255;
  const imgW = image.width;
  const d = image.data;

  // 1:1 fast path: hits all 640x640 sliding windows with zero crop/interpolation overhead.
  if (cw === targetSize && ch === targetSize) {
    for (let dy = 0; dy < targetSize; dy++) {
      let srcIdx = ((ry + dy) * imgW + rx) * 3;
      let dstIdx = dy * targetSize;
      for (let dx = 0; dx < targetSize; dx++, srcIdx += 3, dstIdx++) {
        tensor[dstIdx] = d[srcIdx + 2] * inv255;
        tensor[plane + dstIdx] = d[srcIdx + 1] * inv255;
        tensor[plane2 + dstIdx] = d[srcIdx] * inv255;
      }
    }
    return { ratio: 1, left: 0, top: 0 };
  }

  const ratio = Math.min(targetSize / ch, targetSize / cw);
  const newH = Math.trunc(ch * ratio);
  const newW = Math.trunc(cw * ratio);
  const top = Math.trunc((targetSize - newH) / 2);
  const left = Math.trunc((targetSize - newW) / 2);

  if (top > 0 || left > 0 || newW < targetSize || newH < targetSize) {
    tensor.fill(0);
  }
  if (newW <= 0 || newH <= 0) {
    return { ratio, left, top };
  }

  const maxX = cw - 1;
  const maxY = ch - 1;
  const scaleX = cw / newW;
  const scaleY = ch / newH;

  const x0Arr = new Int32Array(newW);
  const x1Arr = new Int32Array(newW);
  const fxArr = new Float32Array(newW);
  for (let dx = 0; dx < newW; dx++) {
    let sx = (dx + 0.5) * scaleX - 0.5;
    if (sx < 0) sx = 0;
    else if (sx > maxX) sx = maxX;
    const x0 = Math.floor(sx);
    const x1 = x0 < maxX ? x0 + 1 : maxX;
    x0Arr[dx] = (rx + x0) * 3;
    x1Arr[dx] = (rx + x1) * 3;
    fxArr[dx] = sx - x0;
  }

  const srcStride = imgW * 3;
  for (let dy = 0; dy < newH; dy++) {
    let sy = (dy + 0.5) * scaleY - 0.5;
    if (sy < 0) sy = 0;
    else if (sy > maxY) sy = maxY;
    const y0 = Math.floor(sy);
    const y1 = y0 < maxY ? y0 + 1 : maxY;
    const fy = sy - y0;
    const invFy = 1 - fy;
    const row0 = (ry + y0) * srcStride;
    const row1 = (ry + y1) * srcStride;
    const outRow = (top + dy) * targetSize + left;
    for (let dx = 0; dx < newW; dx++) {
      const fx = fxArr[dx];
      const invFx = 1 - fx;
      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;
      const ox0 = x0Arr[dx];
      const ox1 = x1Arr[dx];
      const i00 = row0 + ox0;
      const i10 = row0 + ox1;
      const i01 = row1 + ox0;
      const i11 = row1 + ox1;
      const offset = outRow + dx;
      tensor[offset] = (d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11) * inv255;
      tensor[plane + offset] = (d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11) * inv255;
      tensor[plane2 + offset] = (d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11) * inv255;
    }
  }

  return { ratio, left, top };
}

export function letterboxBgrToRgbNchw(
  image: BgrImage,
  targetSize = 640,
): { tensor: Float32Array; ratio: number; left: number; top: number } {
  const tensor = new Float32Array(3 * targetSize * targetSize);
  const { ratio, left, top } = fillRegionLetterboxRgbNchw(
    image,
    0,
    0,
    image.width,
    image.height,
    targetSize,
    tensor,
  );
  return { tensor, ratio, left, top };
}

export function postprocessMultiTaskDetections(
  outputData: Float32Array,
  numDetections: number,
  ratio: number,
  left: number,
  top: number,
  confThresh = 0.25,
  iouThresh = 0.5,
): RawDetection[] {
  const candidates: RawDetection[] = [];
  for (let i = 0; i < numDetections; i++) {
    const base = i * 15;
    const objConf = outputData[base + 4];
    if (!(objConf > confThresh)) continue;

    const cls0 = outputData[base + 13] * objConf;
    const cls1 = outputData[base + 14] * objConf;
    const score = cls0 >= cls1 ? cls0 : cls1;
    const layerNum = cls1 > cls0 ? 1 : 0;

    const cx = outputData[base];
    const cy = outputData[base + 1];
    const bw = outputData[base + 2];
    const bh = outputData[base + 3];

    candidates.push({
      x1: cx - bw / 2,
      y1: cy - bh / 2,
      x2: cx + bw / 2,
      y2: cy + bh / 2,
      score,
      landmarks: [
        [outputData[base + 5], outputData[base + 6]],
        [outputData[base + 7], outputData[base + 8]],
        [outputData[base + 9], outputData[base + 10]],
        [outputData[base + 11], outputData[base + 12]],
      ],
      layerNum,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: RawDetection[] = [];
  const suppressed = new Uint8Array(candidates.length);

  for (let i = 0; i < candidates.length; i++) {
    if (suppressed[i]) continue;
    const a = candidates[i];
    kept.push(a);
    const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
    for (let j = i + 1; j < candidates.length; j++) {
      if (suppressed[j]) continue;
      const b = candidates[j];
      const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
      const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
      const inter = ix * iy;
      const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
      const iou = inter / Math.max(1e-12, areaA + areaB - inter);
      if (iou > iouThresh) {
        suppressed[j] = 1;
      }
    }
  }

  return kept.map((det) => ({
    ...det,
    x1: (det.x1 - left) / ratio,
    y1: (det.y1 - top) / ratio,
    x2: (det.x2 - left) / ratio,
    y2: (det.y2 - top) / ratio,
    landmarks: det.landmarks.map(([lx, ly]) => [
      (lx - left) / ratio,
      (ly - top) / ratio,
    ]),
  }));
}

function solveLinear8x8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const a = matrix.map((row, idx) => [...row, rhs[idx]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(a[row][col]);
      if (candidate > best) {
        best = candidate;
        pivot = row;
      }
    }
    if (best < 1e-12) return null;
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const diag = a[col][col];
    for (let k = col; k <= n; k++) {
      a[col][k] /= diag;
    }
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let k = col; k <= n; k++) {
        a[row][k] -= factor * a[col][k];
      }
    }
  }
  return a.map((row) => row[n]);
}

function solveHomography(
  fromPts: ReadonlyArray<[number, number]>,
  toPts: ReadonlyArray<[number, number]>,
): number[] | null {
  const m: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = fromPts[i];
    const [u, v] = toPts[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    m.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear8x8(m, b);
  return h ? [...h, 1] : null;
}

function rotateBgr90Ccw(image: BgrImage): BgrImage {
  const newW = image.height;
  const newH = image.width;
  const out = new Uint8Array(newW * newH * 3);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const dstX = y;
      const dstY = image.width - 1 - x;
      const srcIdx = (y * image.width + x) * 3;
      const dstIdx = (dstY * newW + dstX) * 3;
      out[dstIdx] = image.data[srcIdx];
      out[dstIdx + 1] = image.data[srcIdx + 1];
      out[dstIdx + 2] = image.data[srcIdx + 2];
    }
  }
  return { data: out, width: newW, height: newH };
}

export function warpPerspectiveCropBgr(
  image: BgrImage,
  landmarks: ReadonlyArray<[number, number]>,
): BgrImage | null {
  if (landmarks.length !== 4) return null;
  const pts: [number, number][] = landmarks.map(([x, y]) => [Math.trunc(x), Math.trunc(y)]);
  const dist = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

  const cropW = Math.trunc(Math.max(dist(pts[0], pts[1]), dist(pts[2], pts[3])));
  const cropH = Math.trunc(Math.max(dist(pts[0], pts[3]), dist(pts[1], pts[2])));
  if (cropW < 2 || cropH < 2 || cropW > 2048 || cropH > 2048) {
    return null;
  }

  const dstPts: [number, number][] = [
    [0, 0],
    [cropW, 0],
    [cropW, cropH],
    [0, cropH],
  ];
  const hInv = solveHomography(dstPts, pts);
  if (!hInv) return null;

  const maxX = image.width - 1;
  const maxY = image.height - 1;
  const srcStride = image.width * 3;
  const d = image.data;
  const out = new Uint8Array(cropW * cropH * 3);
  for (let dy = 0; dy < cropH; dy++) {
    for (let dx = 0; dx < cropW; dx++) {
      const denom = hInv[6] * dx + hInv[7] * dy + hInv[8];
      const safeDenom = Math.abs(denom) < 1e-12 ? 1e-12 : denom;
      let sx = (hInv[0] * dx + hInv[1] * dy + hInv[2]) / safeDenom;
      let sy = (hInv[3] * dx + hInv[4] * dy + hInv[5]) / safeDenom;
      if (sx < 0) sx = 0;
      else if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0;
      else if (sy > maxY) sy = maxY;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0;
      const fy = sy - y0;
      const invFx = 1 - fx;
      const invFy = 1 - fy;
      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;
      const row0 = y0 * srcStride;
      const row1 = y1 * srcStride;
      const ox0 = x0 * 3;
      const ox1 = x1 * 3;
      const i00 = row0 + ox0;
      const i10 = row0 + ox1;
      const i01 = row1 + ox0;
      const i11 = row1 + ox1;
      const idx = (dy * cropW + dx) * 3;
      out[idx] = Math.round(d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11);
      out[idx + 1] = Math.round(d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11);
      out[idx + 2] = Math.round(d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11);
    }
  }

  const cropped: BgrImage = { data: out, width: cropW, height: cropH };
  return cropped.height / cropped.width >= 1.5 ? rotateBgr90Ccw(cropped) : cropped;
}

export function encodePlateCropToBgrNchw(crop: BgrImage): {
  tensor: Float32Array;
  dims: [number, number, number, number];
} {
  const imgH = 48;
  const maxWhRatio = Math.max(crop.width / crop.height, 160 / 48);
  const imgW = Math.max(Math.min(Math.trunc(imgH * maxWhRatio), 160), 48);
  const ratioImgH = Math.max(Math.ceil(imgH * (crop.width / crop.height)), 48);
  const resizedW = ratioImgH > imgW ? imgW : Math.trunc(ratioImgH);

  const plane = imgH * imgW;
  const plane2 = plane * 2;
  const tensor = new Float32Array(3 * plane);
  const scaleX = crop.width / resizedW;
  const scaleY = crop.height / imgH;
  const maxX = crop.width - 1;
  const maxY = crop.height - 1;
  const srcStride = crop.width * 3;
  const d = crop.data;
  const inv1275 = 1 / 127.5;

  const x0Arr = new Int32Array(resizedW);
  const x1Arr = new Int32Array(resizedW);
  const fxArr = new Float32Array(resizedW);
  for (let x = 0; x < resizedW; x++) {
    let sx = (x + 0.5) * scaleX - 0.5;
    if (sx < 0) sx = 0;
    else if (sx > maxX) sx = maxX;
    const x0 = Math.floor(sx);
    const x1 = x0 < maxX ? x0 + 1 : maxX;
    x0Arr[x] = x0 * 3;
    x1Arr[x] = x1 * 3;
    fxArr[x] = sx - x0;
  }

  for (let y = 0; y < imgH; y++) {
    let sy = (y + 0.5) * scaleY - 0.5;
    if (sy < 0) sy = 0;
    else if (sy > maxY) sy = maxY;
    const y0 = Math.floor(sy);
    const y1 = y0 < maxY ? y0 + 1 : maxY;
    const fy = sy - y0;
    const invFy = 1 - fy;
    const row0 = y0 * srcStride;
    const row1 = y1 * srcStride;
    const outRow = y * imgW;
    for (let x = 0; x < resizedW; x++) {
      const fx = fxArr[x];
      const invFx = 1 - fx;
      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;
      const ox0 = x0Arr[x];
      const ox1 = x1Arr[x];
      const i00 = row0 + ox0;
      const i10 = row0 + ox1;
      const i01 = row1 + ox0;
      const i11 = row1 + ox1;
      const pos = outRow + x;
      const b = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11;
      const g = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11;
      const r = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11;
      tensor[pos] = (b - 127.5) * inv1275;
      tensor[plane + pos] = (g - 127.5) * inv1275;
      tensor[plane2 + pos] = (r - 127.5) * inv1275;
    }
  }

  return { tensor, dims: [1, 3, imgH, imgW] };
}

export function decodeCtcLogits(
  outputData: Float32Array,
  timeSteps: number,
  numClasses: number,
): { text: string; confidence: number } {
  let text = '';
  let sumProb = 0;
  let count = 0;
  let prevIdx = -1;

  for (let t = 0; t < timeSteps; t++) {
    const rowBase = t * numClasses;
    let bestIdx = 0;
    let bestProb = outputData[rowBase];
    for (let c = 1; c < numClasses; c++) {
      const val = outputData[rowBase + c];
      if (val > bestProb) {
        bestProb = val;
        bestIdx = c;
      }
    }
    const isDuplicate = t > 0 && bestIdx === prevIdx;
    prevIdx = bestIdx;
    if (bestIdx === 0 || isDuplicate) continue;
    const ch = HYPERLPR3_TOKENS[bestIdx];
    if (!ch) continue;
    text += ch;
    sumProb += bestProb;
    count++;
  }

  return {
    text,
    confidence: count > 0 ? sumProb / count : 0,
  };
}

async function recognizePlatePatch(
  ort: OnnxRuntimeModule,
  recognizer: OnnxSession,
  patch: BgrImage,
): Promise<{ text: string; confidence: number }> {
  const { tensor, dims } = encodePlateCropToBgrNchw(patch);
  const inputName = recognizer.inputNames[0] ?? 'data';
  const outputName = recognizer.outputNames[0] ?? 'output';
  const out = await recognizer.run({
    [inputName]: new ort.Tensor('float32', tensor, dims),
  });
  const resultTensor = out[outputName];
  if (!resultTensor || resultTensor.dims.length < 3) {
    return { text: '', confidence: 0 };
  }
  return decodeCtcLogits(
    resultTensor.data,
    resultTensor.dims[1],
    resultTensor.dims[2],
  );
}

async function detectAndRecognizeRegion(
  sessions: { ort: OnnxRuntimeModule; detector: OnnxSession; recognizer: OnnxSession },
  image: BgrImage,
  rx: number,
  ry: number,
  cw: number,
  ch: number,
  detectorTensor: Float32Array,
): Promise<{
  detected: Array<{ box: [number, number, number, number]; score: number }>;
  recognized: Array<{
    text: string;
    confidence: number;
    box: [number, number, number, number];
  }>;
}> {
  const { ratio, left, top } = fillRegionLetterboxRgbNchw(
    image,
    rx,
    ry,
    cw,
    ch,
    640,
    detectorTensor,
  );
  const detInputName = sessions.detector.inputNames[0] ?? 'input';
  const detOutputName = sessions.detector.outputNames[0] ?? 'output';
  const detOutMap = await sessions.detector.run({
    [detInputName]: new sessions.ort.Tensor('float32', detectorTensor, [1, 3, 640, 640]),
  });
  const detTensor = detOutMap[detOutputName];
  if (!detTensor || detTensor.dims.length < 3) {
    return { detected: [], recognized: [] };
  }

  const detections = postprocessMultiTaskDetections(
    detTensor.data,
    detTensor.dims[1],
    ratio,
    left,
    top,
  );

  const detected: Array<{ box: [number, number, number, number]; score: number }> = [];
  const recognized: Array<{
    text: string;
    confidence: number;
    box: [number, number, number, number];
  }> = [];

  for (const det of detections) {
    if (
      ![det.x1, det.y1, det.x2, det.y2, det.score].every(Number.isFinite) ||
      det.score < 0 ||
      det.score > 1 ||
      det.x1 < 0 ||
      det.y1 < 0 ||
      det.x2 > cw ||
      det.y2 > ch ||
      det.x2 <= det.x1 ||
      det.y2 <= det.y1
    ) {
      continue;
    }

    const box: [number, number, number, number] = [det.x1, det.y1, det.x2, det.y2];
    detected.push({ box, score: det.score });

    const shiftedLandmarks: Array<[number, number]> =
      rx === 0 && ry === 0
        ? det.landmarks
        : det.landmarks.map(([lx, ly]) => [rx + lx, ry + ly]);
    const pad = warpPerspectiveCropBgr(image, shiftedLandmarks);
    if (!pad) continue;

    let text = '';
    let confidence = 0;
    if (det.layerNum === 1 && pad.height >= 8) {
      const line = Math.trunc(pad.height * 0.4);
      if (line >= 2 && pad.height - line >= 2) {
        const topHalf = cropBgrImage(pad, 0, 0, pad.width, line);
        const bottomHalf = cropBgrImage(pad, 0, line, pad.width, pad.height);
        const [topRes, bottomRes] = await Promise.all([
          recognizePlatePatch(sessions.ort, sessions.recognizer, topHalf),
          recognizePlatePatch(sessions.ort, sessions.recognizer, bottomHalf),
        ]);
        text = topRes.text + bottomRes.text;
        confidence = (topRes.confidence + bottomRes.confidence) / 2;
      } else {
        ({ text, confidence } = await recognizePlatePatch(sessions.ort, sessions.recognizer, pad));
      }
    } else {
      ({ text, confidence } = await recognizePlatePatch(sessions.ort, sessions.recognizer, pad));
    }

    if (!text || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      continue;
    }
    recognized.push({ text, confidence, box });
  }

  return { detected, recognized };
}

function toNormalizedBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  originX: number,
  originY: number,
  imageWidth: number,
  imageHeight: number,
): NormalizedBox {
  return {
    x: (originX + x1) / imageWidth,
    y: 1 - (originY + y2) / imageHeight,
    width: (x2 - x1) / imageWidth,
    height: (y2 - y1) / imageHeight,
  };
}

async function analyzeDecodedImage(
  imagePath: string,
  image: BgrImage,
  sessions: { ort: OnnxRuntimeModule; detector: OnnxSession; recognizer: OnnxSession },
  threshold: number,
  detectorTensor: Float32Array,
  signal?: AbortSignal,
): Promise<VisionResult> {
  try {
    const regions: HyperLprRegion[] = [];
    const observations: HyperLprObservation[] = [];

    for (const [rx, ry, rRight, rBottom] of detectionRegions(image.width, image.height)) {
      signal?.throwIfAborted();
      const cw = rRight - rx;
      const ch = rBottom - ry;
      if (Math.min(cw, ch) < 32) continue;
      const { detected, recognized } = await detectAndRecognizeRegion(
        sessions,
        image,
        rx,
        ry,
        cw,
        ch,
        detectorTensor,
      );

      const detectedRegions: HyperLprRegion[] = [];
      for (const det of detected) {
        const region: HyperLprRegion = {
          text: '',
          confidence: 0,
          detectionConfidence: det.score,
          box: toNormalizedBox(
            det.box[0],
            det.box[1],
            det.box[2],
            det.box[3],
            rx,
            ry,
            image.width,
            image.height,
          ),
        };
        detectedRegions.push(region);
        regions.push(region);
      }

      for (const rec of recognized) {
        const box = toNormalizedBox(
          rec.box[0],
          rec.box[1],
          rec.box[2],
          rec.box[3],
          rx,
          ry,
          image.width,
          image.height,
        );
        const obs: HyperLprObservation = {
          text: rec.text,
          confidence: rec.confidence,
          box,
        };
        const scores = detectedRegions
          .filter((d) => boxOverlap(d.box, obs.box) >= 0.7 && typeof d.detectionConfidence === 'number')
          .map((d) => d.detectionConfidence!);
        if (scores.length > 0) {
          obs.detectionConfidence = Math.max(...scores);
        }
        regions.push(obs);
        if (obs.confidence >= threshold && PLATE_TEXT_PATTERN.test(obs.text)) {
          observations.push(obs);
        }
      }
    }

    // Refine conflicting multi-tile readings against one complete unclipped crop.
    const handled = new Set<number>();
    const refined: HyperLprObservation[] = [];
    for (let i = 0; i < observations.length; i++) {
      if (handled.has(i)) continue;
      const group: number[] = [];
      for (let j = 0; j < observations.length; j++) {
        if (boxOverlap(observations[i].box, observations[j].box) >= 0.7) {
          group.push(j);
        }
      }
      const distinctTexts = new Set(group.map((idx) => observations[idx].text));
      if (distinctTexts.size < 2) continue;
      for (const idx of group) handled.add(idx);

      const boxes = group.map((idx) => observations[idx].box);
      const left = Math.min(...boxes.map((b) => b.x));
      const bottom = Math.min(...boxes.map((b) => b.y));
      const right = Math.max(...boxes.map((b) => b.x + b.width));
      const top = Math.max(...boxes.map((b) => b.y + b.height));
      const regionBox: NormalizedBox = {
        x: left,
        y: bottom,
        width: right - left,
        height: top - bottom,
      };
      const x0 = Math.max(0, Math.trunc((left - regionBox.width) * image.width));
      const y0 = Math.max(0, Math.trunc((1 - top - regionBox.height) * image.height));
      const x3 = Math.min(image.width, Math.trunc((right + regionBox.width) * image.width));
      const y3 = Math.min(image.height, Math.trunc((1 - bottom + regionBox.height) * image.height));
      if (Math.min(x3 - x0, y3 - y0) < 32) continue;

      const { recognized } = await detectAndRecognizeRegion(
        sessions,
        image,
        x0,
        y0,
        x3 - x0,
        y3 - y0,
        detectorTensor,
      );
      for (const rec of recognized) {
        if (rec.confidence < threshold || !PLATE_TEXT_PATTERN.test(rec.text)) continue;
        const normalized = toNormalizedBox(
          rec.box[0],
          rec.box[1],
          rec.box[2],
          rec.box[3],
          x0,
          y0,
          image.width,
          image.height,
        );
        if (boxOverlap(normalized, regionBox) < 0.7) continue;
        refined.push({
          text: rec.text,
          confidence: rec.confidence,
          box: normalized,
          recognitionPass: 'full-region',
        });
      }
    }

    observations.push(...refined);
    return { path: imagePath, observations, regions, engine: 'hyperlpr3' };
  } catch (error) {
    signal?.throwIfAborted();
    const name = error instanceof Error ? error.constructor.name : 'Error';
    return {
      path: imagePath,
      observations: [],
      error: `engine_error:${name}`,
      engine: 'hyperlpr3',
    };
  }
}

export async function recognizeHyperlprOnnx(
  paths: readonly string[],
  options: HyperLprRecognizeOptions = {},
): Promise<VisionResult[]> {
  if (!paths.length) return [];
  const modelDir = await resolveHyperlprModelDir(options.modelDir);
  const sessions = await getHyperlprSessions(modelDir);
  const threshold = Number(options.confidence ?? 0.8);
  const ffmpegPath = options.ffmpegPath || 'ffmpeg';
  if (options.ffmpegPath) {
    await access(ffmpegPath, constants.X_OK);
  }
  const cacheNamespace = `hyperlpr3:onnx-v1:${sessions.modelHash}${options.cacheKey ? `:${options.cacheKey}` : ''}`;

  return cachedOcr<VisionResult>(
    [...paths],
    cacheNamespace,
    resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'),
    async (missing) => {
      options.signal?.throwIfAborted();
      // Decode all frames in the batch concurrently; run ONNX inference sequentially with a shared tensor buffer.
      const decoded = await Promise.all(
        missing.map((path) =>
          decodeImageToBgr(path, ffmpegPath, options.signal).then(
            (image) => ({ ok: true as const, path, image }),
            (error: unknown) => ({ ok: false as const, path, error }),
          ),
        ),
      );
      const detectorTensor = new Float32Array(3 * 640 * 640);
      const results: VisionResult[] = [];
      for (const item of decoded) {
        options.signal?.throwIfAborted();
        if (!item.ok) {
          const name = item.error instanceof Error ? item.error.constructor.name : 'Error';
          results.push({
            path: item.path,
            observations: [],
            error: `engine_error:${name}`,
            engine: 'hyperlpr3',
          });
          continue;
        }
        results.push(
          await analyzeDecodedImage(
            item.path,
            item.image,
            sessions,
            threshold,
            detectorTensor,
            options.signal,
          ),
        );
      }
      return results;
    },
    options.onStats,
    { batchSize: 4 },
  );
}
