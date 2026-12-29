import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { CasePlugins, DesktopExtensionPoint, DesktopPluginManifest, HostTransport, PluginConfig, PluginDefinition, PluginLicenseSummary, PluginListItem, PluginPackagePreview } from './contracts.ts';
import { isDeniedAddress } from './host-transport.ts';
import { compareVersions, compatibleConfig, configFingerprint, currentBinaryPlatformKey, publicHttpsOrigin, supportsPlatform, validateConfig, validateManifest } from './manifest.ts';
import { packageHash, readPackageFiles, safePackageName, type PackageFiles } from './package-files.ts';
import { PluginReconciler, type PluginSnapshot } from './reconciler.ts';
import { sandboxDefinition } from './sandbox.ts';
import { PluginSecretStore, validateSecrets } from './secret-store.ts';
import { signedHelperDefinition } from './signed-helper.ts';
import { canonicalPackagePayload, DEFAULT_TRUSTED_PUBLISHERS, OFFICIAL_SIGNED_KEY_IDS, parseLicenseTokenPayload, verifyEd25519Payload } from './signature.ts';
import { packagePreview, PluginStore, type Installation, type PluginState } from './store.ts';
import { assertDesktopTestPath, isDesktopTest } from '../runtime/desktop-test.ts';
import { SubmissionError } from '../submission/types.ts';

