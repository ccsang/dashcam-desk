import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import {
  access,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { cachedOcr } from './ocr-cache.ts';
import type { NormalizedBox } from './ocr-geometry.ts';
import type { VisionResult } from './event-analyzer.ts';

const run = promisify(execFile);
const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

export interface AuxiliaryPlateConfig {
  pythonPath?: string;
  modelDir?: string;
  confidence?: number;
}

function auxBinary(config?: AuxiliaryPlateConfig): string {
  const configured = config?.pythonPath?.trim();
  if (configured && !isAbsolute(configured)) throw new Error('ONNX 补读 Python 路径须为绝对路径。');
  return configured || process.env.HYPERLPR_PYTHON || resolve('.data/hyperlpr-venv/bin/python');
}

function auxModelDir(config?: AuxiliaryPlateConfig): string {
  const configured = config?.modelDir?.trim();
  if (configured && !isAbsolute(configured)) throw new Error('ONNX 模型目录须为绝对路径。');
  return configured || resolve(process.env.PLATE_AUX_MODEL_DIR || '.data/models/plate-reader');
}

async function auxiliaryPlateFiles(config?: AuxiliaryPlateConfig) {
  const modelDirectory = auxModelDir(config);
  const manifestBytes = await readFile(join(modelDirectory, 'manifest.json'));
  if (manifestBytes.length > 64 * 1024) throw Error('model_manifest_invalid');
  const manifest = JSON.parse(manifestBytes.toString()) as {
    schemaVersion?: number;
    modelFile?: string;
    modelSha256?: string;
  };
  if (
    manifest.schemaVersion !== 1 ||
    manifest.modelFile !== 'plate-rec.onnx' ||
    !/^[a-f0-9]{64}$/u.test(manifest.modelSha256 ?? '')
  )
    throw Error('model_manifest_invalid');
  const modelPath = join(modelDirectory, manifest.modelFile);
  if (
    (await stat(modelPath)).size > 8 * 1024 * 1024 ||
    hash(await readFile(modelPath)) !== manifest.modelSha256
  )
    throw Error('model_changed');
  const binary = auxBinary(config);
  const script = resolve(
    process.env.ACCIDANT_APP_ROOT || process.cwd(),
    'scripts/plate-target-json.py',
  );
  await Promise.all([access(binary, constants.X_OK), access(script, constants.R_OK)]);
  return {binary, script, modelDirectory, manifestBytes};
}

let plateProbe: {key: string; expires: number; result: Promise<boolean>} | undefined;
export function auxiliaryPlateAvailable(config?: AuxiliaryPlateConfig): Promise<boolean> {
  const key = `${config?.pythonPath ?? ''}|${config?.modelDir ?? ''}`;
  if (plateProbe && plateProbe.key === key && plateProbe.expires > Date.now()) return plateProbe.result;
  const result = auxiliaryPlateFiles(config)
    .then(({binary}) => run(binary, ['-c','import cv2, numpy, onnxruntime'], {windowsHide:true,timeout:4000, maxBuffer:8192}))
    .then(() => true, () => false);
  plateProbe = {key, expires:Date.now()+30_000, result};
  return result;
}

/** Optional local reader. Model installation is separate from inference and app packaging. */
export async function readAuxiliaryPlate(
  image: string,
  boxes: readonly NormalizedBox[],
  signal?: AbortSignal,
  cacheKey?: string,
  config?: AuxiliaryPlateConfig,
): Promise<{ results: VisionResult[]; available: boolean }> {
  signal?.throwIfAborted();
  if (!boxes.length) return { results: [], available: true };
  let directory: string | undefined;
  try {
    const { binary, script, modelDirectory, manifestBytes } = await auxiliaryPlateFiles(config);
    const minConfidence = typeof config?.confidence === 'number' && Number.isFinite(config.confidence) ? config.confidence : undefined;
    const revision = hash(
      Buffer.concat([
        await readFile(script),
        manifestBytes,
        Buffer.from(binary + JSON.stringify(boxes)),
      ]),
    );
    const results = await cachedOcr<VisionResult>(
      [image],
      `plate-aux:target-v1:${revision}${cacheKey ? `:${cacheKey}` : ''}`,
      resolve(process.env.LOCAL_OCR_CACHE_DIR || '.data/cache/ocr'),
      async (paths) => {
        signal?.throwIfAborted();
        directory = await mkdtemp(join(tmpdir(), 'plate-target-'));
        const requests = join(directory, 'requests.json');
        await writeFile(
          requests,
          JSON.stringify(paths.map((path) => ({ path, boxes }))),
          { mode: 0o600 },
        );
        const output = await run(
          binary,
          [script, '--model-dir', modelDirectory, '--requests', requests],
          { signal, windowsHide:true, timeout: 45000, maxBuffer: 2 * 1024 * 1024 },
        );
        const values = JSON.parse(output.stdout) as VisionResult[];
        if (
          !Array.isArray(values) ||
          values.length !== paths.length ||
          values.some(
            (value) =>
              !paths.includes(value.path) ||
              value.engine !== 'plate-aux' ||
              !Array.isArray(value.observations),
          )
        )
          throw Error('plate_aux_output_invalid');
        return values;
      },
    );
    signal?.throwIfAborted();
    const filtered = minConfidence !== undefined
      ? results.map(row => ({...row, minConfidence, observations: row.observations.filter(obs => obs.confidence >= minConfidence)}))
      : results;
    return { results: filtered, available: filtered.some((result) => !result.error) };
  } catch {
    signal?.throwIfAborted();
    return { results: [], available: false };
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
