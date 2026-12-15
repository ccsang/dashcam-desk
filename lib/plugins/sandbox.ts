import { pluginCrop } from './crop-jpeg.ts';
import { asRecord, externalPlaceSearch, externalReverseGeocode } from './external-geo.ts';
import { renderCaseSummary } from '../export/case-summary.ts';
import { RecipeSandbox } from './recipe-sandbox.ts';
import type { AnchorMediaFile, DesktopPluginManifest, EventAnchorCandidate, EventAnchorDetector, PlatformMaterial, PluginConfig, HostImageRef, HostTransport, PluginContext, PluginDefinition, SourceDevice } from './contracts.ts';
import type { VisionResult } from '../recognition/event-analyzer.ts';
import { hostTransport } from './host-transport.ts';
import { defaultClockPolicy } from './source-policy.ts';

const TIMEOUT = 5000;
const MEMORY = 32 * 1024 * 1024;
type CropInput = {frameId: string; cropBox: HostImageRef['cropBox']; width: number; height: number; jpegBase64: string};
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const methods = (manifest: DesktopPluginManifest) => [
  ...(manifest.provides.includes('source.device@1') ? ['detect', 'filenameTime', 'contextKey'] : []),
  ...(manifest.provides.includes('event.anchor@1') ? ['detectAnchors'] : []),
  ...(manifest.capabilities?.includes('reverse-geocode') ? ['reverseGeocode'] : []),
  ...(manifest.capabilities?.includes('place-search') ? ['placeSearch'] : []),
  ...(manifest.stages ? ['recognize'] : []),
];

