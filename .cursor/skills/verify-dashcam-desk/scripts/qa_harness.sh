#!/usr/bin/env bash
set -euo pipefail

# Dashcam Desk 隔离 QA 演练脚本
# 安全边界：仅使用 0700 /tmp/dashcam-desk-qa-$RUN_ID/ 与独立脱敏证据目录 /tmp/dashcam-desk-qa-evidence/$RUN_ID/；
# 严禁读取/修改/移动/删除/暂存 视频交付/、.data/、AuthKey_*.p8、dist/、tmp/；
# 严禁向原仓库写入临时产物或构建输出，严禁触碰真实视频/车牌/GPS，严禁按进程名杀进程。

export PATH="${HOME}/.local/share/fnm/aliases/default/bin:${HOME}/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:${PATH}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../../.." && pwd)"

RUN_ID="${RUN_ID:-qa-manual}"
WORK_ROOT="/tmp/dashcam-desk-qa-${RUN_ID}"
DATA_DIR="${WORK_ROOT}/data"
WORKSPACE_DIR="${WORK_ROOT}/workspace"
FIXTURE_DIR="${WORK_ROOT}/boundary-fixtures"
ISO_HOME="${WORK_ROOT}/home"
ISO_TMP="${WORK_ROOT}/tmp"
STATE_FILE="${DATA_DIR}/qa_state.json"

EVIDENCE_DIR="/tmp/dashcam-desk-qa-evidence/${RUN_ID}"
TRANSCRIPT_DIR="${EVIDENCE_DIR}/transcripts"

cmd="${1:-}"
if [[ -z "${cmd}" ]]; then
  echo "用法: RUN_ID=<id> $0 {init|doctor|drive-boundaries|drive-domain|drive-local-e2e|drive-native-privacy|drive-all|audit|cleanup}" >&2
  exit 2
fi
shift || true

ensure_safe_run_id() {
  if [[ ! "${RUN_ID}" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "错误: RUN_ID 仅允许字母/数字/._-，当前值无效" >&2
    exit 2
  fi
}

redact_stream() {
  node -e '
const fs = require("node:fs");
const os = require("node:os");
const stateFile = process.argv[1];
let token = null;
if (fs.existsSync(stateFile)) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (typeof st.qa_token === "string" && st.qa_token.length >= 12) token = st.qa_token;
  } catch {}
}
let text = fs.readFileSync(0, "utf8");
if (token) text = text.split(token).join("[REDACTED_QA_TOKEN]");
const home = os.homedir();
if (home && home.length > 1) text = text.split(home).join("[REDACTED_HOME]");
text = text.replace(/([?&](?:token|api_key|key)=)[^&\s"]+/gi, "$1[REDACTED]");
text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, "[REDACTED_GH_TOKEN]");
text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, "[REDACTED_GH_PAT]");
text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]");
text = text.replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/g, "[REDACTED_SK_KEY]");
text = text.replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED_GOOGLE_KEY]");
process.stdout.write(text);
' "${STATE_FILE}"
}

write_meta() {
  local meta_file="$1"
  local label="$2"
  local rc="$3"
  shift 3
  node -e '
const fs = require("node:fs");
const os = require("node:os");
const [metaFile, label, rc, stateFile, ...cmdArgs] = process.argv.slice(1);
let token = null;
if (fs.existsSync(stateFile)) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (typeof st.qa_token === "string" && st.qa_token.length >= 12) token = st.qa_token;
  } catch {}
}
const home = os.homedir();
const clean = (s) => {
  let out = String(s);
  if (token) out = out.split(token).join("[REDACTED_QA_TOKEN]");
  if (home && home.length > 1) out = out.split(home).join("[REDACTED_HOME]");
  return out;
};
const meta = {
  label,
  exit_code: Number(rc),
  timestamp: new Date().toISOString(),
  command: cmdArgs.map(clean),
};
fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n", "utf8");
' "${meta_file}" "${label}" "${rc}" "${STATE_FILE}" "$@"
}

