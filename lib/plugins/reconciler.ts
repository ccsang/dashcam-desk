import type { DesktopExtensionPoint, PluginActivation, PluginContext, PluginDefinition, PluginExtensions, PluginListItem, PluginRef, PluginStatus } from './contracts.ts';
import { configFingerprint, satisfiesVersion, supportsPlatform, validateConfig } from './manifest.ts';
import { packagePreview, type Installation, type PluginState } from './store.ts';

interface RuntimeNode {
  definition: PluginDefinition;
  ref: PluginRef;
  configHash: string;
  revision: number;
  activation: PluginActivation;
  dependencies: RuntimeNode[];
  leases: number;
}
interface ActiveEntry {node: RuntimeNode; priority: number}
type RuntimeRow = Pick<PluginListItem, 'status' | 'reason'>;
export interface ActivePlugin<K extends DesktopExtensionPoint> {
  ref: PluginRef;
  manifest: PluginDefinition['manifest'];
  capability: PluginExtensions[K];
  configHash: string;
}
export class PluginSnapshot {
  private readonly entries: ActiveEntry[];
  readonly rows: ReadonlyMap<string, RuntimeRow>;
  constructor(entries: ActiveEntry[], rows: ReadonlyMap<string, RuntimeRow>) {
    this.entries = entries;
    this.rows = rows;
  }
  providers<K extends DesktopExtensionPoint>(point: K): ActivePlugin<K>[] {
    return this.entries.flatMap(({node}) => {
      const capability = node.activation.extensions[point];
      return capability ? [{capability, ref: node.ref, manifest: node.definition.manifest, configHash: node.configHash}] : [];
    });
  }
}
interface Plan {
  states: PluginState[];
  platform: NodeJS.Platform;
  installations: Map<string, Installation>;
  hasGrant(installation: Installation): boolean;
  isRevoked?(contentHash: string): {reason: string} | undefined;
  load(installation: Installation): Promise<PluginDefinition>;
  secret(id: string, key: string): string | undefined;
}
export class PluginReconciler {
  private entries: ActiveEntry[] = [];
  private statuses = new Map<string, RuntimeRow>();
  private readonly retired = new Set<RuntimeNode>();
  private readonly draining = new Set<RuntimeNode>();
  private disposing?: Promise<void>;
  private closed = false;

  status(id: string): RuntimeRow {
    const status = this.statuses.get(id) ?? {status: 'pending' as PluginStatus};
    return status.status !== 'active' && this.isDraining(id) ? {status: 'draining', reason: status.reason} : status;
  }
  isDraining(id: string) {
    return [...this.retired, ...this.draining].some(node => node.ref.id === id);
  }
  capture() {
    if (this.closed) throw new Error('插件服务已关闭。');
    const entries = this.entries;
    for (const {node} of entries) node.leases++;
    let released = false;
    return {snapshot: new PluginSnapshot(entries, this.statuses), release: () => {
      if (released) return;
      released = true;
      for (const {node} of entries) node.leases--;
      this.disposeReady();
    }};
  }
  async use<T>(callback: (snapshot: PluginSnapshot) => T | Promise<T>): Promise<T> {
    const lease = this.capture();
    try {return await callback(lease.snapshot);} finally {lease.release();}
  }

