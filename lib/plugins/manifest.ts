import { createHash } from 'node:crypto';
import Ajv from 'ajv';
import { isIP } from 'node:net';
import { binaryPlatformKeys, coordinateSystems, extensionPoints, geoCapabilities, plateStages, type DesktopPluginManifest,
  type PluginConfig, type PluginPermissions } from './contracts.ts';

export const ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/u;
const keyPattern = '^[a-zA-Z][a-zA-Z0-9_]{0,39}$';
const semver = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/u;
const range = /^(\^|~)?(0|[1-9]\d{0,7})(?:\.(0|[1-9]\d{0,7})(?:\.(0|[1-9]\d{0,7}))?)?$/u;
const ajv = new Ajv({allErrors: true, ownProperties: true, allowUnionTypes: true});
const text = (maxLength: number) => ({type: 'string', minLength: 1, maxLength});
const list = (items: object, maxItems: number) => ({type: 'array', items, maxItems, uniqueItems: true});
const object = (properties: object, required: string[] = []) => ({type: 'object', properties, required, additionalProperties: false});
const configField = object({
  type: {enum: ['string', 'integer', 'number', 'boolean']}, title: text(80),
  default: {type: ['string', 'number', 'boolean']}, enum: list({type: ['string', 'number', 'boolean']}, 16),
  minimum: {type: 'number'}, maximum: {type: 'number'},
  minLength: {type: 'integer', minimum: 0, maximum: 1024}, maxLength: {type: 'integer', minimum: 0, maximum: 1024},
  pattern: text(80),
}, ['type', 'title']);
const materialSpecSchema = object({
  channel: {...text(48), pattern: '^[a-z0-9][a-z0-9_-]{0,47}$'},
  requireReadablePlate: {type: 'boolean'},
  requireGps: {type: 'boolean'},
  maxBytes: {type: ['integer', 'null'], minimum: 100_000, maximum: 10_000_000_000},
  maxFps: {type: 'integer', minimum: 1, maximum: 120},
  maxDurationSeconds: {type: 'number', minimum: 1, maximum: 3600},
  minDurationSeconds: {type: 'number', minimum: 0.1, maximum: 600},
  minVideoBitrate1080p: {type: 'integer', minimum: 250_000, maximum: 50_000_000},
  ssimFloor: {type: 'number', minimum: 0.5, maximum: 0.99},
  audioBitrate: {type: 'integer', minimum: 32_000, maximum: 320_000},
  codecs: {...list({enum: ['h264', 'hevc']}, 2), minItems: 1},
  coordinates: {enum: coordinateSystems},
  deadlineMs: {type: 'integer', minimum: 60_000, maximum: 365 * 24 * 60 * 60 * 1000},
  reportFooter: text(240),
}, ['channel', 'requireReadablePlate', 'maxFps', 'codecs', 'coordinates']);
const secretBindingSchema = object({
  slot: {type: 'string', pattern: keyPattern},
  origin: text(256),
  in: {enum: ['header', 'query']},
  name: {...text(64), pattern: '^[A-Za-z0-9_-]{1,64}$'},
  prefix: {type: 'string', minLength: 1, maxLength: 32},
}, ['slot', 'origin', 'in', 'name']);
const forbiddenSecretHeaders = new Set([
  'host', 'cookie', 'set-cookie', 'content-length', 'transfer-encoding', 'connection', 'proxy-authorization',
]);
const onboardingStepSchema = object({
  title: text(80),
  detail: text(320),
  emphasis: text(240),
}, ['title', 'detail']);
const onboardingPathHintSchema = object({
  platform: {enum: ['darwin', 'win32']},
  label: text(80),
  path: text(320),
  pasteShortcut: text(40),
  note: text(240),
}, ['platform', 'label', 'path']);
const onboardingSchema = object({
  prereqTitle: text(120),
  prereqSteps: {type: 'array', items: onboardingStepSchema, minItems: 1, maxItems: 8},
  prereqWarnings: {type: 'array', items: text(320), maxItems: 8},
  pathHints: {type: 'array', items: onboardingPathHintSchema, maxItems: 6},
  postSuccessTips: {type: 'array', items: text(320), maxItems: 8},
  supportsDirectoryPick: {type: 'boolean'},
  supportsAutoProfile: {type: 'boolean'},
}, ['prereqSteps']);
const binaryMapSchema = object({
  'darwin-arm64': text(160),
  'darwin-x64': text(160),
  'win32-x64': text(160),
});