run_driver() {
  local label="$1"
  shift
  mkdir -p "${TRANSCRIPT_DIR}"
  local out_file="${TRANSCRIPT_DIR}/${label}.stdout.txt"
  local err_file="${TRANSCRIPT_DIR}/${label}.stderr.txt"
  local meta_file="${TRANSCRIPT_DIR}/${label}.meta.json"
  local rc=0
  set +e
  (
    set -euo pipefail
    "$@"
  ) >"${out_file}.raw" 2>"${err_file}.raw"
  rc=$?
  set -e
  redact_stream <"${out_file}.raw" >"${out_file}"
  redact_stream <"${err_file}.raw" >"${err_file}"
  rm -f "${out_file}.raw" "${err_file}.raw"
  write_meta "${meta_file}" "${label}" "${rc}" "${label}"
  echo "[${label}] exit_code=${rc}"
  cat "${out_file}"
  if [[ -s "${err_file}" ]]; then
    cat "${err_file}" >&2
  fi
  return "${rc}"
}

_ensure_isolated_workspace() {
  node - "${REPO_ROOT}" "${WORKSPACE_DIR}" <<'JS'
const fs = require('node:fs');
const path = require('node:path');

const [repoRoot, workspaceDir] = process.argv.slice(2);
const allowedEntries = [
  '.github',
  'app',
  'components',
  'config',
  'desktop',
  'hooks',
  'lib',
  'local',
  'models',
  'plugins',
  'public',
  'scripts',
  'tests',
  'types',
  'vite',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'vite.config.ts',
  'next.config.ts',
  'components.json',
  '.oxlintrc.json',
  '.oxfmtrc.json',
];

const skipNames = new Set(['.DS_Store', '.data', 'dist', 'tmp', '视频交付', '.git', 'node_modules']);
fs.mkdirSync(workspaceDir, { recursive: true });
fs.chmodSync(workspaceDir, 0o700);

const sentinel = path.join(workspaceDir, '.workspace-ready');
if (!fs.existsSync(sentinel)) {
  for (const name of allowedEntries) {
    const src = path.join(repoRoot, name);
    const dst = path.join(workspaceDir, name);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, dst, {
      recursive: true,
      filter: (p) => {
        const base = path.basename(p);
        if (skipNames.has(base)) return false;
        if (/^AuthKey_.*\.p8$/u.test(base)) return false;
        return true;
      },
    });
  }
  const nodeModulesDst = path.join(workspaceDir, 'node_modules');
  if (!fs.existsSync(nodeModulesDst)) {
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), nodeModulesDst, 'dir');
  }
  fs.writeFileSync(sentinel, new Date().toISOString() + '\n', 'utf8');
}
JS
  if [[ ! -f "${WORKSPACE_DIR}/dist/local/server.mjs" ]]; then
    (
      cd "${WORKSPACE_DIR}"
      HOME="${ISO_HOME}" TMPDIR="${ISO_TMP}" node scripts/build-local.mjs
    )
  fi
}

do_init() {
  ensure_safe_run_id
  mkdir -p "${DATA_DIR}" "${WORKSPACE_DIR}" "${FIXTURE_DIR}" "${ISO_HOME}" "${ISO_TMP}" "${TRANSCRIPT_DIR}"
  chmod 0700 "${WORK_ROOT}" "${DATA_DIR}" "${WORKSPACE_DIR}" "${FIXTURE_DIR}" "${ISO_HOME}" "${ISO_TMP}" "${EVIDENCE_DIR}" "${TRANSCRIPT_DIR}"

  node - "${REPO_ROOT}" "${WORK_ROOT}" "${DATA_DIR}" "${WORKSPACE_DIR}" "${FIXTURE_DIR}" "${EVIDENCE_DIR}" "${STATE_FILE}" "${RUN_ID}" <<'JS'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [repoRoot, workRoot, dataDir, workspaceDir, fixtureDir, evidenceDir, stateFile, runId] = process.argv.slice(2);

// 仅做顶层只读 lstat 元数据快照，严禁打开或读取受保护目录/文件内容
const protectedSnapshot = {};
const topEntries = fs.readdirSync(repoRoot);
const protectedNames = ['视频交付', '.data', ...topEntries.filter((n) => /^AuthKey_.*\.p8$/u.test(n)).sort()];
for (const name of protectedNames) {
  const full = path.join(repoRoot, name);
  try {
    const st = fs.lstatSync(full);
    protectedSnapshot[name] = {
      exists: true,
      isDir: st.isDirectory(),
      size: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
      ino: st.ino,
    };
  } catch {
    protectedSnapshot[name] = { exists: false };
  }
}

let gitStatusBaseline = [];
try {
  gitStatusBaseline = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .sort();
} catch {}

const state = {
  run_id: runId,
  work_root: workRoot,
  data_dir: dataDir,
  workspace_dir: workspaceDir,
  fixture_dir: fixtureDir,
  evidence_dir: evidenceDir,
  qa_token: `qa_tok_${crypto.randomBytes(20).toString('hex')}`,
  protected_snapshot: protectedSnapshot,
  git_status_baseline: gitStatusBaseline,
  created_at: new Date().toISOString(),
};
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
console.log(`已初始化隔离 QA 实例: WORK_ROOT=${workRoot}`);
console.log(`证据留存目录: EVIDENCE_DIR=${evidenceDir}`);
console.log(`已记录受保护项元数据基线数量: ${Object.keys(protectedSnapshot).length}`);
JS
}

