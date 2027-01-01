import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(__dirname, '..');

function parseRootArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (argv[i].startsWith('--root=')) {
      return path.resolve(argv[i].slice('--root='.length));
    }
  }
  return defaultRoot;
}

const ROOT = parseRootArg(process.argv.slice(2));
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'tmp',
  '.data',
  '视频交付',
  '.next',
  '.vinext',
  'out',
  'coverage',
  '.alma-snapshots',
]);
const SOURCE_EXT_RE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u;
const BINARY_EXT_RE = /\.(?:onnx|icns|ico|png|jpe?g|webp|gif|svg|woff2?|ttf|otf|zip|tar|gz|mp4|mov|wav|mp3|pdf|bin|exe|dylib|so|node)$/iu;
const FORBIDDEN_TRACKED_EXT_RE = /\.(?:p8|p12|pfx|pem|key|mobileprovision|sqlite|sqlite3|db)$/iu;

const NODE_BUILTIN_SERVER_MODULES = new Set([
  'fs',
  'fs/promises',
  'child_process',
  'net',
  'tls',
  'worker_threads',
  'dgram',
  'sqlite',
  'http',
  'https',
  'http2',
  'os',
  'path',
  'crypto',
]);

const SECRET_PATTERNS = [
  { name: 'private-key-header', re: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----/u },
  { name: 'hardcoded-admin-token', re: /\bADMIN_TOKEN\s*=\s*['"][^'"]+['"]/u },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/u },
  { name: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/u },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/u },
  { name: 'sk-api-key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/u },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/u },
];

const violations = [];

function toPosixRel(filePath) {
  return path.relative(ROOT, filePath).split(path.sep).join('/');
}

function addViolation(rule, targetPath, detail) {
  const rel = path.isAbsolute(targetPath) ? toPosixRel(targetPath) : String(targetPath);
  violations.push(`[${rule}] ${rel}: ${detail}`);
}

function listFilesRecursive(dir, predicate) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(current, entry.name));
      } else if (entry.isFile()) {
        const full = path.join(current, entry.name);
        if (!predicate || predicate(full)) results.push(full);
      }
    }
  };
  walk(dir);
  return results.sort((a, b) => a.localeCompare(b));
}

/**
 * 仅剥离单行/多行注释（保留字符串字面量与换行），用于解析静态 import/export 与动态 import()/require()。
 */