const validate = ajv.compile<DesktopPluginManifest>(object({
  id: {...text(100), pattern: ID_PATTERN.source}, name: text(80), version: {...text(28), pattern: semver.source},
  description: text(240),
  platforms: {...list({enum: ['darwin', 'win32']}, 2), minItems: 1},
  hostApi: {const: '^1.0'}, runtime: {enum: ['builtin', 'quickjs-wasm', 'trusted-local', 'trusted-signed']},
  access: {enum: ['public', 'licensed']},
  licenseUrl: text(256),
  binary: binaryMapSchema,
  provides: {...list({enum: extensionPoints}, 7), minItems: 1},
  requires: {type: 'object', maxProperties: 16, propertyNames: {pattern: ID_PATTERN.source}, additionalProperties: {...text(30), pattern: range.source}},
  defaultPriority: {type: 'integer', minimum: 0, maximum: 10_000},
  allowedOrigins: list(text(256), 8), secretSlots: list(object({key: {type: 'string', pattern: keyPattern}, label: text(80), required: {type: 'boolean'}}, ['key', 'label']), 8),
  secretBindings: {type: 'array', items: secretBindingSchema, maxItems: 16},
  imageAccess: object({scope: {const: 'selected-crops-only'}, maxBytesPerFrame: {type: 'integer', minimum: 1, maximum: 2 * 1024 * 1024}}, ['scope', 'maxBytesPerFrame']),
  configSchema: object({type: {const: 'object'}, properties: {type: 'object', maxProperties: 24,
    propertyNames: {pattern: keyPattern}, additionalProperties: configField}, additionalProperties: {const: false}, required: list({type: 'string', pattern: keyPattern}, 24)},
  ['type', 'properties', 'additionalProperties']),
  entry: text(160), minHostVersion: {...text(28), pattern: semver.source},
  publisher: object({id: text(100), keyId: text(100)}, ['id']), signature: {...text(100), pattern: '^[A-Za-z0-9+/]{86}==$'},
  capabilities: {...list({enum: geoCapabilities}, 2), minItems: 1}, coordinateSystem: {enum: coordinateSystems}, needsNetwork: {type: 'boolean'},
  stages: {...list({enum: plateStages}, 4), minItems: 1}, acceptsTargetBoxes: {type: 'boolean'}, supportsRangeScan: {type: 'boolean'}, consumesImage: {type: 'boolean'},
  materialSpec: materialSpecSchema,
  onboarding: onboardingSchema,
}, ['id', 'name', 'version', 'hostApi', 'runtime', 'provides', 'configSchema']));

export function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
export function satisfiesVersion(version: string, constraint: string): boolean {
  const match = range.exec(constraint);
  if (!match || !semver.test(version)) return false;
  const [, operator, major, minor, patch] = match;
  const [a, b, c] = version.split('.').map(Number);
  const minimum = `${major}.${minor ?? 0}.${patch ?? 0}`;
  if (compareVersions(version, minimum) < 0 || a !== Number(major)) return false;
  if (operator === '^' && a > 0) return true;
  if (minor !== undefined && b !== Number(minor)) return false;
  if ((operator === '~' || (operator === '^' && b > 0)) || patch === undefined) return true;
  return c === Number(patch);
}

export function publicHttpsOrigin(value: string, allowLoopbackForTest = false): URL {
  let url: URL;
  try {url = new URL(value);} catch {throw new Error('插件域名必须是精确 HTTPS origin。');}
  const host = url.hostname;
  if (allowLoopbackForTest && url.origin === value && url.protocol === 'https:' &&
      ['127.0.0.1', 'localhost'].includes(host) && !url.username && !url.password) {
    return url;
  }
  if (url.origin !== value || url.protocol !== 'https:' || (url.port && url.port !== '443') ||
      url.username || url.password || isIP(host.replace(/^\[|\]$/gu, '')) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/u.test(host) ||
      /\.(local|localhost|internal|lan|home|onion|invalid)$/u.test(host))
    throw new Error('插件域名须使用精确公网 HTTPS origin。');
  return url;
}