do_doctor() {
  ensure_safe_run_id
  node - "${REPO_ROOT}" "${WORK_ROOT}" "${DATA_DIR}" "${EVIDENCE_DIR}" "${STATE_FILE}" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [repoRoot, workRoot, dataDir, evidenceDir, stateFile] = process.argv.slice(2);
const resolvedRepo = path.resolve(repoRoot);
const resolvedWork = path.resolve(workRoot);
const resolvedData = path.resolve(dataDir);
const resolvedEvidence = path.resolve(evidenceDir);

const [maj] = process.versions.node.split('.').map(Number);
const isMode0700 = (p) => fs.existsSync(p) && (fs.statSync(p).mode & 0o777) === 0o700;
const cmdVersion = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0];
  } catch {
    return null;
  }
};

const pnpmVersion = cmdVersion('pnpm', ['--version']);
const goVersion = cmdVersion('go', ['version']);
let ffmpegOk = false;
let videotoolboxOk = false;
try {
  const encoders = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  ffmpegOk = true;
  videotoolboxOk = encoders.includes('h264_videotoolbox');
} catch {}
const ffprobeOk = Boolean(cmdVersion('ffprobe', ['-version']));
const oxlintAvailable = fs.existsSync(path.join(repoRoot, 'node_modules', '.bin', 'oxlint'));
const fastCheckAvailable = fs.existsSync(path.join(repoRoot, 'node_modules', 'fast-check', 'package.json'));

const coreEntries = [
  'package.json',
  'scripts/check-boundaries.mjs',
  'scripts/build-local.mjs',
  'scripts/test-local.mjs',
  'scripts/test-mygo-native-source.mjs',
  'scripts/builtin-plugin-files.mjs',
  'tests/properties.test.ts',
];
const coreEntriesPresent = coreEntries.every((rel) => fs.existsSync(path.join(repoRoot, rel)));
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;

const checks = {
  node_version: process.versions.node,
  node_ge_22: maj >= 22,
  pnpm_version: pnpmVersion,
  pnpm_available: Boolean(pnpmVersion),
  go_version: goVersion,
  go_available: Boolean(goVersion),
  ffmpeg_available: ffmpegOk,
  ffprobe_available: ffprobeOk,
  videotoolbox_available: videotoolboxOk,
  oxlint_available: oxlintAvailable,
  fast_check_available: fastCheckAvailable,
  core_entries_present: coreEntriesPresent,
  work_dir_mode_0700: isMode0700(resolvedWork),
  data_dir_mode_0700: isMode0700(resolvedData),
  work_dir_outside_repo: !resolvedWork.startsWith(resolvedRepo + path.sep) && resolvedWork !== resolvedRepo,
  evidence_outside_work_root: !resolvedEvidence.startsWith(resolvedWork + path.sep) && resolvedEvidence !== resolvedWork,
  evidence_dir_writable: fs.existsSync(resolvedEvidence) && (() => {
    try { fs.accessSync(resolvedEvidence, fs.constants.W_OK); return true; } catch { return false; }
  })(),
};

const required = [
  'node_ge_22',
  'pnpm_available',
  'go_available',
  'ffmpeg_available',
  'ffprobe_available',
  'videotoolbox_available',
  'oxlint_available',
  'fast_check_available',
  'core_entries_present',
  'work_dir_mode_0700',
  'data_dir_mode_0700',
  'work_dir_outside_repo',
  'evidence_outside_work_root',
  'evidence_dir_writable',
];
const ok = required.every((k) => checks[k] === true);
console.log(JSON.stringify({ ok, run_id: state?.run_id || null, checks }, null, 2));
if (!ok) process.exit(1);
JS
}