function stripCommentsOnly(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const sc = code[i];
        out += sc;
        if (sc === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 屏蔽模板字面量文本，避免文案中的 "import ... from '...'" 触发误报。
 */
function maskTemplateLiterals(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const sc = code[i];
        out += sc;
        if (sc === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      continue;
    }
    if (ch === '`') {
      const start = i;
      i += 1;
      let braceDepth = 0;
      while (i < len) {
        if (code[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (code[i] === '$' && code[i + 1] === '{') {
          braceDepth += 1;
          i += 2;
          continue;
        }
        if (braceDepth > 0 && code[i] === '}') {
          braceDepth -= 1;
          i += 1;
          continue;
        }
        if (braceDepth === 0 && code[i] === '`') {
          i += 1;
          break;
        }
        i += 1;
      }
      const span = code.slice(start, i);
      out += span.replace(/[^\n]/gu, ' ');
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 剥离注释与字符串字面量内容，保留换行与结构分隔符，供动态 import()/require() 分析使用。
 */
function stripCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  const templateBraceStack = [];

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (templateBraceStack.length > 0 && ch === '}') {
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top === 0) {
        templateBraceStack.pop();
        out += ' ';
        i += 1;
        while (i < len) {
          const tc = code[i];
          if (tc === '\\') {
            i += 2;
            continue;
          }
          if (tc === '`') {
            out += '""';
            i += 1;
            break;
          }
          if (tc === '$' && code[i + 1] === '{') {
            templateBraceStack.push(0);
            out += ' ';
            i += 2;
            break;
          }
          if (tc === '\n') out += '\n';
          i += 1;
        }
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = top - 1;
      out += ch;
      i += 1;
      continue;
    }

    if (templateBraceStack.length > 0 && ch === '{') {
      templateBraceStack[templateBraceStack.length - 1] += 1;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        const sc = code[i];
        if (sc === '\\') {
          i += 2;
          continue;
        }
        if (sc === quote) {
          i += 1;
          break;
        }
        if (sc === '\n') out += '\n';
        i += 1;
      }
      out += '""';
      continue;
    }

    if (ch === '`') {
      i += 1;
      let hitExpr = false;
      while (i < len) {
        const tc = code[i];
        if (tc === '\\') {
          i += 2;
          continue;
        }
        if (tc === '`') {
          i += 1;
          break;
        }
        if (tc === '$' && code[i + 1] === '{') {
          templateBraceStack.push(0);
          out += ' ';
          i += 2;
          hitExpr = true;
          break;
        }
        if (tc === '\n') out += '\n';
        i += 1;
      }
      if (!hitExpr) out += '""';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * 判断 `import { type A, type B }` 或 `export { type A }` 是否为纯类型导入导出。
 */
function isNamedTypeOnlyClause(clause) {
  const trimmed = clause.trim();
  const braceMatch = /^\{([\s\S]*)\}$/u.exec(trimmed);
  if (!braceMatch) return false;
  const inner = braceMatch[1].trim();
  if (!inner) return true;
  const items = inner
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 && items.every((item) => /^type\s+/u.test(item));
}

/**
 * 解析源码中的所有静态 import/export ... from、动态 import('...') 与 require('...')。
 * 返回 `{ spec, kind, typeOnly }[]`。
 */
function extractImports(rawCode) {
  const noComments = stripCommentsOnly(rawCode);
  const masked = maskTemplateLiterals(noComments);
  const imports = [];

  // 1. 静态 import / export ... from 或 side-effect import '...'
  const staticRe = /(?:^|[;\n}])\s*(import|export)\s+(?:(type)\s+)?([\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gu;
  let match;
  while ((match = staticRe.exec(masked)) !== null) {
    const [, keyword, typeKeyword, clauseRaw = '', spec] = match;
    if (keyword === 'export' && !clauseRaw) continue;
    const withoutFrom = clauseRaw.replace(/\s+from\s+$/u, '').trim();
    const isTypeOnly = Boolean(typeKeyword) || (withoutFrom.length > 0 && isNamedTypeOnlyClause(withoutFrom));
    imports.push({ spec, kind: keyword, typeOnly: isTypeOnly });
  }

  // 2. 动态 import('...') 与 require('...')
  // 排除属性访问 obj.import(...) / obj.require(...)
  const callRe = /(?<![.\w$])(import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;
  while ((match = callRe.exec(masked)) !== null) {
    const [, callee, spec] = match;
    imports.push({ spec, kind: callee === 'import' ? 'dynamic-import' : 'require', typeOnly: false });
  }

  // 补充检测模板字符串中的动态 import(`node:...`) 等情况
  const cleaned = stripCommentsAndStrings(noComments);
  if (/(?<![.\w$])\bimport\s*\(\s*""/u.test(cleaned)) {
    // 静态字符串已被 callRe 捕获；保留扩展钩子
  }

  return imports;
}

function resolveSpecifier(fromFile, spec) {
  if (spec.startsWith('@/')) {
    return path.resolve(ROOT, spec.slice(2));
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return path.resolve(path.dirname(fromFile), spec);
  }
  return null;
}

function isNodeSpecifier(spec) {
  return spec.startsWith('node:') || NODE_BUILTIN_SERVER_MODULES.has(spec);
}

function checkClientBoundaries() {
  let count = 0;
  for (const dir of ['app', 'components', 'hooks']) {
    const files = listFilesRecursive(path.join(ROOT, dir), (f) => SOURCE_EXT_RE.test(f));
    for (const file of files) {
      count += 1;
      const code = fs.readFileSync(file, 'utf8');
      for (const imp of extractImports(code)) {
        if (imp.typeOnly) continue;
        if (isNodeSpecifier(imp.spec)) {
          addViolation('client-boundary', file, `客户端严禁值导入 Node 模块 (${imp.kind}): ${imp.spec}`);
          continue;
        }
        const resolved = resolveSpecifier(file, imp.spec);
        if (!resolved) continue;
        const rel = toPosixRel(resolved);
        const normalized = rel.replace(/\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u, '');
        if (
          /^(?:lib\/storage\/|local\/|desktop\/)/u.test(rel) ||
          normalized === 'lib/storage' ||
          normalized === 'lib/plugins/catalog' ||
          normalized === 'lib/history/lifecycle-server' ||
          normalized === 'local' ||
          normalized === 'desktop'
        ) {
          addViolation('client-boundary', file, `客户端严禁值导入服务端/桌面模块 (${imp.kind}): ${imp.spec} -> ${rel}`);
        }
      }
    }
  }
  return count;
}

function checkLibReverseImports() {
  const files = listFilesRecursive(path.join(ROOT, 'lib'), (f) => SOURCE_EXT_RE.test(f));
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    for (const imp of extractImports(code)) {
      const resolved = resolveSpecifier(file, imp.spec);
      if (!resolved) continue;
      const rel = toPosixRel(resolved);
      if (/^(?:app|components|hooks|local|desktop)(?:\/|$)/u.test(rel)) {
        addViolation(
          'lib-reverse-import',
          file,
          `领域层 lib/ 严禁反向导入 (${imp.typeOnly ? 'type' : imp.kind}): ${imp.spec} -> ${rel}`,
        );
      }
    }
  }
  return files.length;
}

async function checkBuiltinPluginSync() {
  const manifestPath = path.join(ROOT, 'scripts', 'builtin-plugin-files.mjs');
  const builtinDir = path.join(ROOT, 'plugins', 'builtin');
  if (!fs.existsSync(manifestPath)) {
    addViolation('builtin-plugin-sync', manifestPath, '缺少 scripts/builtin-plugin-files.mjs');
    return 0;
  }
  if (!fs.existsSync(builtinDir)) {
    addViolation('builtin-plugin-sync', builtinDir, '缺少 plugins/builtin/ 目录');
    return 0;
  }

  let builtinPluginFiles;
  try {
    const mod = await import(`${pathToFileURL(manifestPath).href}?t=${Date.now()}`);
    builtinPluginFiles = mod.builtinPluginFiles;
  } catch (err) {
    addViolation('builtin-plugin-sync', manifestPath, `无法加载 builtinPluginFiles: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }

  if (!builtinPluginFiles || typeof builtinPluginFiles !== 'object' || Array.isArray(builtinPluginFiles)) {
    addViolation('builtin-plugin-sync', manifestPath, 'builtinPluginFiles 必须为对象映射');
    return 0;
  }

  const actualFolders = fs
    .readdirSync(builtinDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const declaredFolderList = [];
  const entries = Object.entries(builtinPluginFiles);
  for (const [pluginId, value] of entries) {
    if (!Array.isArray(value) || value.length === 0 || typeof value[0] !== 'string' || !value[0]) {
      addViolation('builtin-plugin-sync', manifestPath, `${pluginId} 必须声明 [folderName, ...supportFiles]`);
      continue;
    }
    const [folder, ...support] = value;
    declaredFolderList.push(folder);

    const pluginEntryRel = `plugins/builtin/${folder}/index.ts`;
    const pluginEntryAbs = path.join(ROOT, pluginEntryRel);
    if (!fs.existsSync(pluginEntryAbs) || !fs.statSync(pluginEntryAbs).isFile()) {
      addViolation('builtin-plugin-sync', pluginEntryRel, `${pluginId} 缺少插件入口文件`);
    } else {
      const entryCode = fs.readFileSync(pluginEntryAbs, 'utf8');
      if (!entryCode.includes(pluginId)) {
        addViolation('builtin-plugin-sync', pluginEntryRel, `插件入口文件未包含声明的 pluginId 字面量: ${pluginId}`);
      }
    }

    for (const relSupport of support) {
      if (typeof relSupport !== 'string' || !relSupport) {
        addViolation('builtin-plugin-sync', manifestPath, `${pluginId} 包含无效支撑文件路径`);
        continue;
      }
      const absSupport = path.join(ROOT, relSupport);
      if (!fs.existsSync(absSupport) || !fs.statSync(absSupport).isFile()) {
        addViolation('builtin-plugin-sync', relSupport, `${pluginId} 声明的支撑文件不存在`);
      }
    }

    const folderAbs = path.join(builtinDir, folder);
    if (fs.existsSync(folderAbs) && fs.statSync(folderAbs).isDirectory()) {
      for (const fileName of fs.readdirSync(folderAbs)) {
        if (!fileName.endsWith('.ts') || fileName === 'index.ts') continue;
        const helperRel = `plugins/builtin/${folder}/${fileName}`;
        if (!support.includes(helperRel)) {
          addViolation('builtin-plugin-sync', helperRel, `${pluginId} 未将该辅助文件纳入 builtin-plugin-files.mjs 哈希列表`);
        }
      }
    }
  }

  const seenFolders = new Set();
  for (const folder of declaredFolderList) {
    if (seenFolders.has(folder)) {
      addViolation('builtin-plugin-sync', manifestPath, `重复映射内置插件子目录: ${folder}`);
    }
    seenFolders.add(folder);
  }

  for (const actual of actualFolders) {
    if (!seenFolders.has(actual)) {
      addViolation('builtin-plugin-sync', `plugins/builtin/${actual}`, '未在 scripts/builtin-plugin-files.mjs 中登记');
    }
  }
  const actualSet = new Set(actualFolders);
  for (const declared of seenFolders) {
    if (!actualSet.has(declared)) {
      addViolation('builtin-plugin-sync', manifestPath, `声明的 plugins/builtin/${declared} 子目录不存在`);
    }
  }

  const registryPath = path.join(builtinDir, 'index.ts');
  if (!fs.existsSync(registryPath)) {
    addViolation('builtin-plugin-sync', registryPath, '缺少 plugins/builtin/index.ts 注册入口');
  } else {
    const registryCode = fs.readFileSync(registryPath, 'utf8');
    const importedFolders = new Set();
    for (const imp of extractImports(registryCode)) {
      const m = /^\.\/([^/]+)\/index(?:\.ts)?$/u.exec(imp.spec);
      if (m) importedFolders.add(m[1]);
    }
    for (const folder of actualFolders) {
      if (!importedFolders.has(folder)) {
        addViolation('builtin-plugin-sync', registryPath, `plugins/builtin/${folder}/index.ts 未在注册入口导入`);
      }
    }
    for (const folder of importedFolders) {
      if (!actualSet.has(folder)) {
        addViolation('builtin-plugin-sync', registryPath, `注册入口引用了不存在的插件目录: ${folder}`);
      }
    }
  }

  return entries.length;
}

function getFilesForSecretHygiene() {
  const gitDir = path.join(ROOT, '.git');
  if (fs.existsSync(gitDir)) {
    try {
      const inside = execFileSync('git', ['-C', ROOT, 'rev-parse', '--is-inside-work-tree'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (inside === 'true') {
        const out = execFileSync('git', ['-C', ROOT, 'ls-files'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return out
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
      }
    } catch {
      // 无可用 git 工作树时回退夹具目录递归扫描
    }
  }
  return listFilesRecursive(ROOT).map((abs) => toPosixRel(abs));
}

function checkSecretHygiene() {
  const files = getFilesForSecretHygiene();
  for (const relPath of files) {
    if (relPath.startsWith('.data/') || FORBIDDEN_TRACKED_EXT_RE.test(relPath)) {
      addViolation('secret-hygiene', relPath, '禁止跟踪数据库、证书、私钥或 .data/ 目录文件');
      continue;
    }
    if (BINARY_EXT_RE.test(relPath)) continue;
    const absPath = path.join(ROOT, relPath);
    if (!fs.existsSync(absPath)) continue;
    let stat;
    try {
      stat = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    const text = fs.readFileSync(absPath, 'utf8');
    for (const { name, re } of SECRET_PATTERNS) {
      if (re.test(text)) {
        addViolation('secret-hygiene', relPath, `检测到疑似敏感密钥或私钥字面量 (${name})`);
      }
    }
  }
  return files.length;
}

const clientCount = checkClientBoundaries();
const libCount = checkLibReverseImports();
const pluginCount = await checkBuiltinPluginSync();
const scannedTrackedCount = checkSecretHygiene();

if (violations.length > 0) {
  console.error(`[boundaries] FAILED (${violations.length} violation(s)):`);
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `[boundaries] OK: checked ${clientCount} client files, ${libCount} lib files, ${pluginCount} builtin plugins, ${scannedTrackedCount} tracked/fixture files.`,
);