export function supportsPlatform(manifest: DesktopPluginManifest, platform: NodeJS.Platform): boolean {
  return !manifest.platforms || manifest.platforms.some(value => value === platform);
}

export function currentBinaryPlatformKey(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): typeof binaryPlatformKeys[number] | undefined {
  const candidate = `${platform}-${arch}`;
  return (binaryPlatformKeys as readonly string[]).includes(candidate)
    ? (candidate as typeof binaryPlatformKeys[number])
    : undefined;
}

export function validateManifest(
  value: unknown,
  hostVersion: string,
  external = false,
  allowLoopbackForTest = false,
  allowTrustedSigned = false,
): DesktopPluginManifest {
  if (!validate(value)) throw new Error('插件清单无效或宿主 API 不兼容。');
  const geo = value.provides.includes('geo.provider@1');
  const plate = value.provides.includes('plate.recognizer@1');
  const material = value.provides.includes('platform.material@1');
  const transport = value.provides.includes('platform.transport@1');
  if (value.minHostVersion && compareVersions(hostVersion, value.minHostVersion) < 0)
    throw new Error(`插件需要 MyGo ${value.minHostVersion} 或更新版本。`);
  const validExternalId = value.id.startsWith('local.') ||
    Boolean(value.publisher?.id && !value.id.startsWith('builtin.') && value.id.startsWith(`${value.publisher.id}.`));
  if (external) {
    if (!validExternalId) throw new Error('外部插件包必须使用合规的命名空间前缀。');
    if (value.runtime === 'trusted-signed') {
      if (!allowTrustedSigned || !value.publisher?.id || !value.publisher?.keyId || !value.binary || !Object.keys(value.binary).length) {
        throw new Error('官方签名原生插件缺少发布者签名声明或二进制入口。');
      }
      if (value.provides.some(point => !['platform.material@1', 'platform.transport@1'].includes(point))) {
        throw new Error('签名原生扩展当前仅用于平台规则与提交适配器。');
      }
      if (transport && !material) throw new Error('签名提交插件需同时提供平台材料规则。');
    } else if (
      value.runtime !== 'quickjs-wasm' ||
      !value.entry ||
      value.provides.some(point => !['source.device@1', 'event.anchor@1', 'platform.material@1', 'geo.provider@1', 'plate.recognizer@1'].includes(point))
    ) {
      throw new Error('本地包只允许 QuickJS 设备、锚点、平台规则、地理和车牌插件。');
    }
  }
  if (value.licenseUrl) publicHttpsOrigin(new URL(value.licenseUrl).origin, allowLoopbackForTest);
  if ((geo !== Boolean(value.capabilities && value.coordinateSystem)) || (!geo && (value.capabilities || value.coordinateSystem)) ||
      (plate !== Boolean(value.stages)) || (plate && (value.supportsRangeScan === undefined || value.consumesImage === undefined)) ||
      (!plate && value.acceptsTargetBoxes !== undefined) ||
      (value.supportsRangeScan && !value.stages?.some(stage => stage === 'full-frame' || stage === 'scene-ocr')) ||
      (!material && value.materialSpec !== undefined) || (external && material && !value.materialSpec) ||
      (!transport && value.onboarding !== undefined))
    throw new Error('插件能力与扩展点声明不匹配。');
  if (value.materialSpec?.minDurationSeconds !== undefined && value.materialSpec.maxDurationSeconds !== undefined &&
      value.materialSpec.minDurationSeconds > value.materialSpec.maxDurationSeconds)
    throw new Error('平台最小时长不能大于最大时长。');
  const judgment = value.provides.includes('analysis.judgment@1');
  if ((value.allowedOrigins?.length || value.secretSlots?.length || value.secretBindings?.length) &&
      !geo && !plate && !judgment && !value.provides.includes('platform.transport@1'))
    throw new Error('此扩展点无法申请网络或密钥权限。');
  if ((value.imageAccess && !plate && !judgment) || (external && plate && value.consumesImage !== Boolean(value.imageAccess)))
    throw new Error('图像权限与插件能力不匹配。');
  if (value.requires && Object.hasOwn(value.requires, value.id)) throw new Error('插件不能依赖自身。');
  if (new Set(value.secretSlots?.map(slot => slot.key)).size !== (value.secretSlots?.length ?? 0)) throw new Error('密钥槽位重复。');
  const origins = value.allowedOrigins ?? [];
  for (const origin of origins) publicHttpsOrigin(origin, allowLoopbackForTest);
  if (value.secretBindings?.length) {
    const slotKeys = new Set((value.secretSlots ?? []).map(slot => slot.key));
    const originSet = new Set(origins);
    for (const binding of value.secretBindings) {
      if (!slotKeys.has(binding.slot) || !originSet.has(binding.origin))
        throw new Error('密钥绑定必须引用已声明的密钥槽和允许域名。');
      if (binding.in === 'header' && forbiddenSecretHeaders.has(binding.name.toLowerCase()))
        throw new Error('密钥绑定禁止使用受限 HTTP 请求头。');
    }
  }
  if (external && value.secretSlots?.length) {
    const boundSlots = new Set((value.secretBindings ?? []).map(binding => binding.slot));
    if (!origins.length || value.secretSlots.some(slot => !boundSlots.has(slot.key)))
      throw new Error('外部插件暂不支持密钥槽未绑定允许域名。');
  }
  for (const [key, field] of Object.entries(value.configSchema.properties)) {
    if (['constructor', 'prototype', '__proto__'].includes(key) || (external && field.pattern))
      throw new Error('配置字段包含受限键或正则。');
    if (field.default !== undefined && !validateConfigValue(field, field.default)) throw new Error('配置默认值无效。');
  }
  if (value.configSchema.required?.some(key => !Object.hasOwn(value.configSchema.properties, key)))
    throw new Error('配置必填字段无效。');
  return value;
}