_drive_boundaries_inner() {
  (cd "${REPO_ROOT}" && pnpm lint && node scripts/check-boundaries.mjs)
  node - "${REPO_ROOT}" "${FIXTURE_DIR}" <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [repoRoot, fixtureRoot] = process.argv.slice(2);
const checker = path.join(repoRoot, 'scripts', 'check-boundaries.mjs');

function makeFixture(name, mutate) {
  const dir = path.join(fixtureRoot, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'components'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib', 'storage'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'plugins', 'builtin', 'demo'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib', 'storage', 'media-index.ts'), 'export interface MediaIndex { id: string; }\nexport const store = {};\n');
  fs.writeFileSync(path.join(dir, 'components', 'ok.tsx'), "import type { MediaIndex } from '@/lib/storage/media-index';\nexport type X = MediaIndex;\n");
  fs.writeFileSync(path.join(dir, 'plugins', 'builtin', 'demo', 'index.ts'), "export const demo = { id: 'builtin.demo.sample' };\n");
  fs.writeFileSync(path.join(dir, 'plugins', 'builtin', 'index.ts'), "import { demo } from './demo/index.ts';\nexport const builtinPlugins = [demo];\n");
  fs.writeFileSync(path.join(dir, 'scripts', 'builtin-plugin-files.mjs'), "export const builtinPluginFiles = { 'builtin.demo.sample': ['demo'] };\n");
  mutate(dir);
  return spawnSync(process.execPath, [checker, '--root', dir], { encoding: 'utf8' });
}

// 0. 基准合法夹具（含客户端 import type）必须通过
const rBase = makeFixture('valid-type-import', () => {});
assert.equal(rBase.status, 0, rBase.stderr || rBase.stdout);

// 1. 客户端值导入 node:* 与 lib/storage/* 必须失败
const rClient = makeFixture('client-value-import', (d) => {
  fs.writeFileSync(path.join(d, 'components', 'bad.tsx'), "import { readFileSync } from 'node:fs';\nimport { store } from '@/lib/storage/media-index';\nconsole.log(readFileSync, store);\n");
});
assert.notEqual(rClient.status, 0);
assert.ok(rClient.stderr.includes('[client-boundary]'), rClient.stderr);

// 2. lib/ 反向导入 components/ 必须失败
const rLib = makeFixture('lib-reverse-import', (d) => {
  fs.writeFileSync(path.join(d, 'lib', 'bad.ts'), "import { X } from '../components/ok.tsx';\nexport type Y = X;\n");
});
assert.notEqual(rLib.status, 0);
assert.ok(rLib.stderr.includes('[lib-reverse-import]'), rLib.stderr);

// 3. plugins/builtin/ 新增未登记目录必须失败
const rPlugin = makeFixture('builtin-plugin-drift', (d) => {
  fs.mkdirSync(path.join(d, 'plugins', 'builtin', 'unregistered'), { recursive: true });
  fs.writeFileSync(path.join(d, 'plugins', 'builtin', 'unregistered', 'index.ts'), "export const id = 'builtin.unregistered';\n");
});
assert.notEqual(rPlugin.status, 0);
assert.ok(rPlugin.stderr.includes('[builtin-plugin-sync]'), rPlugin.stderr);

// 4. 含 .p8 证书与私钥头字面量必须失败
const rSecret = makeFixture('secret-hygiene', (d) => {
  fs.writeFileSync(path.join(d, 'AuthKey_SYNTHETIC.p8'), 'synthetic');
  fs.writeFileSync(path.join(d, 'lib', 'leak.ts'), "export const k = '-----BEGIN " + "PRIVATE KEY-----';\n");
});
assert.notEqual(rSecret.status, 0);
assert.ok(rSecret.stderr.includes('[secret-hygiene]'), rSecret.stderr);

console.log(JSON.stringify({
  ok: true,
  journey: 'architecture-boundaries-and-plugin-sync',
  repo_lint_ok: true,
  repo_boundaries_ok: true,
  allowed_client_type_import: true,
  rejected_client_value_import: true,
  rejected_lib_reverse_import: true,
  rejected_builtin_plugin_drift: true,
  rejected_secret_hygiene: true,
}, null, 2));
JS
}

_drive_domain_inner() {
  (cd "${REPO_ROOT}" && ./node_modules/.bin/tsc --noEmit --incremental false)
  (cd "${REPO_ROOT}" && pnpm run test:properties)
  (cd "${REPO_ROOT}" && pnpm test)
  (cd "${REPO_ROOT}/desktop/mygo" && go test -count=1 ./...)
  node - "${STATE_FILE}" <<'JS'
const fs = require('node:fs');
const st = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
console.log(JSON.stringify({
  ok: true,
  journey: 'domain-properties-and-unit-regression',
  typecheck_ok: true,
  properties_ok: true,
  ts_tests_ok: true,
  go_tests_ok: true,
  redaction_canary: st.qa_token,
}, null, 2));
JS
}