  async reconcile(plan: Plan) {
    if (this.closed) throw new Error('插件服务已关闭。');
    const byId = new Map(plan.states.map(state => [state.id, state]));
    const next = new Map<string, ActiveEntry>();
    const statuses = new Map<string, RuntimeRow>();
    const old = new Map(this.entries.map(entry => [entry.node.ref.id, entry.node]));
    const visiting = new Set<string>();
    const fail = (id: string, status: PluginStatus, reason?: string) => {statuses.set(id, {status, reason});};
    const visit = async (state: PluginState): Promise<RuntimeNode | undefined> => {
      if (visiting.has(state.id)) {fail(state.id, 'error', '插件依赖形成循环。'); return;}
      if (statuses.has(state.id)) return next.get(state.id)?.node;
      const installed = plan.installations.get(state.hash);
      if (!installed) {fail(state.id, 'error', '已选版本缺失。'); return;}
      const revoked = plan.isRevoked?.(state.hash);
      if (revoked) {fail(state.id, 'error', `此版本已被撤销：${revoked.reason}`); return;}
      const {manifest} = installed;
      if (!supportsPlatform(manifest, plan.platform)) {fail(state.id, 'unsupported_os', '此插件不支持当前系统。'); return;}
      if (!state.enabled) {fail(state.id, 'disabled'); return;}
      if (installed.sourceKind !== 'builtin' && !plan.hasGrant(installed)) {
        fail(state.id, 'pending', '等待此版本的权限确认。'); return;
      }
      visiting.add(state.id);
      try {
        const dependencies: RuntimeNode[] = [];
        for (const [id, version] of Object.entries(manifest.requires ?? {})) {
          const dependency = byId.get(id);
          const node = dependency && await visit(dependency);
          if (statuses.get(state.id)?.status === 'error') return;
          if (!node || !satisfiesVersion(node.ref.version, version)) {
            fail(state.id, 'pending', `等待依赖 ${id} ${version}。`); return;
          }
          dependencies.push(node);
        }
        const secrets = new Map((manifest.secretSlots ?? []).map(slot => [slot.key, plan.secret(state.id, slot.key)]));
        const missing = manifest.secretSlots?.find(slot => slot.required && !secrets.get(slot.key));
        if (missing) {fail(state.id, 'pending', `待配置${missing.label}。`); return;}
        let config;
        try {config = validateConfig(manifest, state.config);} catch (error) {
          fail(state.id, 'pending', error instanceof Error ? error.message : '待配置。'); return;
        }
        const configHash = configFingerprint(config);
        const previous = old.get(state.id);
        const previousDependenciesMatch = previous?.dependencies.length === dependencies.length &&
          previous.dependencies.every((dependency, index) => dependencies[index] === dependency);
        let node = previous;
        if (!node || node.ref.contentHash !== state.hash || node.configHash !== configHash || !previousDependenciesMatch ||
          node.revision !== state.configRevision) {
          const definition = await plan.load(installed);
          const {id, name, version, contentHash} = packagePreview(installed);
          const ref = Object.freeze({id, name, version, contentHash});
          const context: PluginContext = {config: Object.freeze(config), configHash, ref, secret: key => secrets.get(key)};
          const activation = await definition.apply(context);
          if (manifest.provides.some(point => !activation.extensions[point])) {
            await activation.onDispose?.();
            throw new Error('插件未挂接声明的扩展点。');
          }
          node = {definition, ref, configHash, revision: state.configRevision, activation, dependencies, leases: 0};
        }
        next.set(state.id, {node, priority: state.priority});
        fail(state.id, 'active');
        return node;
      } catch (error) {
        fail(state.id, 'error', installed.sourceKind === 'builtin' && error instanceof Error ? error.message : '插件包内容损坏或沙箱启动失败。');
      } finally {visiting.delete(state.id);}
    };
    for (const state of plan.states) await visit(state);
    for (const {node} of this.entries) if (next.get(node.ref.id)?.node !== node) this.retired.add(node);
    this.entries = [...next.values()].sort((a, b) => a.priority - b.priority || a.node.ref.id.localeCompare(b.node.ref.id));
    this.statuses = statuses;
    this.disposeReady();
  }

  private disposeReady() {
    if (this.disposing) return;
    this.disposing = (async () => {
      for (;;) {
        const node = [...this.retired].find(candidate => candidate.leases === 0 &&
          ![...this.retired].some(other => other.dependencies.includes(candidate)));
        if (!node) break;
        this.retired.delete(node);
        this.draining.add(node);
        try {await node.activation.onDispose?.();} catch { /* Keep independent capabilities available. */ }
        finally {this.draining.delete(node);}
      }
    })().finally(() => {
      this.disposing = undefined;
      if ([...this.retired].some(candidate => !candidate.leases &&
        ![...this.retired].some(other => other.dependencies.includes(candidate)))) this.disposeReady();
    });
  }
  async close() {
    this.closed = true;
    for (const {node} of this.entries) this.retired.add(node);
    this.entries = [];
    this.disposeReady();
    await this.disposing;
  }
}