function validateConfigValue(field: DesktopPluginManifest['configSchema']['properties'][string], value: unknown): value is PluginConfig[string] {
  if (field.enum && !field.enum.includes(value as PluginConfig[string])) return false;
  if (field.type === 'boolean') return typeof value === 'boolean';
  if (field.type === 'string') return typeof value === 'string' && value.length >= (field.minLength ?? 0) &&
    value.length <= (field.maxLength ?? 1024) && (!field.pattern || new RegExp(field.pattern, 'u').test(value));
  return typeof value === 'number' && Number.isFinite(value) && (field.type !== 'integer' || Number.isSafeInteger(value)) &&
    value >= (field.minimum ?? -Infinity) && value <= (field.maximum ?? Infinity);
}
export function validateConfig(manifest: DesktopPluginManifest, input: unknown, partial = false): PluginConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('插件配置必须是对象。');
  const values = Object.entries(input);
  for (const [key, value] of values) {
    const fields = manifest.configSchema.properties;
    if (!Object.hasOwn(fields, key) || !validateConfigValue(fields[key], value)) throw new Error(`配置项无效：${Object.hasOwn(fields, key) ? fields[key].title : '未知字段'}。`);
  }
  const result = Object.fromEntries(Object.entries(manifest.configSchema.properties)
    .filter(([, field]) => field.default !== undefined).map(([key, field]) => [key, field.default!]));
  for (const [key, value] of values) result[key] = value as PluginConfig[string];
  if (!partial) for (const key of manifest.configSchema.required ?? []) {
    if (!Object.hasOwn(result, key)) throw new Error(`缺少配置：${manifest.configSchema.properties[key].title}。`);
  }
  return result;
}
export function compatibleConfig(manifest: DesktopPluginManifest, config: PluginConfig) {
  return validateConfig(manifest, Object.fromEntries(Object.entries(config).filter(([key, value]) =>
    Object.hasOwn(manifest.configSchema.properties, key) && validateConfigValue(manifest.configSchema.properties[key], value))), true);
}
export const configFingerprint = (config: PluginConfig) => createHash('sha256')
  .update(JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
export function permissions(manifest: DesktopPluginManifest): PluginPermissions {
  return {allowedOrigins: manifest.allowedOrigins ?? [], secretSlots: manifest.secretSlots ?? [],
    ...(manifest.secretBindings?.length ? {secretBindings: manifest.secretBindings} : {}),
    ...(manifest.imageAccess ? {imageAccess: manifest.imageAccess} : {})};
}
