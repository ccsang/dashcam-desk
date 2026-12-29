import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import Ajv from 'ajv';
import type { DesktopExtensionPoint, DesktopPluginManifest, PluginAccessKind, PluginLicenseSummary, PluginPackagePreview, PluginPermissions } from './contracts.ts';
import { isDeniedAddress } from './host-transport.ts';
import { compareVersions, currentBinaryPlatformKey, permissions, publicHttpsOrigin, supportsPlatform, validateManifest } from './manifest.ts';
import { packageHash, readPackageFiles, safePackageName } from './package-files.ts';
import type { PluginRegistry } from './registry.ts';
import { canonicalCatalogPayload, canonicalPackagePayload, DEFAULT_TRUSTED_PUBLISHERS, parseLicenseTokenPayload, verifyEd25519Payload } from './signature.ts';
import type { PluginSourceRecord } from './store.ts';
import { writePrivateJson } from '../storage/secure-file.ts';
import { isDesktopTest } from '../runtime/desktop-test.ts';
import { resolveLicenseApplyUrl } from './license-url.ts';
export { resolveLicenseApplyUrl } from './license-url.ts';

const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_ARCHIVE_BYTES = 24 * 1024 * 1024 + 256 * 1024;
const CATALOG_TIMEOUT_MS = 10_000;
const ARCHIVE_TIMEOUT_MS = 20_000;
const OFFICIAL_DEFAULT_SOURCE_ID = 'official';
const OFFICIAL_DEFAULT_URL = 'https://plugins.xxstudio.xyz/catalog.json';

export interface CatalogVersionEntry {
  version: string;
  hostApi: '^1.0';
  minHostVersion?: string;
  platforms?: Array<'darwin' | 'win32'>;
  runtime: 'quickjs-wasm' | 'trusted-signed';
  access?: PluginAccessKind;
  licenseUrl?: string;
  provides: DesktopExtensionPoint[];
  description?: string;
  archiveUrl: string;
  archiveBytes: number;
  archiveSha256: string;
  contentHash: string;
  permissionsSummary: PluginPermissions;
  publisher: {id: string; keyId: string};
  signature: string;
  compatible?: boolean;
  incompatibleReason?: string;
}
export interface CatalogPackageItem {
  sourceId: string;
  sourceName: string;
  id: string;
  name: string;
  description?: string;
  latestVersion: string;
  access?: PluginAccessKind;
  licenseUrl?: string;
  licenseApplyUrl?: string;
  licenseStatus?: PluginLicenseSummary;
  installedVersion?: string;
  installedHash?: string;
  hasUpdate?: boolean;
  revoked?: boolean;
  versions: CatalogVersionEntry[];
}
interface RemoteCatalogDocument {
  schemaVersion: 1;
  catalogId: string;
  generatedAt: string;
  expiresAt: string;
  publisher: {id: string; keyId: string};
  signature: string;
  revokedHashes?: Array<{contentHash: string; reason?: string; revokedAt?: string}>;
  packages: Array<{
    id: string;
    name: string;
    description?: string;
    latestVersion: string;
    versions: Array<Omit<CatalogVersionEntry, 'compatible' | 'incompatibleReason'>>;
  }>;
}
interface CatalogCacheFile {
  schemaVersion: 1;
  catalogs: Record<string, {
    sourceId: string;
    sourceName: string;
    fetchedAt: string;
    catalogId: string;
    expiresAt: string;
    publisher: {id: string; keyId: string};
    packages: CatalogPackageItem[];
  }>;
}
export interface CatalogQueryResult {
  packages: CatalogPackageItem[];
  sources: PluginSourceRecord[];
  offline: boolean;
  cachedAt?: string;
  staleReason?: string;
  remoteReady: boolean;
}

