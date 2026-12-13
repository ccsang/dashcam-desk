import { chmodSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { CasePlugins, DesktopExtensionPoint, DesktopPluginManifest, PluginConfig, PluginPackagePreview, PluginPermissions, SecretBinding } from './contracts.ts';
import { permissions } from './manifest.ts';

export interface Installation {
  contentHash: string;
  manifest: DesktopPluginManifest;
  sourceKind: PluginPackagePreview['sourceKind'];
  sourceRef?: string;
  packageSignature?: string;
  packageKeyId?: string;
}
export interface PluginState {
  id: string;
  hash: string;
  previousHash?: string;
  enabled: boolean;
  priority: number;
  config: PluginConfig;
  configRevision: number;
}
export interface PluginSourceRecord {
  id: string;
  name: string;
  url: string;
  trustedKeyIds: string[];
  enabled: boolean;
  builtin: boolean;
  etag?: string;
  lastFetchedAt?: string;
  lastError?: string;
  updatedAt: string;
}
export interface PluginRevocationRecord {
  contentHash: string;
  sourceId: string;
  reason: string;
  revokedAt: string;
}
const schema = `
  CREATE TABLE plugin_installations (
    content_hash TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, version TEXT NOT NULL, runtime TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('builtin','local','registry')), source_ref TEXT,
    package_signature TEXT, package_key_id TEXT,
    manifest_json TEXT NOT NULL, installed_at TEXT NOT NULL, UNIQUE(plugin_id, version)
  ) STRICT;
  CREATE TABLE plugin_states (
    plugin_id TEXT PRIMARY KEY, active_hash TEXT NOT NULL, previous_hash TEXT, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    default_for_point TEXT, priority INTEGER NOT NULL DEFAULT 100, config_json TEXT NOT NULL DEFAULT '{}',
    config_revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE plugin_grants (
    plugin_id TEXT NOT NULL, content_hash TEXT NOT NULL, allowed_origins_json TEXT NOT NULL,
    secret_slots_json TEXT NOT NULL, image_access_json TEXT NOT NULL DEFAULT 'null',
    secret_bindings_json TEXT NOT NULL DEFAULT '[]',
    granted_at TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY(plugin_id, content_hash)
  ) STRICT;
  CREATE TABLE case_plugin_bindings (
    case_id TEXT PRIMARY KEY, source_plugin_id TEXT, source_plugin_version TEXT, source_plugin_hash TEXT, source_display_name TEXT,
    material_plugin_id TEXT, material_plugin_version TEXT, material_plugin_hash TEXT, material_display_name TEXT,
    transport_plugin_id TEXT, transport_plugin_version TEXT, transport_plugin_hash TEXT,
    geo_plugins_json TEXT NOT NULL DEFAULT '[]', plate_plugins_json TEXT NOT NULL DEFAULT '[]',
    platform_fields_json TEXT NOT NULL DEFAULT '{}', snapshot_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE submission_plugin_snapshots (
    job_id TEXT PRIMARY KEY, snapshot_json TEXT NOT NULL
  ) STRICT;
  CREATE TABLE plugin_sources (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, trusted_key_ids_json TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), builtin INTEGER NOT NULL DEFAULT 0,
    etag TEXT, last_fetched_at TEXT, last_error TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE plugin_revocations (
    content_hash TEXT PRIMARY KEY, source_id TEXT NOT NULL, reason TEXT NOT NULL, revoked_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE plugin_version_history (
    plugin_id TEXT NOT NULL, content_hash TEXT NOT NULL, config_json TEXT NOT NULL, activated_at TEXT NOT NULL,
    PRIMARY KEY(plugin_id, content_hash)
  ) STRICT;
  CREATE TABLE capability_bindings (
    point TEXT PRIMARY KEY, selected_plugin_id TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  PRAGMA user_version=3;
`;
const v1ToV2Migration = `
  ALTER TABLE plugin_states ADD COLUMN previous_hash TEXT;
  ALTER TABLE plugin_grants ADD COLUMN secret_bindings_json TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE IF NOT EXISTS plugin_sources (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, trusted_key_ids_json TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), builtin INTEGER NOT NULL DEFAULT 0,
    etag TEXT, last_fetched_at TEXT, last_error TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS plugin_revocations (
    content_hash TEXT PRIMARY KEY, source_id TEXT NOT NULL, reason TEXT NOT NULL, revoked_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS plugin_version_history (
    plugin_id TEXT NOT NULL, content_hash TEXT NOT NULL, config_json TEXT NOT NULL, activated_at TEXT NOT NULL,
    PRIMARY KEY(plugin_id, content_hash)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS capability_bindings (
    point TEXT PRIMARY KEY, selected_plugin_id TEXT, updated_at TEXT NOT NULL
  ) STRICT;
  PRAGMA user_version=2;
`;
const v2ToV3Migration = `
  ALTER TABLE plugin_installations ADD COLUMN package_signature TEXT;
  ALTER TABLE plugin_installations ADD COLUMN package_key_id TEXT;
  PRAGMA user_version=3;
`;

export function privateDirectory(path: string): string {
  mkdirSync(path, {recursive: true, mode: 0o700});
  if (!lstatSync(path).isDirectory()) throw new Error('插件资料路径必须是实际目录。');
  chmodSync(path, 0o700);
  return path;
}

function regularDatabaseFile(path: string) {
  const info = lstatSync(path, {throwIfNoEntry: false});
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('插件资料库路径无效。');
}

function openDatabase(path: string) {
  for (const suffix of ['', '-wal', '-shm']) regularDatabaseFile(path + suffix);
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 0) db.exec(`BEGIN IMMEDIATE; ${schema} COMMIT;`);
    else if (version === 1) db.exec(`BEGIN IMMEDIATE; ${v1ToV2Migration} ${v2ToV3Migration} COMMIT;`);
    else if (version === 2) {
      const cols = new Set(
        (db.prepare('PRAGMA table_info(plugin_installations)').all() as Array<{ name: string }>).map(row => row.name),
      );
      if (cols.has('package_signature') && cols.has('package_key_id')) {
        db.exec('BEGIN IMMEDIATE; PRAGMA user_version=3; COMMIT;');
      } else {
        db.exec(`BEGIN IMMEDIATE; ${v2ToV3Migration} COMMIT;`);
      }
    }
    else if (version !== 3) throw new Error('插件资料库版本不兼容。');
    if (db.prepare(`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name IN
      ('plugin_installations','plugin_states','plugin_grants','case_plugin_bindings','submission_plugin_snapshots','plugin_sources','plugin_revocations','plugin_version_history','capability_bindings')`).get()?.count !== 9)
      throw Object.assign(new Error('插件资料库结构损坏。'), {errcode: 11});
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
      throw Object.assign(new Error('插件资料库损坏。'), {errcode: 11});
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export const packagePreview = ({contentHash, manifest, sourceKind}: Installation): PluginPackagePreview => ({
  contentHash, version: manifest.version, id: manifest.id, name: manifest.name, manifest, sourceKind,
  permissions: permissions(manifest),
});

export class PluginStore {
  private readonly db: DatabaseSync;
  readonly basePath: string;
  readonly packages: string;
  readonly staging: string;
  readonly privatePath: string;

  constructor(profile: string) {
    const base = privateDirectory(join(profile, 'plugins'));
    this.basePath = base;
    this.packages = privateDirectory(join(base, 'packages'));
    this.staging = privateDirectory(join(base, 'staging'));
    this.privatePath = privateDirectory(join(profile, 'private'));
    const path = join(base, 'plugins.sqlite');
    try {this.db = openDatabase(path);} catch (error) {
      const code = (error as {errcode?: number}).errcode;
      if (code !== 11 && code !== 26) throw error;
      const backup = `${path}.corrupt-${randomUUID()}`;
      for (const suffix of ['', '-wal', '-shm']) {
        if (lstatSync(path + suffix, {throwIfNoEntry: false})) renameSync(path + suffix, backup + suffix);
      }
      this.db = openDatabase(path);
    }
    for (const name of readdirSync(this.staging)) rmSync(join(this.staging, name), {recursive: true, force: true});
  }
  close() {this.db.close();}
  transaction<T>(callback: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  installations(): Installation[] {
    return this.db.prepare('SELECT content_hash, manifest_json, source_kind, source_ref, package_signature, package_key_id FROM plugin_installations').all().map(row => ({
      contentHash: String(row.content_hash), manifest: JSON.parse(String(row.manifest_json)),
      sourceKind: row.source_kind as Installation['sourceKind'],
      ...(typeof row.source_ref === 'string' ? {sourceRef: row.source_ref} : {}),
      ...(typeof row.package_signature === 'string' ? {packageSignature: row.package_signature} : {}),
      ...(typeof row.package_key_id === 'string' ? {packageKeyId: row.package_key_id} : {}),
    }));
  }
  isHashReferencedByHistory(contentHash: string): boolean {
    const caseHit = this.db.prepare(`SELECT 1 FROM case_plugin_bindings WHERE
      source_plugin_hash=? OR material_plugin_hash=? OR transport_plugin_hash=? OR
      instr(geo_plugins_json, ?) > 0 OR instr(plate_plugins_json, ?) > 0 OR instr(snapshot_json, ?) > 0 LIMIT 1`)
      .get(contentHash, contentHash, contentHash, contentHash, contentHash, contentHash);
    if (caseHit) return true;
    const subHit = this.db.prepare('SELECT 1 FROM submission_plugin_snapshots WHERE instr(snapshot_json, ?) > 0 LIMIT 1')
      .get(contentHash);
    return Boolean(subHit);
  }
  register(installation: Installation) {
    const {contentHash, manifest, sourceKind, sourceRef, packageSignature, packageKeyId} = installation;
    const existing = this.db.prepare('SELECT content_hash, source_kind FROM plugin_installations WHERE plugin_id=? AND version=?')
      .get(manifest.id, manifest.version);
    let storedVersion = manifest.version;
    if (existing && existing.content_hash !== contentHash) {
      if (sourceKind === 'builtin' && existing.source_kind === 'builtin') {
        // Keep the original row available to older hosts. Manifest versions remain the same across builds.
        storedVersion = `${manifest.version}+${contentHash}`;
      } else {
        const activeState = this.db.prepare('SELECT 1 FROM plugin_states WHERE plugin_id=?').get(manifest.id);
        if (activeState || existing.source_kind === 'builtin' || sourceKind === 'builtin')
          throw new Error('同一插件版本已安装，内容哈希不同。');
        const oldHash = String(existing.content_hash);
        if (this.isHashReferencedByHistory(oldHash)) {
          this.db.prepare('UPDATE plugin_installations SET version=? WHERE content_hash=?')
            .run(`${manifest.version}+retired-${oldHash.slice(0, 8)}`, oldHash);
        } else {
          this.db.prepare('DELETE FROM plugin_installations WHERE content_hash=?').run(oldHash);
        }
      }
    }
    this.db.prepare(`INSERT OR IGNORE INTO plugin_installations
      (content_hash,plugin_id,version,runtime,source_kind,source_ref,package_signature,package_key_id,manifest_json,installed_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(contentHash, manifest.id, storedVersion, manifest.runtime, sourceKind, sourceRef ?? null,
        packageSignature ?? null, packageKeyId ?? null, JSON.stringify(manifest), new Date().toISOString());
  }
  unreferencedNonBuiltinHashes(): string[] {
    const rows = this.db.prepare(`SELECT content_hash, plugin_id FROM plugin_installations
      WHERE source_kind != 'builtin'
        AND content_hash NOT IN (SELECT active_hash FROM plugin_states)
        AND content_hash NOT IN (SELECT previous_hash FROM plugin_states WHERE previous_hash IS NOT NULL)`).all();
    return rows
      .filter(row => !this.isHashReferencedByHistory(String(row.content_hash)))
      .map(row => String(row.content_hash));
  }
  deleteInstallation(contentHash: string) {
    this.db.prepare('DELETE FROM plugin_installations WHERE content_hash=?').run(contentHash);
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM plugin_states WHERE plugin_id=?').run(id);
    this.db.prepare('DELETE FROM plugin_grants WHERE plugin_id=?').run(id);
    this.db.prepare('DELETE FROM plugin_version_history WHERE plugin_id=?').run(id);
    this.db.prepare('UPDATE capability_bindings SET selected_plugin_id=NULL WHERE selected_plugin_id=?').run(id);
  }
  states(): PluginState[] {
    return this.db.prepare('SELECT * FROM plugin_states ORDER BY plugin_id').all().map(row => ({
      id: String(row.plugin_id), hash: String(row.active_hash),
      ...(typeof row.previous_hash === 'string' && row.previous_hash ? {previousHash: row.previous_hash} : {}),
      enabled: row.enabled === 1, priority: Number(row.priority),
      config: JSON.parse(String(row.config_json)), configRevision: Number(row.config_revision),
    }));
  }
  saveState(state: PluginState) {
    this.db.prepare(`INSERT INTO plugin_states (plugin_id,active_hash,previous_hash,enabled,priority,config_json,config_revision,updated_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(plugin_id) DO UPDATE SET active_hash=excluded.active_hash, previous_hash=excluded.previous_hash,
      enabled=excluded.enabled, priority=excluded.priority, config_json=excluded.config_json,
      config_revision=excluded.config_revision, updated_at=excluded.updated_at`)
      .run(state.id, state.hash, state.previousHash ?? null, Number(state.enabled), state.priority,
        JSON.stringify(state.config), state.configRevision, new Date().toISOString());
  }
  grant(installation: Installation) {
    const {allowedOrigins, secretSlots, imageAccess, secretBindings} = permissions(installation.manifest);
    this.db.prepare(`INSERT OR REPLACE INTO plugin_grants
      (plugin_id, content_hash, allowed_origins_json, secret_slots_json, image_access_json, secret_bindings_json, granted_at, revoked_at)
      VALUES(?,?,?,?,?,?,?,NULL)`).run(installation.manifest.id,
      installation.contentHash, JSON.stringify(allowedOrigins), JSON.stringify(secretSlots.map(slot => slot.key)),
      JSON.stringify(imageAccess ?? null), JSON.stringify(secretBindings ?? []), new Date().toISOString());
  }
  hasGrant(installation: Installation): boolean {
    const row = this.db.prepare('SELECT * FROM plugin_grants WHERE plugin_id=? AND content_hash=? AND revoked_at IS NULL')
      .get(installation.manifest.id, installation.contentHash);
    if (!row) return false;
    const scope: PluginPermissions = permissions(installation.manifest);
    return row.allowed_origins_json === JSON.stringify(scope.allowedOrigins) &&
      row.secret_slots_json === JSON.stringify(scope.secretSlots.map(s => s.key)) &&
      row.image_access_json === JSON.stringify(scope.imageAccess ?? null) &&
      (row.secret_bindings_json ?? '[]') === JSON.stringify((scope as {secretBindings?: SecretBinding[]}).secretBindings ?? []);
  }
  saveVersionConfig(pluginId: string, contentHash: string, config: PluginConfig) {
    this.db.prepare(`INSERT INTO plugin_version_history (plugin_id, content_hash, config_json, activated_at)
      VALUES(?,?,?,?) ON CONFLICT(plugin_id, content_hash) DO UPDATE SET config_json=excluded.config_json, activated_at=excluded.activated_at`)
      .run(pluginId, contentHash, JSON.stringify(config), new Date().toISOString());
  }
  versionConfig(pluginId: string, contentHash: string): PluginConfig | undefined {
    const row = this.db.prepare('SELECT config_json FROM plugin_version_history WHERE plugin_id=? AND content_hash=?')
      .get(pluginId, contentHash);
    return row ? JSON.parse(String(row.config_json)) as PluginConfig : undefined;
  }
  defaultBindings(): Partial<Record<DesktopExtensionPoint, string>> {
    const rows = this.db.prepare('SELECT point, selected_plugin_id FROM capability_bindings WHERE selected_plugin_id IS NOT NULL').all();
    return Object.fromEntries(rows.map(row => [String(row.point), String(row.selected_plugin_id)])) as Partial<Record<DesktopExtensionPoint, string>>;
  }
  setDefaultBinding(point: DesktopExtensionPoint, pluginId: string | null) {
    this.db.prepare(`INSERT INTO capability_bindings (point, selected_plugin_id, updated_at) VALUES(?,?,?)
      ON CONFLICT(point) DO UPDATE SET selected_plugin_id=excluded.selected_plugin_id, updated_at=excluded.updated_at`)
      .run(point, pluginId, new Date().toISOString());
  }
  sources(): PluginSourceRecord[] {
    return this.db.prepare('SELECT * FROM plugin_sources ORDER BY builtin DESC, id ASC').all().map(row => ({
      id: String(row.id),
      name: String(row.name),
      url: String(row.url),
      trustedKeyIds: JSON.parse(String(row.trusted_key_ids_json)) as string[],
      enabled: row.enabled === 1,
      builtin: row.builtin === 1,
      ...(typeof row.etag === 'string' ? {etag: row.etag} : {}),
      ...(typeof row.last_fetched_at === 'string' ? {lastFetchedAt: row.last_fetched_at} : {}),
      ...(typeof row.last_error === 'string' ? {lastError: row.last_error} : {}),
      updatedAt: String(row.updated_at),
    }));
  }
  saveSource(source: PluginSourceRecord) {
    this.db.prepare(`INSERT INTO plugin_sources (id,name,url,trusted_key_ids_json,enabled,builtin,etag,last_fetched_at,last_error,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url,
      trusted_key_ids_json=excluded.trusted_key_ids_json, enabled=excluded.enabled, builtin=excluded.builtin,
      etag=excluded.etag, last_fetched_at=excluded.last_fetched_at, last_error=excluded.last_error, updated_at=excluded.updated_at`)
      .run(source.id, source.name, source.url, JSON.stringify(source.trustedKeyIds), Number(source.enabled), Number(source.builtin),
        source.etag ?? null, source.lastFetchedAt ?? null, source.lastError ?? null, source.updatedAt);
  }
  removeSource(id: string) {
    this.db.prepare('DELETE FROM plugin_sources WHERE id=? AND builtin=0').run(id);
  }
  revocation(contentHash: string): PluginRevocationRecord | undefined {
    const row = this.db.prepare('SELECT content_hash, source_id, reason, revoked_at FROM plugin_revocations WHERE content_hash=?')
      .get(contentHash);
    return row ? {
      contentHash: String(row.content_hash),
      sourceId: String(row.source_id),
      reason: String(row.reason),
      revokedAt: String(row.revoked_at),
    } : undefined;
  }
  revocations(): PluginRevocationRecord[] {
    return this.db.prepare('SELECT content_hash, source_id, reason, revoked_at FROM plugin_revocations').all().map(row => ({
      contentHash: String(row.content_hash),
      sourceId: String(row.source_id),
      reason: String(row.reason),
      revokedAt: String(row.revoked_at),
    }));
  }
  replaceRevocations(sourceId: string, entries: ReadonlyArray<{contentHash: string; reason: string; revokedAt?: string}>) {
    this.db.prepare('DELETE FROM plugin_revocations WHERE source_id=?').run(sourceId);
    const now = new Date().toISOString();
    const insert = this.db.prepare('INSERT OR REPLACE INTO plugin_revocations (content_hash, source_id, reason, revoked_at) VALUES(?,?,?,?)');
    for (const entry of entries) {
      insert.run(entry.contentHash, sourceId, entry.reason || '目录源已撤销此版本', entry.revokedAt ?? now);
    }
  }
  bindSubmission(jobId: string, snapshot: CasePlugins) {
    this.db.prepare('INSERT OR IGNORE INTO submission_plugin_snapshots VALUES(?,?)').run(jobId, JSON.stringify(snapshot));
  }
  submissionPlugins(jobId: string): CasePlugins | undefined {
    const row = this.db.prepare('SELECT snapshot_json FROM submission_plugin_snapshots WHERE job_id=?').get(jobId);
    return row ? JSON.parse(String(row.snapshot_json)) : undefined;
  }
  casePlugins(caseId: string): CasePlugins {
    const row = this.db.prepare('SELECT snapshot_json FROM case_plugin_bindings WHERE case_id=?').get(caseId);
    return row ? JSON.parse(String(row.snapshot_json)) : {};
  }
  bindCase(caseId: string, update: CasePlugins) {
    const snapshot = {...this.casePlugins(caseId), ...update};
    const source = snapshot.source, material = snapshot.material, transport = snapshot.transport;
    this.db.prepare(`INSERT INTO case_plugin_bindings
      (case_id,source_plugin_id,source_plugin_version,source_plugin_hash,source_display_name,
      material_plugin_id,material_plugin_version,material_plugin_hash,material_display_name,
      transport_plugin_id,transport_plugin_version,transport_plugin_hash,geo_plugins_json,plate_plugins_json,snapshot_json,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(case_id) DO UPDATE SET
      source_plugin_id=excluded.source_plugin_id, source_plugin_version=excluded.source_plugin_version,
      source_plugin_hash=excluded.source_plugin_hash, source_display_name=excluded.source_display_name,
      material_plugin_id=excluded.material_plugin_id, material_plugin_version=excluded.material_plugin_version,
      material_plugin_hash=excluded.material_plugin_hash, material_display_name=excluded.material_display_name,
      transport_plugin_id=excluded.transport_plugin_id, transport_plugin_version=excluded.transport_plugin_version,
      transport_plugin_hash=excluded.transport_plugin_hash, geo_plugins_json=excluded.geo_plugins_json,
      plate_plugins_json=excluded.plate_plugins_json, snapshot_json=excluded.snapshot_json, updated_at=excluded.updated_at`)
      .run(caseId, source?.id ?? null, source?.version ?? null, source?.contentHash ?? null, source?.name ?? null,
        material?.id ?? null, material?.version ?? null, material?.contentHash ?? null, material?.name ?? null,
        transport?.id ?? null, transport?.version ?? null, transport?.contentHash ?? null,
        JSON.stringify(snapshot.geo ?? []), JSON.stringify(snapshot.plate ?? []), JSON.stringify(snapshot), new Date().toISOString());
    return snapshot;
  }
}