_drive_local_e2e_inner() {
  _ensure_isolated_workspace
  (
    cd "${WORKSPACE_DIR}"
    HOME="${ISO_HOME}" TMPDIR="${ISO_TMP}" node scripts/test-local.mjs
  )
  node - <<'JS'
console.log(JSON.stringify({
  ok: true,
  journey: 'isolated-local-build-and-e2e',
  isolated_workspace_used: true,
  build_local_ok: true,
  test_local_ok: true,
}, null, 2));
JS
}

_drive_native_privacy_inner() {
  _ensure_isolated_workspace
  (
    cd "${WORKSPACE_DIR}"
    HOME="${ISO_HOME}" TMPDIR="${ISO_TMP}" node scripts/test-mygo-native-source.mjs
  )
  node - "${REPO_ROOT}" <<'JS'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repoRoot = process.argv[2];
const tracked = execFileSync('git', ['-C', repoRoot, 'ls-files'], { encoding: 'utf8' })
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean);

const forbiddenExt = /\.(?:sqlite|sqlite3|db|p12|p8|pfx|pem|key|mp4|mov|dat)$/iu;
const badTracked = tracked.filter((f) => f.startsWith('.data/') || f.startsWith('视频交付/') || forbiddenExt.test(f));
assert.deepEqual(badTracked, [], `Forbidden tracked files: ${badTracked.join(', ')}`);

const badCodesign = /codesign[^\n]*--deep[^\n]*--sign\s+-/u;
const privateTcc = /\b(?:TCC\.db|kTCCService\w+|TCCAccessPreflight)\b/u;
function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      out.push(...walk(full));
    } else if (/\.(?:ts|tsx|js|mjs|cjs|go|sh|swift|m|py)$/u.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}
for (const sub of ['desktop', 'scripts', 'lib']) {
  for (const f of walk(path.join(repoRoot, sub))) {
    const text = fs.readFileSync(f, 'utf8');
    assert.equal(badCodesign.test(text), false, `Forbidden ad-hoc deep codesign in ${f}`);
    assert.equal(privateTcc.test(text), false, `Forbidden private TCC API in ${f}`);
  }
}

console.log(JSON.stringify({
  ok: true,
  journey: 'desktop-native-source-and-privacy-redlines',
  native_source_ok: true,
  tracked_privacy_ok: true,
  signing_and_tcc_ok: true,
}, null, 2));
JS
}

do_audit() {
  ensure_safe_run_id
  node - "${REPO_ROOT}" "${EVIDENCE_DIR}" "${STATE_FILE}" <<'JS'
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [repoRoot, evidenceDir, stateFile] = process.argv.slice(2);
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null;
const forbidden = [];
if (state && typeof state.qa_token === 'string' && state.qa_token.length >= 12) {
  forbidden.push(['literal_qa_token', state.qa_token]);
}
const home = os.homedir();
if (home && home.length > 1) forbidden.push(['literal_home_path', home]);

const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
];
const forbiddenEvidenceExt = /\.(?:mp4|mov|sqlite|sqlite3|db|p8|p12|pfx|pem|key)$/iu;

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name !== 'audit_report.json') out.push(full);
  }
  return out.sort();
}

const files = fs.existsSync(evidenceDir) ? walk(evidenceDir) : [];
const hits = {};
const mediaOrSecretArtifacts = [];
const failedDrivers = [];
const metaLabels = [];

for (const f of files) {
  const rel = path.relative(evidenceDir, f);
  if (forbiddenEvidenceExt.test(f)) {
    mediaOrSecretArtifacts.push(rel);
    continue;
  }
  const text = fs.readFileSync(f, 'utf8');
  if (f.endsWith('.meta.json')) {
    try {
      const meta = JSON.parse(text);
      metaLabels.push(meta.label);
      if (meta.exit_code !== 0) failedDrivers.push(rel);
    } catch {
      failedDrivers.push(rel);
    }
  }
  const found = [];
  for (const [label, lit] of forbidden) {
    if (text.includes(lit)) found.push(label);
  }
  for (const re of secretPatterns) {
    if (re.test(text)) found.push(re.source);
  }
  if (found.length > 0) hits[rel] = found;
}