const ajv = new Ajv({allErrors: true, ownProperties: true, allowUnionTypes: true});
const hexSha256 = {type: 'string', pattern: '^[a-f0-9]{64}$'};
const validateCatalogDoc = ajv.compile<RemoteCatalogDocument>({
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'catalogId', 'generatedAt', 'expiresAt', 'publisher', 'signature', 'packages'],
  properties: {
    schemaVersion: {const: 1},
    catalogId: {type: 'string', minLength: 1, maxLength: 80},
    generatedAt: {type: 'string', minLength: 10, maxLength: 64},
    expiresAt: {type: 'string', minLength: 10, maxLength: 64},
    publisher: {
      type: 'object', additionalProperties: false, required: ['id', 'keyId'],
      properties: {id: {type: 'string', minLength: 1, maxLength: 80}, keyId: {type: 'string', minLength: 1, maxLength: 100}},
    },
    signature: {type: 'string', pattern: '^[A-Za-z0-9+/]{86}==$'},
    revokedHashes: {
      type: 'array', maxItems: 500,
      items: {
        type: 'object', additionalProperties: false, required: ['contentHash'],
        properties: {
          contentHash: hexSha256,
          reason: {type: 'string', maxLength: 200},
          revokedAt: {type: 'string', maxLength: 64},
        },
      },
    },
    packages: {
      type: 'array', maxItems: 200,
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'name', 'latestVersion', 'versions'],
        properties: {
          id: {type: 'string', minLength: 3, maxLength: 100},
          name: {type: 'string', minLength: 1, maxLength: 80},
          description: {type: 'string', maxLength: 240},
          latestVersion: {type: 'string', minLength: 5, maxLength: 28},
          access: {enum: ['public', 'licensed']},
          licenseUrl: {type: 'string', maxLength: 512},
          versions: {
            type: 'array', minItems: 1, maxItems: 32,
            items: {
              type: 'object', additionalProperties: false,
              required: ['version', 'hostApi', 'runtime', 'provides', 'archiveUrl', 'archiveBytes', 'archiveSha256', 'contentHash', 'permissionsSummary', 'publisher', 'signature'],
              properties: {
                version: {type: 'string', minLength: 5, maxLength: 28},
                hostApi: {const: '^1.0'},
                minHostVersion: {type: 'string', maxLength: 28},
                platforms: {type: 'array', items: {enum: ['darwin', 'win32']}, maxItems: 2},
                runtime: {enum: ['quickjs-wasm', 'trusted-signed']},
                access: {enum: ['public', 'licensed']},
                licenseUrl: {type: 'string', maxLength: 512},
                provides: {type: 'array', items: {type: 'string'}, minItems: 1, maxItems: 6},
                description: {type: 'string', maxLength: 240},
                archiveUrl: {type: 'string', minLength: 10, maxLength: 512},
                archiveBytes: {type: 'integer', minimum: 1, maximum: MAX_ARCHIVE_BYTES},
                archiveSha256: hexSha256,
                contentHash: hexSha256,
                permissionsSummary: {type: 'object'},
                publisher: {
                  type: 'object', additionalProperties: false, required: ['id', 'keyId'],
                  properties: {id: {type: 'string', minLength: 1, maxLength: 80}, keyId: {type: 'string', minLength: 1, maxLength: 100}},
                },
                signature: {type: 'string', pattern: '^[A-Za-z0-9+/]{86}==$'},
              },
            },
          },
        },
      },
    },
  },
});