export interface RegistryOptions {
  profile: string;
  builtins: PluginDefinition[];
  builtinHashes?: Readonly<Record<string, string>>;
  hostVersion?: string;
  platform?: NodeJS.Platform;
  trustedPublishers?: Readonly<Record<string, string>>;
  officialSignedKeyIds?: readonly string[];
  allowLoopbackForTest?: boolean;
  testCa?: string | Buffer;
  mockTransportOrigin?: string;
  readSecret?(id: string, key: string): string | undefined;
  writeSecret?(id: string, key: string, value: string): void;
  transportForTest?: (manifest: DesktopPluginManifest) => HostTransport;
}
export class PluginRegistry {
  private readonly builtins = new Map<string, PluginDefinition>();
  private readonly runtime = new PluginReconciler();
  private readonly secrets: PluginSecretStore;
  private readonly store: PluginStore;
  private readonly options: RegistryOptions;
  private installMap = new Map<string, Installation>();
  private states: PluginState[] = [];
  private operations: Promise<unknown> = Promise.resolve();
  private closing = false;
  private testCaFilePath?: string;
  private constructor(options: RegistryOptions) {
    this.options = options;
    this.store = new PluginStore(options.profile);
    this.secrets = new PluginSecretStore(join(this.store.privatePath, 'plugin-secrets.json'));
  }
  static async open(options: RegistryOptions) {
    const registry = new PluginRegistry(options);
    try {
      registry.refresh();
      registry.store.transaction(() => {
        const activeBuiltinIds = new Set<string>();
        for (const definition of options.builtins) {
          const manifest = validateManifest(definition.manifest, registry.hostVersion);
          activeBuiltinIds.add(manifest.id);
          const contentHash = options.builtinHashes?.[manifest.id] ?? createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
          const existing = registry.states.find(state => state.id === manifest.id);
          registry.builtins.set(contentHash, definition);
          registry.store.register({manifest, contentHash, sourceKind: 'builtin'});
          if (existing?.hash !== contentHash)
            registry.store.saveState({...registry.initialState(manifest, contentHash, true), ...(existing ? {...existing,
              enabled: definition.fixed || existing.enabled, hash: contentHash, config: compatibleConfig(manifest, existing.config),
            } : {})});
        }
        // Retired built-in plugins from older app versions no longer ship their runtime code;
        // remove their active/UI state and default bindings while preserving case_plugin_bindings history.
        for (const state of registry.states) {
          if (registry.installMap.get(state.hash)?.sourceKind === 'builtin' && !activeBuiltinIds.has(state.id)) {
            registry.store.remove(state.id);
          }
        }
      });
      await registry.reconcile();
      await registry.gcUnreferencedPackages();
      return registry;
    } catch (error) {await registry.close(); throw error;}
  }
  get hostVersion() {return this.options.hostVersion ?? '0.2.1';}
  get profilePath() {return this.options.profile;}
  get pluginsBasePath() {return this.store.basePath;}
  get trustedPublishers() {return this.options.trustedPublishers;}
  get officialSignedKeyIds() {return this.options.officialSignedKeyIds ?? OFFICIAL_SIGNED_KEY_IDS;}
  get allowLoopbackForTest() {return this.options.allowLoopbackForTest;}
  get testCa() {return this.options.testCa;}
  get pluginStore() {return this.store;}
  deviceHash(): string {
    const saltPath = join(this.store.privatePath, 'device-salt');
    let salt = '';
    if (existsSync(saltPath)) {
      salt = readFileSync(saltPath, 'utf8').trim();
    }
    if (!/^[a-f0-9]{64}$/u.test(salt)) {
      salt = randomBytes(32).toString('hex');
      writeFileSync(saltPath, salt, { mode: 0o600 });
    }
    return createHash('sha256').update(`mygo-device-v1:${salt}`).digest('hex');
  }
  readLicenseToken(pluginId: string): string | undefined {
    return this.secrets.get(`__license:${pluginId}`, 'token');
  }
  licenseMeta(pluginId: string): PluginLicenseSummary | undefined {
    const token = this.readLicenseToken(pluginId);
    const rawMeta = this.secrets.get(`__license:${pluginId}`, 'meta');
    let parsed: Partial<PluginLicenseSummary> = {};
    if (rawMeta) {
      try {
        parsed = JSON.parse(rawMeta) as Partial<PluginLicenseSummary>;
      } catch { /* Ignore corrupt non-secret metadata. */ }
    }
    if (!token && !rawMeta) return undefined;
    const { activated: _ignoredActivated, tokenExpired: _ignoredTokenExpired, ...metaFields } = parsed;
    const tokenExp = parseLicenseTokenPayload(token)?.exp;
    const effectiveExpiresAt = tokenExp ?? metaFields.expiresAt;
    const licenseExpMs = metaFields.licenseExpiresAt ? Date.parse(metaFields.licenseExpiresAt) : NaN;
    const licenseValid = !Number.isFinite(licenseExpMs) || licenseExpMs > Date.now();
    const tokenExpMs = effectiveExpiresAt ? Date.parse(effectiveExpiresAt) : NaN;
    const tokenExpired = Boolean(token) && Number.isFinite(tokenExpMs) && tokenExpMs <= Date.now();
    const activated = Boolean(token) && licenseValid;
    return {
      ...metaFields,
      ...(effectiveExpiresAt ? { expiresAt: effectiveExpiresAt } : {}),
      activated,
      ...(activated && tokenExpired ? { tokenExpired: true } : {}),
    };
  }
  saveLicenseRecord(
    pluginId: string,
    record: { token: string; expiresAt?: string; licenseExpiresAt?: string; codePrefix?: string; sourceId?: string; maxDevices?: number },
  ) {
    const tokenExp = parseLicenseTokenPayload(record.token)?.exp;
    const meta: Omit<PluginLicenseSummary, 'activated' | 'tokenExpired'> = {
      ...((tokenExp ?? record.expiresAt) ? { expiresAt: tokenExp ?? record.expiresAt } : {}),
      ...(record.licenseExpiresAt ? { licenseExpiresAt: record.licenseExpiresAt } : {}),
      ...(record.codePrefix ? { codePrefix: record.codePrefix } : {}),
      ...(record.sourceId ? { sourceId: record.sourceId } : {}),
      ...(typeof record.maxDevices === 'number' ? { maxDevices: record.maxDevices } : {}),
    };
    this.secrets.save(`__license:${pluginId}`, {
      token: record.token,
      meta: JSON.stringify(meta),
    });
  }
  clearLicenseRecord(pluginId: string) {
    this.secrets.save(`__license:${pluginId}`, { token: '', meta: '' });
  }
  private async refreshInstallationLicenseToken(installation: Installation): Promise<string | undefined> {
    const pluginId = installation.manifest.id;
    const token = this.readLicenseToken(pluginId);
    const verifyUrl = this.verifyUrlForInstallation(installation);
    if (!token || !verifyUrl) return undefined;
    let target: URL;
    try {
      target = new URL(verifyUrl);
    } catch {
      return undefined;
    }
    if (target.username || target.password || target.hash) return undefined;
    const isTestLoopback = Boolean(
      this.options.allowLoopbackForTest &&
      target.protocol === 'https:' &&
      ['127.0.0.1', 'localhost'].includes(target.hostname),
    );
    if (!isTestLoopback) {
      try {
        publicHttpsOrigin(target.origin);
      } catch {
        return undefined;
      }
    }
    if (isDesktopTest() && !isTestLoopback) return undefined;

    let response: { status: number; json: Record<string, unknown> };
    try {
      const { address, family } = isTestLoopback
        ? { address: '127.0.0.1', family: 4 as const }
        : await lookup(target.hostname, { family: 4 });
      if (!isTestLoopback && isDeniedAddress(address)) return undefined;
      const encoded = Buffer.from(JSON.stringify({ pluginId, deviceHash: this.deviceHash() }), 'utf8');
      response = await new Promise((resolve, reject) => {
        const req = httpsRequest(target, {
          method: 'POST',
          family,
          ...(this.options.testCa ? { ca: this.options.testCa } : {}),
          lookup: (_host, _options, callback) => callback(null, address, family),
          agent: false,
          headers: {
            'content-type': 'application/json',
            'content-length': String(encoded.length),
            accept: 'application/json',
            authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(8_000),
        }, res => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.destroy();
            reject(new Error('redirect denied'));
            return;
          }
          let total = 0;
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > 64 * 1024) {
              res.destroy(new Error('response too large'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
              resolve({ status, json: parsed && typeof parsed === 'object' ? parsed : {} });
            } catch {
              reject(new Error('invalid json'));
            }
          });
        });
        req.on('error', reject);
        req.end(encoded);
      });
    } catch {
      return undefined;
    }

    if (response.status === 401 || response.status === 403) {
      this.clearLicenseRecord(pluginId);
      throw new SubmissionError(
        'failed',
        typeof response.json.message === 'string' ? response.json.message : '授权已失效或被管理员吊销。',
        { notSent: true },
      );
    }
    if (response.status >= 200 && response.status < 300 && typeof response.json.token === 'string' && response.json.token.trim()) {
      const nextToken = response.json.token.trim();
      const existingMeta = this.licenseMeta(pluginId);
      this.saveLicenseRecord(pluginId, {
        ...existingMeta,
        token: nextToken,
        expiresAt: typeof response.json.expiresAt === 'string' ? response.json.expiresAt : undefined,
        licenseExpiresAt: typeof response.json.licenseExpiresAt === 'string' ? response.json.licenseExpiresAt : existingMeta?.licenseExpiresAt,
        maxDevices: typeof response.json.maxDevices === 'number' ? response.json.maxDevices : existingMeta?.maxDevices,
      });
      return nextToken;
    }
    return undefined;
  }
  private verifyUrlForInstallation(installation: Installation): string | undefined {
    const sourceId = this.licenseMeta(installation.manifest.id)?.sourceId ?? installation.sourceRef?.split(':')[0];
    if (sourceId) {
      const src = this.store.sources().find(item => item.id === sourceId);
      if (src) {
        try {
          return `${new URL(src.url).origin}/v1/licenses/verify`;
        } catch { /* fallback below */ }
      }
    }
    if (installation.manifest.licenseUrl) {
      try {
        const u = new URL(installation.manifest.licenseUrl);
        return `${u.origin}/v1/licenses/verify`;
      } catch { /* fallback below */ }
    }
    return undefined;
  }
  capture() {return this.runtime.capture();}
  use<T>(callback: (snapshot: PluginSnapshot) => T | Promise<T>): Promise<T> {return this.runtime.use(callback);}
  casePlugins(id: string) {return this.store.casePlugins(id);}
  bindCase(id: string, plugins: CasePlugins) {return this.store.bindCase(id, plugins);}
  bindSubmission(id: string, plugins: CasePlugins) {return this.store.bindSubmission(id, plugins);}
  submissionPlugins(id: string) {return this.store.submissionPlugins(id);}
  defaultBindings() {return this.store.defaultBindings();}
  private initialState(manifest: DesktopPluginManifest, hash: string, enabled: boolean): PluginState {
    return {id: manifest.id, hash, enabled, priority: manifest.defaultPriority ?? 100,
      config: validateConfig(manifest, {}, true), configRevision: 1};
  }
  private refresh() {
    this.installMap = new Map(this.store.installations().map(row => [row.contentHash, row]));
    this.states = this.store.states();
  }
  private secret(id: string, key: string) {
    return this.options.readSecret?.(id, key) ?? this.secrets.get(id, key);
  }
  list(): PluginListItem[] {
    const defaults = this.store.defaultBindings();
    return this.states.flatMap(state => {
      const install = this.installMap.get(state.hash);
      if (!install) return [];
      const {manifest} = install;
      const configuredSecrets = (manifest.secretSlots ?? []).flatMap(slot => {
        try {return this.secret(state.id, slot.key) ? [slot.key] : [];} catch {return [];}
      });
      const revoked = this.store.revocation(state.hash);
      const isDefault = manifest.provides.some(point => defaults[point] === state.id);
      const license = manifest.access === 'licensed' ? (this.licenseMeta(state.id) ?? { activated: false }) : undefined;
      return [{...packagePreview(install), ...this.runtime.status(state.id), enabled: state.enabled, priority: state.priority,
        config: state.config, configRevision: state.configRevision, fixed: Boolean(this.builtins.get(state.hash)?.fixed), configuredSecrets,
        ...(state.previousHash ? {previousHash: state.previousHash} : {}),
        ...(revoked ? {revoked: true, revokedReason: revoked.reason} : {}),
        ...(isDefault ? {isDefault: true} : {}),
        ...(manifest.materialSpec ? {platformPolicy: manifest.materialSpec} : {}),
        ...(license ? {license} : {}),
        versions: [...this.installMap.values()].filter(version => version.manifest.id === state.id &&
          (version.sourceKind !== 'builtin' || this.builtins.has(version.contentHash))).sort((a, b) => compareVersions(b.manifest.version, a.manifest.version)).map(packagePreview),
      }];
    }).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  }
  private async definition(installation: Installation): Promise<PluginDefinition> {
    if (installation.sourceKind === 'builtin') {
      const definition = this.builtins.get(installation.contentHash);
      if (!definition) throw new Error('此内置版本未随当前应用发布。');
      return definition;
    }
    const pkgDir = join(this.store.packages, installation.contentHash);
    if (installation.manifest.runtime === 'trusted-signed') {
      const files = await readPackageFiles(pkgDir);
      const computed = packageHash(files);
      if (computed !== installation.contentHash) throw new Error('已安装签名插件包内容哈希不匹配。');
      const manifestRaw = files.get('manifest.json');
      if (!manifestRaw) throw new Error('插件包缺少 manifest.json。');
      const manifest = validateManifest(
        JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(manifestRaw)),
        this.hostVersion,
        true,
        Boolean(this.options.allowLoopbackForTest),
        true,
      );
      if (JSON.stringify(manifest) !== JSON.stringify(installation.manifest)) {
        throw new Error('已安装签名插件包清单不一致。');
      }
      const sigOk = verifyEd25519Payload(
        canonicalPackagePayload({ id: manifest.id, version: manifest.version, contentHash: computed }),
        installation.packageSignature,
        installation.packageKeyId,
        this.options.trustedPublishers ?? DEFAULT_TRUSTED_PUBLISHERS,
        this.officialSignedKeyIds,
      );
      if (!sigOk) throw new Error('已安装原生插件包的官方 Ed25519 签名校验失败。');
      const platKey = currentBinaryPlatformKey(this.options.platform ?? process.platform);
      const binRel = platKey ? manifest.binary?.[platKey] : undefined;
      if (!binRel) throw new Error('此签名原生插件不支持当前操作系统架构。');
      return this.signedDefinition(installation, manifest, join(pkgDir, safePackageName(binRel)));
    }
    const inspected = await this.inspect(pkgDir, true);
    if (inspected.installation.contentHash !== installation.contentHash ||
      JSON.stringify(inspected.installation.manifest) !== JSON.stringify(installation.manifest)) throw new Error('已安装插件包哈希不匹配。');
    return this.localDefinition(inspected.installation.manifest, inspected.source);
  }
  private ensureTestCaFile(): string | undefined {
    if (!this.options.allowLoopbackForTest || !this.options.testCa) return undefined;
    if (!this.testCaFilePath) {
      const target = join(this.store.privatePath, 'test-ca-loopback.pem');
      writeFileSync(target, this.options.testCa, { mode: 0o600 });
      this.testCaFilePath = target;
    }
    return this.testCaFilePath;
  }
  private signedDefinition(installation: Installation, manifest: DesktopPluginManifest, binaryPath: string): PluginDefinition {
    return signedHelperDefinition({
      manifest,
      binaryPath,
      getLicenseToken: () => this.readLicenseToken(manifest.id),
      saveLicenseToken: (token) => {
        const meta = this.licenseMeta(manifest.id) ?? {};
        this.saveLicenseRecord(manifest.id, { ...meta, token });
      },
      refreshLicenseToken: () => this.refreshInstallationLicenseToken(installation),
      getDeviceHash: () => this.deviceHash(),
      getLicenseVerifyUrl: () => this.verifyUrlForInstallation(installation),
      mockTransportOrigin: this.options.mockTransportOrigin,
      testCaFile: this.ensureTestCaFile(),
    });
  }
  private localDefinition(manifest: DesktopPluginManifest, source: string) {
    return sandboxDefinition(manifest, source, this.options.transportForTest?.(manifest), {
      allowLoopbackForTest: this.options.allowLoopbackForTest,
      ca: this.options.testCa,
    });
  }
  async reconcile() {
    const states = this.store.states();
    const installations = new Map(this.store.installations().map(row => [row.contentHash, row]));
    await this.runtime.reconcile({states, installations, platform: this.options.platform ?? process.platform,
      hasGrant: installation => this.store.hasGrant(installation),
      isRevoked: hash => this.store.revocation(hash),
      load: installation => this.definition(installation),
      secret: (id, key) => this.secret(id, key),
    });
    this.states = states;
    this.installMap = installations;
  }
  private edit<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('插件服务已关闭。'));
    const result = this.operations.then(operation);
    this.operations = result.catch(() => {});
    return result;
  }
  private async inspect(path: string, internal = false) {
    if (!isAbsolute(path) || path.length > 4096) throw new Error('请选择本地插件包。');
    if (!internal) await assertDesktopTestPath(path);
    const files = await readPackageFiles(path);
    const text = files.get('manifest.json');
    if (!text || text.length > 32_768) throw new Error('插件包缺少有效的 manifest.json。');
    const decoder = new TextDecoder('utf8', {fatal: true});
    let parsed: unknown;
    try {parsed = JSON.parse(decoder.decode(text));} catch {throw new Error('插件清单不是有效的 UTF-8 JSON。');}
    const manifest = validateManifest(parsed, this.hostVersion, true, Boolean(this.options.allowLoopbackForTest));
    const entry = files.get(safePackageName(manifest.entry!));
    if (!entry || entry.length > 256 * 1024 || !manifest.entry?.endsWith('.js')) throw new Error('插件入口必须是包内 JavaScript 文件。');
    return {files, installation: {manifest, sourceKind: 'local' as const, contentHash: packageHash(files)}, source: decoder.decode(entry)};
  }
  async preview(path: string): Promise<PluginPackagePreview> {
    return packagePreview((await this.inspect(path)).installation);
  }
  install(path: string, confirmedHash: unknown) {
    return this.edit(async () => {
      const {files, installation, source} = await this.inspect(path);
      return this.commitInstallation(files, installation, source, confirmedHash);
    });
  }
  installVerifiedPackage(files: PackageFiles, installation: Installation, source: string, confirmedHash: unknown) {
    return this.edit(() => this.commitInstallation(files, installation, source, confirmedHash));
  }
  private async commitInstallation(files: PackageFiles, installation: Installation, source: string, confirmedHash: unknown): Promise<PluginPackagePreview> {
    const {manifest, contentHash} = installation;
    if (confirmedHash !== contentHash) throw new Error('包内容已变化，请重新核对权限并确认。');
    const revoked = this.store.revocation(contentHash);
    if (revoked) throw new Error(`此插件版本已被撤销，无法安装：${revoked.reason}`);
    const previous = this.states.find(state => state.id === manifest.id);
    const previousStatus = previous ? this.runtime.status(manifest.id).status : undefined;
    const versions = [...this.installMap.values()].filter(version => version.manifest.id === manifest.id);
    if (previous && versions.some(version => version.manifest.version === manifest.version && version.contentHash !== contentHash))
      throw new Error('同一插件版本已安装，内容哈希不同。');
    const savedForHash = this.store.versionConfig(manifest.id, contentHash);
    const nextConfig = savedForHash
      ? compatibleConfig(manifest, savedForHash)
      : previous
        ? compatibleConfig(manifest, previous.config)
        : validateConfig(manifest, {}, true);
    if (manifest.runtime !== 'trusted-signed' && supportsPlatform(manifest, this.options.platform ?? process.platform)) {
      await this.localDefinition(manifest, source).apply({
        config: nextConfig,
        configHash: configFingerprint(nextConfig),
        ref: packagePreview(installation),
        secret: key => this.secret(manifest.id, key),
      });
    }
    const staging = join(this.store.staging, randomUUID());
    const destination = join(this.store.packages, contentHash);
    await mkdir(staging, {mode: 0o700});
    try {
      for (const [name, bytes] of files) {
        const filePath = join(staging, name);
        await mkdir(dirname(filePath), {recursive: true, mode: 0o700});
        await writeFile(filePath, bytes, {flag: 'wx', mode: 0o600, flush: true});
      }
      if (manifest.runtime === 'trusted-signed' && supportsPlatform(manifest, this.options.platform ?? process.platform)) {
        const platKey = currentBinaryPlatformKey(this.options.platform ?? process.platform);
        const binRel = platKey ? manifest.binary?.[platKey] : undefined;
        if (!binRel || !files.has(safePackageName(binRel))) {
          throw new Error('签名原生插件包缺少当前平台可执行程序。');
        }
        await this.signedDefinition(installation, manifest, join(staging, safePackageName(binRel))).apply({
          config: nextConfig,
          configHash: configFingerprint(nextConfig),
          ref: packagePreview(installation),
          secret: key => this.secret(manifest.id, key),
        });
      }
      try {await rename(staging, destination);} catch (error) {
        const existing = await readPackageFiles(destination).catch(() => null);
        if (!existing || packageHash(existing) !== contentHash) throw error;
      }
      this.store.transaction(() => {
        this.store.register(installation);
        this.store.grant(installation);
        if (!previous) {
          const initial = this.initialState(manifest, contentHash, false);
          this.store.saveState(initial);
          this.store.saveVersionConfig(manifest.id, contentHash, initial.config);
        } else if (contentHash !== previous.hash) {
          this.store.saveVersionConfig(manifest.id, previous.hash, previous.config);
          this.store.saveState({...previous, hash: contentHash, previousHash: previous.hash,
            config: nextConfig, configRevision: previous.configRevision + 1});
          this.store.saveVersionConfig(manifest.id, contentHash, nextConfig);
        }
      });
    } finally {await rm(staging, {recursive: true, force: true});}
    await this.reconcile();
    if (previous && contentHash !== previous.hash && previousStatus !== 'error' && this.runtime.status(manifest.id).status === 'error') {
      const failureMessage = this.runtime.status(manifest.id).reason || '新版本激活失败。';
      this.store.transaction(() => {
        this.store.saveState({...previous, configRevision: previous.configRevision + 2});
      });
      await this.reconcile();
      throw new Error(`新版本激活失败，已自动回滚至 ${previous.hash.slice(0, 8)}：${failureMessage}`);
    }
    return packagePreview(installation);
  }
  update(id: string, change: {enabled?: unknown; contentHash?: unknown; config?: unknown; configRevision?: unknown; secrets?: unknown}) {
    return this.edit(async () => {
      const state = this.states.find(entry => entry.id === id);
      if (!state) throw new Error('找不到插件。');
      const hash = change.contentHash ?? state.hash;
      const installation = typeof hash === 'string' ? this.installMap.get(hash) : undefined;
      if (!installation || installation.manifest.id !== id) throw new Error('找不到可切换版本。');
      if (installation.contentHash !== state.hash) {
        const revoked = this.store.revocation(installation.contentHash);
        if (revoked) throw new Error(`此版本已被撤销，无法切换：${revoked.reason}`);
      }
      if (change.enabled !== undefined && typeof change.enabled !== 'boolean') throw new Error('启停状态无效。');
      const enabled = change.enabled ?? state.enabled;
      if (!enabled && this.builtins.get(state.hash)?.fixed) throw new Error('默认兜底必须保持启用。');
      if (hash !== state.hash && (installation.sourceKind === 'builtin' || !this.store.hasGrant(installation)))
        throw new Error('此版本尚未通过当前宿主的安装校验及权限确认。');
      if (change.configRevision !== undefined && change.configRevision !== state.configRevision) throw new Error('配置已更新，请重新打开插件。');
      let config: PluginConfig;
      if (change.config !== undefined) {
        config = validateConfig(installation.manifest, change.config);
      } else if (hash !== state.hash) {
        const saved = this.store.versionConfig(id, installation.contentHash);
        config = saved ? compatibleConfig(installation.manifest, saved) : compatibleConfig(installation.manifest, state.config);
      } else {
        config = compatibleConfig(installation.manifest, state.config);
      }
      if (change.secrets !== undefined) {
        const secrets = validateSecrets(installation.manifest, change.secrets);
        const populated = Object.fromEntries(Object.entries(secrets).filter(([, value]) => value.trim()));
        for (const [key, value] of Object.entries(populated)) this.options.writeSecret?.(id, key, value);
        if (Object.keys(populated).length) this.secrets.save(id, populated);
      }
      const previousStatus = this.runtime.status(id).status;
      const switchingHash = hash !== state.hash;
      this.store.transaction(() => {
        if (switchingHash) this.store.saveVersionConfig(id, state.hash, state.config);
        this.store.saveState({
          ...state,
          hash: installation.contentHash,
          previousHash: switchingHash ? state.hash : state.previousHash,
          enabled,
          config,
          configRevision: state.configRevision + Number(change.config !== undefined || change.secrets !== undefined || switchingHash),
        });
        this.store.saveVersionConfig(id, installation.contentHash, config);
      });
      await this.reconcile();
      if (switchingHash && previousStatus !== 'error' && this.runtime.status(id).status === 'error') {
        const reason = this.runtime.status(id).reason || '切换版本激活失败。';
        this.store.transaction(() => {
          this.store.saveState({...state, configRevision: state.configRevision + 2});
        });
        await this.reconcile();
        throw new Error(`切换版本失败，已回滚至上一可用版本：${reason}`);
      }
    });
  }
  rollback(id: string) {
    const state = this.states.find(entry => entry.id === id);
    if (!state?.previousHash) throw new Error('该插件没有可回滚的上一版本。');
    return this.update(id, {contentHash: state.previousHash});
  }
  selectDefault(point: DesktopExtensionPoint, pluginId: string | null) {
    return this.edit(async () => {
      if (point !== 'platform.material@1' && point !== 'analysis.judgment@1' && point !== 'event.anchor@1')
        throw new Error('该能力不支持单选默认绑定。');
      if (pluginId === null) {
        this.store.setDefaultBinding(point, null);
        return;
      }
      const state = this.states.find(entry => entry.id === pluginId);
      const install = state && this.installMap.get(state.hash);
      if (!state || !install || !install.manifest.provides.includes(point))
        throw new Error('找不到支持该能力的插件。');
      const status = this.runtime.status(pluginId).status;
      if (status === 'error' || status === 'unsupported_os' || this.store.revocation(state.hash))
        throw new Error('当前插件状态不可作为默认实现。');
      this.store.setDefaultBinding(point, pluginId);
    });
  }
  saveSecrets(id: string, values: unknown) {return this.update(id, {secrets: values});}
  order(point: DesktopExtensionPoint, ids: unknown) {
    return this.edit(async () => {
      if (point !== 'geo.provider@1' && point !== 'plate.recognizer@1') throw new Error('仅地理和车牌插件支持排序。');
      const members = this.states.filter(state => this.installMap.get(state.hash)?.manifest.provides.includes(point));
      if (!Array.isArray(ids) || new Set(ids).size !== members.length || ids.length !== members.length ||
          ids.some(id => !members.some(member => member.id === id))) throw new Error('插件顺序已变化，请刷新后重试。');
      this.store.transaction(() => ids.forEach((id, index) => this.store.saveState({...members.find(state => state.id === id)!, priority: index + 1})));
      await this.reconcile();
    });
  }
  uninstall(id: string) {
    return this.edit(async () => {
      const installed = [...this.installMap.values()].filter(entry => entry.manifest.id === id);
      if (!installed.length || installed.some(entry => entry.sourceKind === 'builtin')) throw new Error('只可卸载本地或市场安装的外部插件。');
      this.secrets.save(id, Object.fromEntries(installed.flatMap(entry => (entry.manifest.secretSlots ?? []).map(slot => [slot.key, '']))));
      this.store.transaction(() => this.store.remove(id));
      await this.reconcile();
      await this.gcUnreferencedPackages(id);
    });
  }
  async gcUnreferencedPackages(skipIfDrainingId?: string) {
    if (skipIfDrainingId && this.runtime.isDraining(skipIfDrainingId)) return;
    const candidates = this.store.unreferencedNonBuiltinHashes();
    for (const hash of candidates) {
      const installation = this.installMap.get(hash);
      if (installation && this.runtime.isDraining(installation.manifest.id)) continue;
      this.store.deleteInstallation(hash);
      this.installMap.delete(hash);
      await rm(join(this.store.packages, hash), {recursive: true, force: true}).catch(() => {});
    }
  }
  async health(id: string, overrides: {config?: unknown; secrets?: unknown} = {}) {
    const state = this.states.find(entry => entry.id === id);
    const installation = state && this.installMap.get(state.hash);
    if (!installation || !state) throw new Error('找不到插件。');
    const {manifest} = installation;
    if (!supportsPlatform(manifest, this.options.platform ?? process.platform)) return {ok: false, message: '此插件不支持当前系统。'};
    const config = validateConfig(manifest, overrides.config ?? state.config);
    const draftSecrets = overrides.secrets === undefined ? {} : validateSecrets(manifest, overrides.secrets);
    const secret = (key: string) => draftSecrets[key]?.trim() ? draftSecrets[key] : this.secret(id, key);
    const missing = manifest.secretSlots?.find(slot => slot.required && !secret(slot.key));
    if (missing) return {ok: false, status: 'pending_secret' as const, message: `待配置${missing.label}。`};
    const definition = await this.definition(installation);
    return await definition.healthCheck?.({config: Object.freeze(config), configHash: configFingerprint(config),
      ref: packagePreview(installation), secret}) ?? {ok: true, message: '插件可用。'};
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await this.operations;
    await this.runtime.close();
    if (this.testCaFilePath) {
      await rm(this.testCaFilePath, { force: true }).catch(() => {});
      this.testCaFilePath = undefined;
    }
    this.store.close();
  }
}