// 核对受保护项 lstat 元数据未变化
let protectedUntouched = true;
const protectedDiffs = [];
if (state && state.protected_snapshot) {
  for (const [name, expected] of Object.entries(state.protected_snapshot)) {
    const full = path.join(repoRoot, name);
    let actual;
    try {
      const st = fs.lstatSync(full);
      actual = {
        exists: true,
        isDir: st.isDirectory(),
        size: st.size,
        mtimeMs: Math.floor(st.mtimeMs),
        ino: st.ino,
      };
    } catch {
      actual = { exists: false };
    }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      protectedUntouched = false;
      protectedDiffs.push({ name, expected, actual });
    }
  }
}

// 核对原仓库无新增 QA 泄漏产物
let repoClean = true;
let unexpectedEntries = [];
try {
  const current = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .sort();
  const baseline = new Set(state?.git_status_baseline || []);
  unexpectedEntries = current.filter((line) => !baseline.has(line));
  if (unexpectedEntries.length > 0) repoClean = false;
} catch {
  repoClean = false;
}

const requiredDrivers = ['drive-boundaries', 'drive-domain', 'drive-local-e2e', 'drive-native-privacy'];
const missingDrivers = requiredDrivers.filter((d) => !metaLabels.includes(d));

const report = {
  scanned_files: files.length,
  drivers_recorded: metaLabels.sort(),
  missing_drivers: missingDrivers,
  failed_drivers: failedDrivers,
  leak_hits: hits,
  forbidden_evidence_artifacts: mediaOrSecretArtifacts,
  protected_untouched: protectedUntouched,
  protected_diffs: protectedDiffs,
  repo_clean_of_qa_artifacts: repoClean,
  unexpected_repo_entries: unexpectedEntries,
  ok: files.length > 0
    && missingDrivers.length === 0
    && failedDrivers.length === 0
    && Object.keys(hits).length === 0
    && mediaOrSecretArtifacts.length === 0
    && protectedUntouched
    && repoClean,
};
fs.writeFileSync(path.join(evidenceDir, 'audit_report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
JS
}

do_cleanup() {
  ensure_safe_run_id
  if [[ -d "${DATA_DIR}" ]]; then
    for pidfile in "${DATA_DIR}"/*.pid; do
      [[ -f "${pidfile}" ]] || continue
      local pid
      pid="$(cat "${pidfile}" 2>/dev/null || true)"
      if [[ "${pid}" =~ ^[0-9]+$ ]] && kill -0 "${pid}" 2>/dev/null; then
        kill -TERM "${pid}" 2>/dev/null || true
        sleep 0.2
        if kill -0 "${pid}" 2>/dev/null; then
          kill -KILL "${pid}" 2>/dev/null || true
        fi
        echo "已停止隔离进程 PID=${pid}"
      fi
    done
  fi
  rm -rf "${WORK_ROOT}"
  echo "已清理临时实例目录: ${WORK_ROOT}"
  if [[ -d "${EVIDENCE_DIR}" ]]; then
    echo "已保留证据目录: ${EVIDENCE_DIR}"
    find "${EVIDENCE_DIR}" -maxdepth 3 -type f | sort
  else
    echo "警告: 未找到证据目录 ${EVIDENCE_DIR}" >&2
    exit 1
  fi
}

case "${cmd}" in
  init) do_init ;;
  doctor) do_doctor ;;
  drive-boundaries) ensure_safe_run_id; run_driver "drive-boundaries" _drive_boundaries_inner ;;
  drive-domain) ensure_safe_run_id; run_driver "drive-domain" _drive_domain_inner ;;
  drive-local-e2e) ensure_safe_run_id; run_driver "drive-local-e2e" _drive_local_e2e_inner ;;
  drive-native-privacy) ensure_safe_run_id; run_driver "drive-native-privacy" _drive_native_privacy_inner ;;
  drive-all)
    ensure_safe_run_id
    run_driver "drive-boundaries" _drive_boundaries_inner
    run_driver "drive-domain" _drive_domain_inner
    run_driver "drive-local-e2e" _drive_local_e2e_inner
    run_driver "drive-native-privacy" _drive_native_privacy_inner
    ;;
  audit) do_audit ;;
  cleanup) do_cleanup ;;
  *)
    echo "未知子命令: ${cmd}" >&2
    exit 2
    ;;
esac