export class PluginCatalogService {
  private readonly registry: PluginRegistry;
  private readonly cachePath: string;
  constructor(registry: PluginRegistry) {
    this.registry = registry;
    this.cachePath = join(registry.pluginsBasePath, 'catalog-cache.json');
    this.ensureDefaultSource();
  }
  private ensureDefaultSource() {
    const existing = this.registry.pluginStore.sources();
    const official = existing.find(source => source.id === OFFICIAL_DEFAULT_SOURCE_ID);
    if (official && !official.url.endsWith('.invalid/catalog.json')) return;
    this.registry.pluginStore.saveSource({
      id: OFFICIAL_DEFAULT_SOURCE_ID,
      name: 'xxstudio 官方插件目录',
      url: OFFICIAL_DEFAULT_URL,
      trustedKeyIds: Object.keys(DEFAULT_TRUSTED_PUBLISHERS),
      enabled: official?.url.endsWith('.invalid/catalog.json') ? true : official?.enabled ?? true,
      builtin: true,
      updatedAt: new Date().toISOString(),
    });
  }
  private trustedPublishers(): Readonly<Record<string, string>> {
    return this.registry.trustedPublishers ?? DEFAULT_TRUSTED_PUBLISHERS;
  }
  private validateSourceUrl(rawUrl: string): URL {
    let url: URL;
    try {url = new URL(rawUrl);} catch {throw new Error('目录源地址无效，必须为精确 HTTPS URL。');}
    if (this.registry.allowLoopbackForTest && url.protocol === 'https:' && ['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return url;
    }
    publicHttpsOrigin(url.origin);
    if (url.username || url.password || url.hash) throw new Error('目录源地址禁止包含凭据或片段。');
    return url;
  }
  sources(): PluginSourceRecord[] {
    return this.registry.pluginStore.sources();
  }
  upsertSource(input: {id?: unknown; name?: unknown; url?: unknown; trustedKeyIds?: unknown; enabled?: unknown}) {
    const id = typeof input.id === 'string' && /^[a-z0-9][a-z0-9_-]{1,47}$/u.test(input.id) ? input.id : '';
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : '';
    const url = typeof input.url === 'string' ? this.validateSourceUrl(input.url).toString() : '';
    if (!id || !name || !url) throw new Error('目录源信息不完整。');
    const existing = this.registry.pluginStore.sources().find(item => item.id === id);
    if (existing?.builtin && input.url !== undefined && input.url !== existing.url)
      throw new Error('内置默认源地址不可修改，请新增自定义可信源。');
    const trustedKeyIds = Array.isArray(input.trustedKeyIds)
      ? input.trustedKeyIds.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).slice(0, 16)
      : existing?.trustedKeyIds ?? [];
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true;
    const record: PluginSourceRecord = {
      id,
      name,
      url: existing?.builtin ? existing.url : url,
      trustedKeyIds,
      enabled,
      builtin: existing?.builtin ?? false,
      etag: existing?.etag,
      lastFetchedAt: existing?.lastFetchedAt,
      lastError: existing?.lastError,
      updatedAt: new Date().toISOString(),
    };
    this.registry.pluginStore.saveSource(record);
    return this.sources();
  }
  removeSource(id: string) {
    const existing = this.registry.pluginStore.sources().find(item => item.id === id);
    if (!existing) throw new Error('找不到目录源。');
    if (existing.builtin) throw new Error('内置默认目录源不可删除，可以停用。');
    this.registry.pluginStore.removeSource(id);
    const cache = this.readCache();
    delete cache.catalogs[id];
    writePrivateJson(this.cachePath, `${this.cachePath}.${randomUUID()}.tmp`, cache);
    return this.sources();
  }
  private readCache(): CatalogCacheFile {
    try {
      if (!existsSync(this.cachePath)) return {schemaVersion: 1, catalogs: {}};
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as CatalogCacheFile;
      if (parsed?.schemaVersion === 1 && parsed.catalogs && typeof parsed.catalogs === 'object') return parsed;
    } catch { /* Treat corrupt derived cache as empty. */ }
    return {schemaVersion: 1, catalogs: {}};
  }
  private async requestRemote(rawUrl: string, headers: Record<string, string>, maxBytes: number, timeoutMs: number): Promise<{
    status: number;
    etag?: string;
    body?: Buffer;
  }> {
    const target = this.validateSourceUrl(rawUrl);
    const isTestLoopback = Boolean(this.registry.allowLoopbackForTest && ['127.0.0.1', 'localhost'].includes(target.hostname));
    if (isDesktopTest() && !isTestLoopback) throw new Error('隔离测试已阻止访问外部市场源。');
    const {address, family} = isTestLoopback
      ? {address: '127.0.0.1', family: 4 as const}
      : await lookup(target.hostname, {family: 4});
    if (!isTestLoopback && isDeniedAddress(address)) throw new Error('目录源解析到受限网络地址。');
    return new Promise((resolve, reject) => {
      const req = httpsRequest(target, {
        method: 'GET',
        family,
        ...(this.registry.testCa ? {ca: this.registry.testCa} : {}),
        lookup: (_host, _options, callback) => callback(null, address, family),
        agent: false,
        headers: {accept: 'application/json, application/zip', ...headers},
        signal: AbortSignal.timeout(timeoutMs),
      }, response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new Error('禁止跨源或目录 HTTP 重定向。'));
          return;
        }
        if (status === 304) {
          response.resume();
          resolve({status: 304, etag: typeof response.headers.etag === 'string' ? response.headers.etag : undefined});
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new Error(`目录源返回 HTTP ${status}。`));
          return;
        }
        let total = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            response.destroy(new Error('目录响应超出安全大小上限。'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => resolve({
          status,
          etag: typeof response.headers.etag === 'string' ? response.headers.etag : undefined,
          body: Buffer.concat(chunks),
        }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  private async postRemoteJson(
    rawUrl: string,
    payload: unknown,
    bearerToken?: string,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const target = this.validateSourceUrl(rawUrl);
    const isTestLoopback = Boolean(this.registry.allowLoopbackForTest && ['127.0.0.1', 'localhost'].includes(target.hostname));
    if (isDesktopTest() && !isTestLoopback) throw new Error('隔离测试已阻止访问外部市场源。');
    const { address, family } = isTestLoopback
      ? { address: '127.0.0.1', family: 4 as const }
      : await lookup(target.hostname, { family: 4 });
    if (!isTestLoopback && isDeniedAddress(address)) throw new Error('市场服务解析到受限网络地址。');
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8');
    return new Promise((resolve, reject) => {
      const req = httpsRequest(target, {
        method: 'POST',
        family,
        ...(this.registry.testCa ? { ca: this.registry.testCa } : {}),
        lookup: (_host, _options, callback) => callback(null, address, family),
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': String(encoded.length),
          accept: 'application/json',
          ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
        },
        signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
      }, response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new Error('禁止市场授权接口重定向。'));
          return;
        }
        let total = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_CATALOG_BYTES) {
            response.destroy(new Error('市场响应超出安全大小上限。'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
            resolve({ status, json: parsed && typeof parsed === 'object' ? parsed : {} });
          } catch {
            reject(new Error(`市场接口返回无法解析（HTTP ${status}）。`));
          }
        });
      });
      req.on('error', reject);
      req.end(encoded);
    });
  }
  private async downloadArchive(rawUrl: string, archivePath: string, expectedBytes: number, bearerToken?: string): Promise<string> {
    const target = this.validateSourceUrl(rawUrl);
    const isTestLoopback = Boolean(this.registry.allowLoopbackForTest && ['127.0.0.1', 'localhost'].includes(target.hostname));
    if (isDesktopTest() && !isTestLoopback) throw new Error('隔离测试已阻止访问外部市场源。');
    const {address, family} = isTestLoopback
      ? {address: '127.0.0.1', family: 4 as const}
      : await lookup(target.hostname, {family: 4});
    if (!isTestLoopback && isDeniedAddress(address)) throw new Error('插件下载地址解析到受限地址。');
    const limit = Math.min(MAX_ARCHIVE_BYTES, Math.max(expectedBytes, 1));
    return new Promise((resolve, reject) => {
      const req = httpsRequest(target, {
        method: 'GET',
        family,
        ...(this.registry.testCa ? {ca: this.registry.testCa} : {}),
        lookup: (_host, _options, callback) => callback(null, address, family),
        agent: false,
        headers: {
          ...(bearerToken ? { authorization: `Bearer ${bearerToken}` } : {}),
        },
        signal: AbortSignal.timeout(ARCHIVE_TIMEOUT_MS),
      }, response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new Error('插件下载禁止 HTTP 重定向。'));
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new Error(`插件下载返回 HTTP ${status}。`));
          return;
        }
        const sha = createHash('sha256');
        const out = createWriteStream(archivePath, {flags: 'wx', mode: 0o600});
        let received = 0;
        let settled = false;
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          response.destroy();
          out.destroy();
          reject(err);
        };
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > limit) {
            fail(new Error('插件下载体积超出限制。'));
            return;
          }
          sha.update(chunk);
          out.write(chunk);
        });
        response.on('error', err => fail(err));
        out.on('error', err => fail(err));
        response.on('end', () => {
          out.end(() => {
            if (settled) return;
            settled = true;
            if (received !== expectedBytes) {
              reject(new Error('插件下载大小与目录声明不一致。'));
              return;
            }
            resolve(sha.digest('hex'));
          });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }
  async refresh(sourceId?: string): Promise<CatalogQueryResult> {
    const sources = this.sources().filter(source => source.enabled && (!sourceId || source.id === sourceId));
    const cache = this.readCache();
    let offline = false;
    const errors: string[] = [];
    for (const source of sources) {
      try {
        const result = await this.requestRemote(
          source.url,
          source.etag ? {'if-none-match': source.etag} : {},
          MAX_CATALOG_BYTES,
          CATALOG_TIMEOUT_MS,
        );
        const now = new Date().toISOString();
        if (result.status === 304) {
          this.registry.pluginStore.saveSource({...source, lastFetchedAt: now, lastError: undefined, updatedAt: now});
          continue;
        }
        const parsed = JSON.parse(result.body!.toString('utf8')) as unknown;
        if (!validateCatalogDoc(parsed)) throw new Error('目录索引格式无效。');
        const expiresMs = Date.parse(parsed.expiresAt);
        if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) throw new Error('目录索引已过期。');
        const trusted = this.trustedPublishers();
        const sigOk = verifyEd25519Payload(
          canonicalCatalogPayload(parsed as unknown as Record<string, unknown>),
          parsed.signature,
          parsed.publisher.keyId,
          trusted,
          source.trustedKeyIds,
        );
        if (!sigOk) throw new Error('目录索引签名校验失败。');
        const revocations = (parsed.revokedHashes ?? []).map(item => ({
          contentHash: item.contentHash,
          reason: item.reason?.trim() || '目录已撤销该版本',
          revokedAt: item.revokedAt,
        }));
        this.registry.pluginStore.transaction(() => {
          this.registry.pluginStore.replaceRevocations(source.id, revocations);
        });
        await this.registry.reconcile();
        cache.catalogs[source.id] = {
          sourceId: source.id,
          sourceName: source.name,
          fetchedAt: now,
          catalogId: parsed.catalogId,
          expiresAt: parsed.expiresAt,
          publisher: parsed.publisher,
          packages: parsed.packages.map(pkg => ({
            sourceId: source.id,
            sourceName: source.name,
            id: pkg.id,
            name: pkg.name,
            description: pkg.description,
            latestVersion: pkg.latestVersion,
            versions: pkg.versions.map(version => ({...version})),
          })),
        };
        writePrivateJson(this.cachePath, `${this.cachePath}.${randomUUID()}.tmp`, cache);
        this.registry.pluginStore.saveSource({
          ...source,
          etag: result.etag,
          lastFetchedAt: now,
          lastError: undefined,
          updatedAt: now,
        });
      } catch (error) {
        offline = true;
        const message = error instanceof Error ? error.message : '无法刷新插件目录。';
        errors.push(`${source.name}：${message}`);
        this.registry.pluginStore.saveSource({
          ...source,
          lastError: message,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return this.query({}, {offline, staleReason: errors.join('；') || undefined});
  }
  query(filter: {q?: string; point?: string; sourceId?: string} = {}, status?: {offline?: boolean; staleReason?: string}): CatalogQueryResult {
    const cache = this.readCache();
    const sources = this.sources();
    const installed = this.registry.list();
    const revocations = new Set(this.registry.pluginStore.revocations().map(item => item.contentHash));
    const tokens = (filter.q ?? '').trim().toLowerCase().split(/\s+/u).filter(Boolean);
    const point = filter.point?.trim();
    const sourceFilter = filter.sourceId?.trim();
    let latestCacheAt: string | undefined;
    const packages: CatalogPackageItem[] = [];
    for (const source of sources) {
      if (!source.enabled) continue;
      if (sourceFilter && source.id !== sourceFilter) continue;
      const entry = cache.catalogs[source.id];
      if (!entry) continue;
      if (!latestCacheAt || entry.fetchedAt > latestCacheAt) latestCacheAt = entry.fetchedAt;
      for (const pkg of entry.packages) {
        const current = installed.find(item => item.id === pkg.id);
        const decoratedVersions = pkg.versions.map(ver => {
          let compatible = true;
          let incompatibleReason: string | undefined;
          if (ver.hostApi !== '^1.0') {
            compatible = false;
            incompatibleReason = '宿主 API 版本不兼容';
          } else if (ver.minHostVersion && compareVersions(this.registry.hostVersion, ver.minHostVersion) < 0) {
            compatible = false;
            incompatibleReason = `需要 MyGo ${ver.minHostVersion} 或更新版本`;
          } else if (!supportsPlatform({platforms: ver.platforms} as DesktopPluginManifest, process.platform)) {
            compatible = false;
            incompatibleReason = '不支持当前操作系统';
          } else if (revocations.has(ver.contentHash)) {
            compatible = false;
            incompatibleReason = '已被目录撤销';
          }
          return {...ver, compatible, ...(incompatibleReason ? {incompatibleReason} : {})};
        }).sort((a, b) => compareVersions(b.version, a.version));
        const hasUpdate = Boolean(current && compareVersions(pkg.latestVersion, current.version) > 0);
        const latestEntry = decoratedVersions[0];
        if (point && !latestEntry?.provides.includes(point as DesktopExtensionPoint)) continue;
        if (tokens.length) {
          const haystack = [
            pkg.name, pkg.id, pkg.description ?? '', pkg.latestVersion, source.name,
            ...(latestEntry?.provides ?? []),
          ].join(' ').toLowerCase();
          if (!tokens.every(token => haystack.includes(token))) continue;
        }
        const access = latestEntry?.access ?? (pkg as {access?: PluginAccessKind}).access ?? 'public';
        const licenseUrl = latestEntry?.licenseUrl ?? (pkg as {licenseUrl?: string}).licenseUrl;
        const licenseApplyUrl = access === 'licensed'
          ? resolveLicenseApplyUrl(pkg.id, licenseUrl, source.url)
          : undefined;
        const licenseStatus = access === 'licensed' ? (this.registry.licenseMeta(pkg.id) ?? { activated: false }) : undefined;
        packages.push({
          ...pkg,
          access,
          ...(licenseUrl ? {licenseUrl} : {}),
          ...(licenseApplyUrl ? {licenseApplyUrl} : {}),
          ...(licenseStatus ? {licenseStatus} : {}),
          installedVersion: current?.version,
          installedHash: current?.contentHash,
          hasUpdate,
          revoked: Boolean(latestEntry && revocations.has(latestEntry.contentHash)),
          versions: decoratedVersions,
        });
      }
    }
    const remoteReady = sources.some(source => source.enabled && !source.url.endsWith('.invalid/catalog.json'));
    return {
      packages,
      sources,
      offline: Boolean(status?.offline),
      cachedAt: latestCacheAt,
      ...(status?.staleReason ? {staleReason: status.staleReason} : {}),
      remoteReady,
    };
  }
  private findRemoteVersion(sourceId: string, pluginId: string, version?: string) {
    const source = this.sources().find(item => item.id === sourceId && item.enabled);
    if (!source) throw new Error('目录源未启用或不存在。');
    const cache = this.readCache().catalogs[sourceId];
    if (!cache) throw new Error('尚未拉取该目录源，请先刷新目录。');
    const pkg = cache.packages.find(item => item.id === pluginId);
    if (!pkg) throw new Error('目录中找不到该插件。');
    const targetVersion = version ?? pkg.latestVersion;
    const entry = pkg.versions.find(item => item.version === targetVersion);
    if (!entry) throw new Error('目录中找不到指定版本。');
    return {source, cache, pkg, entry};
  }
  async activateLicense(input: {sourceId: string; pluginId: string; code: string}) {
    const source = this.sources().find(item => item.id === input.sourceId && item.enabled);
    if (!source) throw new Error('目录源未启用或不存在。');
    const origin = this.validateSourceUrl(source.url).origin;
    const { status, json } = await this.postRemoteJson(`${origin}/v1/licenses/activate`, {
      pluginId: input.pluginId,
      code: input.code,
      deviceHash: this.registry.deviceHash(),
    });
    if (status < 200 || status >= 300 || typeof json.token !== 'string') {
      throw new Error(typeof json.message === 'string' ? json.message : '激活码校验失败。');
    }
    this.registry.saveLicenseRecord(input.pluginId, {
      token: json.token,
      expiresAt: typeof json.expiresAt === 'string' ? json.expiresAt : undefined,
      licenseExpiresAt: typeof json.licenseExpiresAt === 'string' ? json.licenseExpiresAt : undefined,
      codePrefix: typeof json.codePrefix === 'string' ? json.codePrefix : undefined,
      maxDevices: typeof json.maxDevices === 'number' ? json.maxDevices : undefined,
      sourceId: source.id,
    });
    await this.registry.reconcile();
    return this.registry.licenseMeta(input.pluginId) ?? { activated: true };
  }
  async verifyLicense(input: {sourceId?: string; pluginId: string}) {
    const token = this.registry.readLicenseToken(input.pluginId);
    if (!token) throw new Error('尚未激活此插件的授权码。');
    const meta = this.registry.licenseMeta(input.pluginId);
    const sourceId = input.sourceId ?? meta?.sourceId ?? OFFICIAL_DEFAULT_SOURCE_ID;
    const source = this.sources().find(item => item.id === sourceId && item.enabled);
    if (!source) throw new Error('找不到对应的目录源，无法联机核验授权。');
    const origin = this.validateSourceUrl(source.url).origin;
    const { status, json } = await this.postRemoteJson(
      `${origin}/v1/licenses/verify`,
      { pluginId: input.pluginId, deviceHash: this.registry.deviceHash() },
      token,
    );
    if (status === 401 || status === 403) {
      this.registry.clearLicenseRecord(input.pluginId);
      await this.registry.reconcile();
      const err = new Error(typeof json.message === 'string' ? json.message : '授权已失效或被管理员吊销。') as Error & { statusCode?: number };
      err.statusCode = status;
      throw err;
    }
    if (status < 200 || status >= 300 || typeof json.token !== 'string') {
      throw new Error(typeof json.message === 'string' ? json.message : '无法核验授权状态。');
    }
    this.registry.saveLicenseRecord(input.pluginId, {
      token: json.token,
      expiresAt: typeof json.expiresAt === 'string' ? json.expiresAt : meta?.expiresAt,
      licenseExpiresAt: typeof json.licenseExpiresAt === 'string' ? json.licenseExpiresAt : meta?.licenseExpiresAt,
      codePrefix: meta?.codePrefix,
      maxDevices: typeof json.maxDevices === 'number' ? json.maxDevices : meta?.maxDevices,
      sourceId: source.id,
    });
    await this.registry.reconcile();
    return this.registry.licenseMeta(input.pluginId) ?? { activated: true };
  }
  async clearLicense(pluginId: string) {
    this.registry.clearLicenseRecord(pluginId);
    await this.registry.reconcile();
  }
  async submitApplication(input: {sourceId: string; pluginId: string; contact: string; purpose: string}) {
    const source = this.sources().find(item => item.id === input.sourceId && item.enabled);
    if (!source) throw new Error('目录源未启用或不存在。');
    const origin = this.validateSourceUrl(source.url).origin;
    const { status, json } = await this.postRemoteJson(`${origin}/v1/applications`, {
      pluginId: input.pluginId,
      contact: input.contact,
      purpose: input.purpose,
    });
    if (status < 200 || status >= 300) {
      throw new Error(typeof json.message === 'string' ? json.message : '提交授权申请失败。');
    }
    return json;
  }
  private async fetchAndVerifyRemotePackage(sourceId: string, pluginId: string, version?: string) {
    const {source, cache, pkg, entry} = this.findRemoteVersion(sourceId, pluginId, version);
    if (this.registry.pluginStore.revocation(entry.contentHash)) {
      throw new Error('该插件版本已被目录撤销，禁止安装。');
    }
    const requiresLicense = (entry.access ?? (pkg as {access?: PluginAccessKind}).access) === 'licensed';
    let licenseToken = requiresLicense ? this.registry.readLicenseToken(pluginId) : undefined;
    if (requiresLicense && !licenseToken) {
      throw new Error('该受控插件需要输入有效的授权激活码，激活后才能下载安装。');
    }
    if (requiresLicense && licenseToken) {
      const payload = parseLicenseTokenPayload(licenseToken);
      const expMs = payload ? Date.parse(payload.exp) : NaN;
      if (Number.isFinite(expMs) && expMs <= Date.now()) {
        try {
          await this.verifyLicense({ sourceId, pluginId });
          licenseToken = this.registry.readLicenseToken(pluginId);
        } catch (err) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          if (statusCode === 401 || statusCode === 403) {
            throw err;
          }
          // Transient network failure: keep the original signed token and let the download attempt proceed.
        }
      }
    }
    const sourceOrigin = this.validateSourceUrl(source.url).origin;
    const archiveOrigin = this.validateSourceUrl(entry.archiveUrl).origin;
    if (archiveOrigin !== sourceOrigin) {
      throw new Error('插件包下载地址必须与目录源同源。');
    }
    const tmpDir = join(this.registry.pluginStore.staging, `remote-${randomUUID()}`);
    await mkdir(tmpDir, {recursive: true, mode: 0o700});
    const archivePath = join(tmpDir, 'package.zip');
    try {
      const actualArchiveSha = await this.downloadArchive(entry.archiveUrl, archivePath, entry.archiveBytes, licenseToken);
      if (actualArchiveSha !== entry.archiveSha256) throw new Error('插件压缩包 SHA-256 校验失败。');
      const files = await readPackageFiles(archivePath);
      const manifestBytes = files.get('manifest.json');
      if (!manifestBytes || manifestBytes.length > 32_768) throw new Error('插件包缺少有效的 manifest.json。');
      const decoder = new TextDecoder('utf8', {fatal: true});
      const parsed = JSON.parse(decoder.decode(manifestBytes)) as unknown;
      const manifest = validateManifest(parsed, this.registry.hostVersion, true, Boolean(this.registry.allowLoopbackForTest), true);
      if (manifest.id !== pluginId || manifest.version !== entry.version)
        throw new Error('插件包清单与目录声明的 ID 或版本不匹配。');
      if (!manifest.publisher || manifest.publisher.id !== entry.publisher.id || !manifest.id.startsWith(`${manifest.publisher.id}.`))
        throw new Error('在线插件包必须归属其已验证发布者命名空间。');
      if (manifest.publisher.id !== cache.publisher.id && !source.trustedKeyIds.includes(manifest.publisher.keyId ?? ''))
        throw new Error('插件发布者密钥未受目录源信任。');
      const signingKeyId = manifest.publisher.keyId ?? entry.publisher.keyId;
      if (manifest.runtime === 'trusted-signed' && !this.registry.officialSignedKeyIds.includes(signingKeyId)) {
        throw new Error('官方签名原生扩展仅允许受信任的官方发布者密钥安装。');
      }
      const computedContentHash = packageHash(files);
      if (computedContentHash !== entry.contentHash) throw new Error('插件包内容哈希与目录声明不一致。');
      const pkgSignature = manifest.signature ?? entry.signature;
      const pkgSigOk = verifyEd25519Payload(
        canonicalPackagePayload({id: manifest.id, version: manifest.version, contentHash: computedContentHash}),
        pkgSignature,
        signingKeyId,
        this.trustedPublishers(),
        source.trustedKeyIds,
      );
      if (!pkgSigOk) throw new Error('插件包 Ed25519 签名校验失败。');
      let sourceCode = '';
      if (manifest.runtime === 'trusted-signed') {
        const platKey = currentBinaryPlatformKey(process.platform);
        const binRel = platKey ? manifest.binary?.[platKey] : undefined;
        if (!binRel || !files.get(safePackageName(binRel))) {
          throw new Error('签名原生插件包缺少当前系统可执行的程序文件。');
        }
      } else {
        const entryFile = files.get(safePackageName(manifest.entry!));
        if (!entryFile || entryFile.length > 256 * 1024 || !manifest.entry?.endsWith('.js'))
          throw new Error('插件入口必须是包内 JavaScript 文件。');
        sourceCode = decoder.decode(entryFile);
      }
      const preview: PluginPackagePreview = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        contentHash: computedContentHash,
        manifest,
        sourceKind: 'registry',
        permissions: permissions(manifest),
      };
      return {
        files,
        manifest,
        computedContentHash,
        sourceCode,
        preview,
        archiveUrl: entry.archiveUrl,
        source,
        packageSignature: pkgSignature,
        packageKeyId: signingKeyId,
      };
    } finally {
      await rm(tmpDir, {recursive: true, force: true}).catch(() => {});
    }
  }
  async previewRemote(input: {sourceId: string; pluginId: string; version?: string}): Promise<PluginPackagePreview> {
    const verified = await this.fetchAndVerifyRemotePackage(input.sourceId, input.pluginId, input.version);
    return verified.preview;
  }
  async installRemote(input: {sourceId: string; pluginId: string; version?: string; expectedContentHash: string}): Promise<PluginPackagePreview> {
    const verified = await this.fetchAndVerifyRemotePackage(input.sourceId, input.pluginId, input.version);
    if (verified.computedContentHash !== input.expectedContentHash) {
      throw new Error('插件包内容已变化，请重新预览并确认权限。');
    }
    return this.registry.installVerifiedPackage(
      verified.files,
      {
        manifest: verified.manifest,
        contentHash: verified.computedContentHash,
        sourceKind: 'registry',
        sourceRef: `${verified.source.id}:${verified.archiveUrl}`,
        packageSignature: verified.packageSignature,
        packageKeyId: verified.packageKeyId,
      },
      verified.sourceCode,
      input.expectedContentHash,
    );
  }
}