async function invoke(source: string, manifest: DesktopPluginManifest, config: Readonly<PluginConfig>, operation: string,
  input: unknown, transport: HostTransport, hostSignal?: AbortSignal, images: CropInput[] = []) {
  const sandbox = new RecipeSandbox({memoryLimitBytes: MEMORY, timeoutMs: TIMEOUT,
    tools: operation !== '$probe' && manifest.allowedOrigins?.length ? [{name: 'request', async execute(args, {signal}) {
      if (typeof args.url !== 'string' || (args.method !== undefined && args.method !== 'GET' && args.method !== 'POST') ||
          (args.body !== undefined && typeof args.body !== 'string') || remaining-- <= 0)
        throw new Error('插件网络调用格式无效或超限。');
      // Credentials can only be substituted by a verified endpoint adapter. A
      // generic response could echo any credential to the sandbox.
      if ([args.url, args.body].some(value => typeof value === 'string' && /\{\{secret:|%7b/i.test(value)))
        throw new Error('该端点没有宿主验证的密钥代理。');
      let body = args.body;
      let includesCrop = false;
      if (args.imageFrameId !== undefined) {
        const image = images.find(image => image.frameId === args.imageFrameId);
        if (!image || args.method !== 'POST' || typeof args.imageField !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/iu.test(args.imageField))
          throw new Error('此请求没有授权裁切图。');
        try {body = JSON.stringify({...asRecord(body ? JSON.parse(body) : {}), [args.imageField]: image.jpegBase64});}
        catch {throw new Error('图像请求需要 JSON 对象。');}
        includesCrop = true;
      }
      return transport.request({url: args.url, method: args.method, body, includesCrop}, signal)
        .catch(() => {throw new Error('插件服务不可用或请求受限。');});
    }}] : [],
  });
  let remaining = 4;
  const signal = hostSignal ?? new AbortController().signal;
  const result = await sandbox.execute(`
    if (typeof process !== 'undefined' || typeof require !== 'undefined' ||
        typeof fetch !== 'undefined' || typeof Bun !== 'undefined') throw Error('isolation');
    const getConfig = load;
    const {input, config} = getConfig('call');
    const module = {exports:{}};
    await new Function('module', 'exports', ${JSON.stringify("'use strict';\n" + source)})(module,module.exports);
    const plugin = module.exports;
    if (!plugin || typeof plugin !== 'object' || !${JSON.stringify(methods(manifest))}.every(name =>
      Object.hasOwn(plugin,name) && typeof plugin[name] === 'function')) throw Error('entry');
    const name = ${JSON.stringify(operation)};
    if (name === '$probe') return true;
    if (name === 'healthCheck' && !Object.hasOwn(plugin,name)) return {ok:true};
    return await plugin[name](input, Object.freeze(config), Object.freeze({request:tools.request}));
  `, {signal, store: {call: {input, config}}});
  if (!result.ok) throw new Error(result.error.kind === 'timeout' ? '插件沙箱执行超时。' : '插件入口或沙箱执行失败。');
  return result.value;
}

async function externalImages(frames: HostImageRef[], maximum: number) {
  const allowed: CropInput[] = [];
  let total = 0;
  for (const frame of frames) {
    const jpeg = frame.cropBox && frame.getJpegBytes ? await frame.getJpegBytes() : undefined;
    if (!jpeg || !jpeg.length || jpeg.length > maximum || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) continue;
    total += jpeg.length;
    if (total > MAX_IMAGE_BYTES) break;
    const stripped = pluginCrop(jpeg);
    if (stripped) allowed.push({frameId: frame.frameId, cropBox: frame.cropBox, ...stripped});
  }
  return allowed;
}
function externalOcr(value: unknown, frames: HostImageRef[], pluginId: string): VisionResult[] {
  if (!Array.isArray(value) || value.length > frames.length) throw new Error('插件识别结果格式无效。');
  const used = new Set();
  return value.map(raw => {
    const row = asRecord(raw);
    const frame = typeof row.frameId === 'string' ? frames.find(entry => entry.frameId === row.frameId) : undefined;
    if (!frame || !Array.isArray(row.observations) || row.observations.length > 64 || used.has(frame.frameId))
      throw new Error('插件识别结果与授权图像不匹配。');
    used.add(frame.frameId);
    return {path: frame.tempPath, pluginId, engine: pluginId as `local.${string}`,  observations: row.observations.map(rawObservation => {
      const observation = asRecord(rawObservation);
      const box = asRecord(observation.bbox);
      const values = [box.x, box.y, box.width, box.height];
      if (typeof observation.text !== 'string' || observation.text.length > 128 || typeof observation.confidence !== 'number' ||
          !Number.isFinite(observation.confidence) || observation.confidence < 0 || observation.confidence > 1 ||
          values.some(n => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1))
        throw new Error('插件车牌候选格式无效。');
      const [x, y, width, height] = values as number[];
      if (!width || !height || x + width > 1.000001 || y + height > 1.000001) throw new Error('插件车牌框超出裁切范围。');
      return {text: observation.text, confidence: observation.confidence, box: {x, y: 1 - y - height, width, height}};
    })};
  });
}

export function sandboxDefinition(manifest: DesktopPluginManifest, source: string, customTransport?: HostTransport,
  transportOptions?: { allowLoopbackForTest?: boolean; ca?: string | Buffer }): PluginDefinition {
  const makeTransport = (secret: (key: string) => string | undefined) =>
    customTransport ?? hostTransport(manifest.allowedOrigins ?? [], {
      secretBindings: manifest.secretBindings,
      secret,
      allowLoopbackForTest: transportOptions?.allowLoopbackForTest,
      ca: transportOptions?.ca,
    });
  const call = (context: PluginContext, method: string, input: unknown, transport: HostTransport) =>
    invoke(source, manifest, context.config, method, input, transport);
  return {manifest, async apply(context) {
    const transport = makeTransport(context.secret);
    await call(context, '$probe', null, transport);
    const sourceDevice: SourceDevice | undefined = manifest.provides.includes('source.device@1') ? {
      detect: async (probe, signal) => await invoke(source, manifest, context.config, 'detect', probe, transport, signal) === true,
      async filenameTime(file, timeZone) {
        const value = await call(context, 'filenameTime', {...file, timeZone}, transport);
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return null;
        const time = new Date(value);
        return Number.isFinite(time.getTime()) ? time : null;
      },
      async contextKey(file) {
        const value = await call(context, 'contextKey', file, transport);
        return typeof value === 'string' && value.length <= 160 ? value : file.relativePath;
      },
      clock: defaultClockPolicy,
    } : undefined;
    const eventAnchor: EventAnchorDetector | undefined = manifest.provides.includes('event.anchor@1') ? {
      async detectAnchors(input, signal) {
        const files = input.files.slice(0, 5000);
        const byId = new Map<string, AnchorMediaFile>(files.map(file => [file.id, file]));
        const raw = await invoke(source, manifest, context.config, 'detectAnchors', {
          files,
          ...(input.selectedIds ? {selectedIds: [...input.selectedIds]} : {}),
        }, transport, signal);
        if (!Array.isArray(raw)) throw new Error('锚点插件返回值必须是数组。');
        const seen = new Set<string>();
        const results: EventAnchorCandidate[] = [];
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          const record = item as Record<string, unknown>;
          const mediaId = typeof record.mediaId === 'string' ? record.mediaId : '';
          const file = byId.get(mediaId);
          if (!file || seen.has(mediaId)) continue;
          const kind = record.kind === 'photo' || record.kind === 'video' ? record.kind : file.kind;
          if (kind !== file.kind) continue;
          seen.add(mediaId);
          const offset = typeof record.eventOffsetSeconds === 'number' && Number.isFinite(record.eventOffsetSeconds) && record.eventOffsetSeconds >= 0
            ? record.eventOffsetSeconds
            : undefined;
          results.push({
            kind,
            mediaId,
            ...(kind === 'video' && offset !== undefined ? {eventOffsetSeconds: offset} : {}),
            reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim().slice(0, 64) : manifest.id,
            ...(typeof record.label === 'string' && record.label.trim() ? {label: record.label.trim().slice(0, 64)} : {}),
          });
          if (results.length >= 2000) break;
        }
        return results;
      },
    } : undefined;
    const platformMaterial: PlatformMaterial | undefined = manifest.provides.includes('platform.material@1') && manifest.materialSpec ? {
      channel: manifest.materialSpec.channel,
      requireReadablePlate: manifest.materialSpec.requireReadablePlate,
      requireGps: manifest.materialSpec.requireGps,
      evidenceRoles: ['before', 'during', 'after'],
      maxBytes: manifest.materialSpec.maxBytes ?? undefined,
      maxFps: manifest.materialSpec.maxFps,
      maxDurationSeconds: manifest.materialSpec.maxDurationSeconds,
      minDurationSeconds: manifest.materialSpec.minDurationSeconds,
      minVideoBitrate1080p: manifest.materialSpec.minVideoBitrate1080p,
      ssimFloor: manifest.materialSpec.ssimFloor,
      audioBitrate: manifest.materialSpec.audioBitrate,
      codecs: manifest.materialSpec.codecs,
      coordinates: manifest.materialSpec.coordinates,
      deadlineMs: manifest.materialSpec.deadlineMs,
      renderReport(summary, note) {
        const base = renderCaseSummary(summary);
        const footer = manifest.materialSpec?.reportFooter ? `\n${manifest.materialSpec.reportFooter}` : '';
        const extra = note ? `\n备注：${note}` : '';
        return `${base}${footer}${extra}\n`;
      },
    } : undefined;
    return {extensions: {
      ...(sourceDevice ? {'source.device@1': sourceDevice} : {}),
      ...(eventAnchor ? {'event.anchor@1': eventAnchor} : {}),
      ...(platformMaterial ? {'platform.material@1': platformMaterial} : {}),
      ...(manifest.capabilities ? {'geo.provider@1': {
        ...(manifest.capabilities.includes('place-search') ? {placeSearch: async input => externalPlaceSearch(await call(context, 'placeSearch', input, transport), manifest)} : {}),
        ...(manifest.capabilities.includes('reverse-geocode') ? {reverseGeocode: async input => externalReverseGeocode(await call(context, 'reverseGeocode', input, transport), manifest)} : {}),
      }} : {}),
      ...(manifest.stages ? {'plate.recognizer@1': {async recognize({stage, frames, signal}) {
        const allowed = manifest.imageAccess ? await externalImages(frames, manifest.imageAccess.maxBytesPerFrame) : [];
        if (manifest.consumesImage && !allowed.length) return {results: [], partialErrors: ['当前识别阶段没有已授权的裁切图。']};
        const result = await invoke(source, manifest, context.config, 'recognize', {stage, frames: allowed}, transport, signal, allowed);
        const permitted = frames.filter(frame => allowed.some(image => image.frameId === frame.frameId));
        return {results: externalOcr(result, permitted, manifest.id),
          ...(allowed.length < frames.length ? {partialErrors: ['部分帧超出插件裁切图授权。']} : {})};
      }}} : {}),
    }};
  }, async healthCheck(context) {
    const transport = makeTransport(context.secret);
    const result = asRecord(await call(context, 'healthCheck', null, transport));
    return {ok: result.ok === true, message: result.ok === true ? '插件可用。' : '插件的可用性检查失败。'};
  }};
}
