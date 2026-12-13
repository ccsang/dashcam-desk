import { execFile } from 'node:child_process';
import { exactFrame } from './exact-frame.ts';

/** Local compression-loss screen. Thresholds do not establish human legibility. */
export function compareDetail(
  reference: Uint8Array,
  candidate: Uint8Array,
  width: number,
  height: number,
  ssimFloor = 0.8,
) {
  if (
    reference.length !== width * height ||
    candidate.length !== reference.length ||
    width < 16 ||
    height < 16
  )
    throw new Error('画质比较尺寸无效。');
  let informativeTiles = 0,
    degradedTiles = 0,
    minimumSimilarity = 1;
  const degradedRegions:Array<{x:number;y:number;width:number;height:number;similarity:number}>=[];
  // Small tiles prevent the sky/background from masking a damaged plate or road marking.
  for (let top = 0; top < height; top += 32)
    for (let left = 0; left < width; left += 32) {
      let n = 0,
        a = 0,
        b = 0,
        aa = 0,
        bb = 0,
        ab = 0;
      for (let y = top; y < Math.min(top + 32, height); y++)
        for (let x = left; x < Math.min(left + 32, width); x++) {
          const i = y * width + x,
            av = reference[i],
            bv = candidate[i];
          n++;
          a += av;
          b += bv;
          aa += av * av;
          bb += bv * bv;
          ab += av * bv;
        }
      const ma = a / n,
        mb = b / n,
        va = Math.max(0, aa / n - ma * ma),
        vb = Math.max(0, bb / n - mb * mb),
        covariance = ab / n - ma * mb;
      if (va < 100) continue;
      const similarity =
        ((2 * ma * mb + 6.5025) * (2 * covariance + 58.5225)) /
        ((ma * ma + mb * mb + 6.5025) * (va + vb + 58.5225));
      informativeTiles++;
      minimumSimilarity = Math.min(minimumSimilarity, similarity);
      if (similarity < ssimFloor) {
        degradedTiles++;
        degradedRegions.push({x:left/width,y:top/height,width:Math.min(32,width-left)/width,height:Math.min(32,height-top)/height,similarity});
      }
    }
  return {
    informativeTiles,
    degradedTiles,
    degradedRegions:degradedRegions.sort((a,b)=>a.similarity-b.similarity).slice(0,32),
    minimumSimilarity: informativeTiles ? minimumSimilarity : null,
    status:
      informativeTiles === 0
        ? ('unavailable' as const)
        : degradedTiles > 0
          ? ('degraded' as const)
          : ('passed' as const),
  };
}

function gray(
  jpeg: Buffer,
  width: number,
  height: number,
  ffmpeg: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      ffmpeg,
      [
        '-v',
        'error',
        '-i',
        'pipe:0',
        '-vf',
        `scale=${width}:${height},format=gray`,
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: width * height + 1024, timeout: 30_000, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(jpeg);
  });
}

/** Decode all requested normalized reference frames as raw luma in one pass. */
async function normalizedReferencesGray(
  ffmpeg: string,
  source: string,
  startOffset: number,
  frameIndices: readonly number[],
  width: number,
  height: number,
  targetFps = 30,
): Promise<Map<number, Buffer>> {
  const unique = [...new Set(frameIndices)].sort((a, b) => a - b);
  const result = new Map<number, Buffer>();
  if (!unique.length) return result;
  const frameBytes = width * height;
  const selectExpr = unique.map((idx) => `eq(n\\,${idx})`).join('+');
  const raw = await new Promise<Buffer>((resolve, reject) =>
    execFile(
      ffmpeg,
      [
        '-v',
        'error',
        '-ss',
        startOffset.toFixed(6),
        '-i',
        source,
        '-map',
        '0:v:0',
        '-vf',
        `fps=${targetFps}:start_time=0,select='${selectExpr}',scale=${width}:${height},format=gray`,
        '-fps_mode',
        'passthrough',
        '-frames:v',
        String(unique.length),
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: unique.length * frameBytes + 4096, timeout: 120_000, windowsHide: true },
      (error, stdout) =>
        error || stdout.length !== unique.length * frameBytes
          ? reject(error ?? new Error('无法生成帧率转换参考画面。'))
          : resolve(stdout),
    ),
  );
  unique.forEach((idx, position) => {
    result.set(idx, raw.subarray(position * frameBytes, (position + 1) * frameBytes));
  });
  return result;
}

export async function assessUploadQuality(
  ffmpeg: string,
  source: string,
  output: string,
  startOffset: number,
  offsets: readonly number[],
  width: number,
  height: number,
  normalizedToTargetFps = false,
  policy: { fps?: number; ssimFloor?: number } = {},
) {
  const fps = typeof policy.fps === 'number' && Number.isFinite(policy.fps) && policy.fps >= 1 ? Math.round(policy.fps) : 30;
  const ssimFloor = typeof policy.ssimFloor === 'number' && Number.isFinite(policy.ssimFloor) && policy.ssimFloor > 0 && policy.ssimFloor < 1 ? policy.ssimFloor : 0.8;
  const uniqueOffsets = [...new Set(offsets)];
  if (!uniqueOffsets.length) {
    return {
      method: 'native-resolution-tile-ssim-v1',
      threshold: ssimFloor,
      width,
      height,
      humanLegibilityVerified: false,
      frames: [],
      status: 'unavailable' as const,
    };
  }
  const uploadedFrames = await Promise.all(
    uniqueOffsets.map(async (offset) => ({
      offset,
      uploaded: await exactFrame(output, Math.max(0, offset - startOffset), ffmpeg),
    })),
  );
  const refGrayMap = normalizedToTargetFps
    ? await normalizedReferencesGray(
        ffmpeg,
        source,
        startOffset,
        uploadedFrames.map((item) => item.uploaded.frameIndex),
        width,
        height,
        fps,
      )
    : null;
  const frames = await Promise.all(
    uploadedFrames.map(async ({ offset, uploaded }) => {
      const sourceTime = startOffset + uploaded.offsetSeconds;
      const original = normalizedToTargetFps
        ? null
        : await exactFrame(source, sourceTime, ffmpeg);
      const [a, b] = await Promise.all([
        refGrayMap
          ? Promise.resolve(refGrayMap.get(uploaded.frameIndex)!)
          : gray(original!.jpeg, width, height, ffmpeg),
        gray(uploaded.jpeg, width, height, ffmpeg),
      ]);
      return {
        requestedSourceOffset: offset,
        comparedSourceOffset: original?.offsetSeconds ?? null,
        referenceMode: normalizedToTargetFps
          ? `encoder-matched-fps-${fps}`
          : 'original-frame',
        referenceOutputFrameIndex: uploaded.frameIndex,
        outputOffset: uploaded.offsetSeconds,
        ...compareDetail(a, b, width, height, ssimFloor),
      };
    }),
  );
  return {
    method: 'native-resolution-tile-ssim-v1',
    threshold: ssimFloor,
    width,
    height,
    humanLegibilityVerified: false,
    frames,
    status: frames.some((frame) => frame.status === 'degraded')
      ? ('degraded' as const)
      : frames.length && frames.every((frame) => frame.status === 'passed')
        ? ('passed' as const)
        : ('unavailable' as const),
  };
}
