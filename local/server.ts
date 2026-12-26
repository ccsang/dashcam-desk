import { PluginRegistry } from '../lib/plugins/registry.ts';
import { LocalAmapSettingsStore, normalizeAmapKey } from '../lib/recognition/amap-settings-store.ts';
import { amapPluginId, amapSecretSlot } from '../lib/plugins/legacy-geo.ts';
import { selectHostBuiltinPlugins, builtinPluginHashes } from '../plugins/builtin/index.ts';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {constants,createReadStream,writeSync} from 'node:fs';
import {access,open,stat,realpath} from 'node:fs/promises';
import {resolve,extname,isAbsolute,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {installRoutes} from '../vite/local-media-plugin';
import {MediaIndex,SharedDatabaseError} from '../lib/storage/media-index';
import {MediaScanner} from '../lib/scanner/media-scanner';
import {desktopProfile,desktopTestEnvironment,prepareDesktopTestWorkspace,prepareMyGoWorkspace} from '../desktop/shared/desktop-profile.mjs';
import {assertDesktopTestPath,isDesktopTest} from '../lib/runtime/desktop-test.ts';

async function readMyGoSharedDatabase(packageRoot: string): Promise<string | undefined> {
  const manifestPath = resolve(packageRoot, 'mygo-shared-database.json');
  let manifest;
  try {
    manifest = await open(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const info = await manifest.stat();
    if (!info.isFile() || info.nlink !== 1) throw new SharedDatabaseError('invalid');
    const config: unknown = JSON.parse(await manifest.readFile('utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        !('schemaVersion' in config) || config.schemaVersion !== 1 ||
        !('databasePath' in config) || typeof config.databasePath !== 'string') {
      throw new SharedDatabaseError('invalid');
    }
    return config.databasePath;
  } finally {
    await manifest.close();
  }
}

function failMyGoSharedDatabase(error: unknown): never {
  const failure = error instanceof SharedDatabaseError ? error : new SharedDatabaseError('invalid');
  writeSync(1, `EVIDENCE_MYGO_SHARED_DATABASE_ERROR ${failure.reason}\n`);
  throw failure;
}

async function readMyGoPlateDataRoot(packageRoot: string): Promise<string | undefined> {
  try {
    const manifest = await open(resolve(packageRoot, 'mygo-plate-data.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await manifest.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > 8 * 1024) return;
      const config: unknown = JSON.parse(await manifest.readFile('utf8'));
      if (config && typeof config === 'object' &&
          'schemaVersion' in config && config.schemaVersion === 1 &&
          'dataRoot' in config && typeof config.dataRoot === 'string' && isAbsolute(config.dataRoot)) {
        return config.dataRoot;
      }
    } finally {
      await manifest.close();
    }
  } catch {
    // Plate OCR is optional. Keep the workspace defaults if the binding cannot be read.
  }
}

async function applyMyGoPlateDefaults(packageRoot: string) {
  const dataRoot = await readMyGoPlateDataRoot(packageRoot);
  if (!dataRoot) return;

  if (!process.env.HYPERLPR_PYTHON) {
    // Launch through the venv symlink so Python picks up its pyvenv.cfg.
    const python = resolve(dataRoot, 'hyperlpr-venv/bin/python');
    if ((await stat(python).catch(() => null))?.isFile() &&
        await access(python, constants.X_OK).then(() => true, () => false)) {
      process.env.HYPERLPR_PYTHON = python;
      process.env.PYTHONDONTWRITEBYTECODE = '1';
    }
  }
  if (!process.env.PLATE_AUX_MODEL_DIR) {
    const model = resolve(dataRoot, 'models/plate-reader');
    if ((await stat(model).catch(() => null))?.isDirectory()) {
      process.env.PLATE_AUX_MODEL_DIR = model;
    }
  }
}

// The compiled server lives under <app>/dist/local.  Packaged Electron builds
// may bind processing/storage to the source workspace while keeping the static
// client beside this server inside the app bundle.
const packageRoot=resolve(fileURLToPath(new URL('../../',import.meta.url)));
if (!process.env.ACCIDANT_APP_ROOT) process.env.ACCIDANT_APP_ROOT = packageRoot;
const testProfile=isDesktopTest()?desktopProfile({channel:'test',testRoot:process.env.ACCIDANT_TEST_ROOT,
  workspaceRoot:resolve(process.env.ACCIDANT_TEST_ROOT||'', 'workspace')},{}):null;
if(testProfile?.channel==='test'){
  await prepareDesktopTestWorkspace(testProfile,packageRoot);
  Object.assign(process.env,desktopTestEnvironment(testProfile));
  await import(pathToFileURL(resolve(packageRoot,'desktop/shared/test-network.mjs')).href);
}
const mygoProfile = process.env.ACCIDANT_DESKTOP_CHANNEL === 'production'
  ? process.env.ACCIDANT_MYGO_PROFILE : undefined;
const mygoNativePlayerToken = testProfile || mygoProfile
  ? process.env.ACCIDANT_MYGO_NATIVE_PLAYER_TOKEN : undefined;
const configuredRoot=process.env.ACCIDANT_WORKSPACE_ROOT?.trim();
const project = mygoProfile
  ? await prepareMyGoWorkspace(mygoProfile, packageRoot)
  : resolve(configuredRoot || packageRoot);
process.chdir(project);
if(!testProfile)for(const name of ['.env','.env.local']) {try{process.loadEnvFile(resolve(project,name));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
if (mygoProfile) await applyMyGoPlateDefaults(packageRoot);
const client=resolve(packageRoot,'dist/local/client');
const databasePath = resolve(project, '.data/media-index.sqlite');
const sharedDatabasePath = mygoProfile
  ? await readMyGoSharedDatabase(packageRoot).catch(failMyGoSharedDatabase)
  : undefined;
const index = sharedDatabasePath === undefined
  ? new MediaIndex(mygoProfile ? databasePath : process.env.LOCAL_DATABASE_PATH || databasePath)
  : openMyGoSharedDatabase(sharedDatabasePath);

function openMyGoSharedDatabase(path: string): MediaIndex {
  try {
    return new MediaIndex(path, { sharedExisting: true });
  } catch (error) {
    failMyGoSharedDatabase(error);
  }
}
if(testProfile?.channel==='test'){
  const output=index.getPreference('outputDirectory')??testProfile.exports;
  await assertDesktopTestPath(output);
  index.setPreference('outputDirectory',output);
} else if (mygoProfile && sharedDatabasePath === undefined && !index.getPreference('outputDirectory')) {
  index.setPreference('outputDirectory', resolve(mygoProfile, 'exports'));
}
const submissionProfilePath = mygoProfile
  ? resolve(mygoProfile, 'private/submission-profile.json') : process.env.LOCAL_SUBMISSION_PROFILE_PATH;
const pluginProfile = mygoProfile ?? (process.env.ACCIDANT_MYGO_PLUGINS === '1' && testProfile?.channel === 'test' ? testProfile.testRoot : undefined);
let localHandler: (request:IncomingMessage,response:ServerResponse,next:()=>void)=>void;
const amapSettingsPath = mygoProfile ? resolve(mygoProfile, 'private/amap-settings.json') : undefined;
const legacyAmap = amapSettingsPath ? new LocalAmapSettingsStore(amapSettingsPath) : undefined;
let trustedPublishers: Record<string, string> | undefined;
if (process.env.ACCIDANT_MYGO_TRUSTED_PUBLISHERS_JSON) {
  try {
    const parsed = JSON.parse(process.env.ACCIDANT_MYGO_TRUSTED_PUBLISHERS_JSON) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      trustedPublishers = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
    }
  } catch { /* Ignore malformed test override. */ }
}
const allowLoopbackForTest = Boolean(testProfile && process.env.ACCIDANT_MYGO_ALLOW_LOOPBACK_PLUGINS === '1');
const testCa = allowLoopbackForTest && process.env.ACCIDANT_MYGO_TEST_CA_PATH
  ? await open(process.env.ACCIDANT_MYGO_TEST_CA_PATH, constants.O_RDONLY | constants.O_NOFOLLOW).then(async h => {
      try { return await h.readFile(); } finally { await h.close(); }
    }).catch(() => undefined)
  : undefined;
if (!process.env.ACCIDANT_VT_SR_HELPER) {
  const bundledVtSr = resolve(packageRoot, 'runtime/vt-sr-ocr');
  if ((await stat(bundledVtSr).catch(() => null))?.isFile()) {
    process.env.ACCIDANT_VT_SR_HELPER = bundledVtSr;
  }
}
if (!process.env.ACCIDANT_VISION_OCR_HELPER) {
  const bundledVisionOcr = resolve(packageRoot, 'runtime/vision-ocr');
  if ((await stat(bundledVisionOcr).catch(() => null))?.isFile()) {
    process.env.ACCIDANT_VISION_OCR_HELPER = bundledVisionOcr;
  }
}
const plugins = pluginProfile ? await PluginRegistry.open({
  profile: pluginProfile,
  builtins: selectHostBuiltinPlugins(),
  builtinHashes: builtinPluginHashes,
  ...(trustedPublishers ? {trustedPublishers} : {}),
  ...(allowLoopbackForTest ? {allowLoopbackForTest} : {}),
  ...(testCa ? {testCa} : {}),
}) : undefined;
if (plugins) {
  const existingAmap = plugins.list().find(entry => entry.id === amapPluginId)?.configuredSecrets.includes(amapSecretSlot);
  if (!existingAmap) {
    const migratedKey = legacyAmap?.load() ?? normalizeAmapKey(process.env.AMAP_WEB_SERVICE_KEY);
    if (migratedKey) await plugins.saveSecrets(amapPluginId, {[amapSecretSlot]: migratedKey}).catch(() => {});
  }
}
const stopRoutes=installRoutes({config:{root:project},middlewares:{use(handler){localHandler=handler;}}},index,new MediaScanner(index),{
  desktopToken:process.env.ACCIDANT_DESKTOP_TOKEN,
  mygoNativePlayerToken,
  submissionProfilePath,
  plugins,
  webSession:process.env.ACCIDANT_MYGO_WEB_SESSION,
  amapSettingsPath,
});
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.ico':'image/x-icon'};
async function servePage(request:IncomingMessage,response:ServerResponse) {
  if(!['GET','HEAD'].includes(request.method??'')){response.writeHead(405).end();return;}
  const pathname=decodeURIComponent(new URL(request.url??'/','http://localhost').pathname);
  const path=resolve(client,pathname==='/'?'index.html':`.${pathname}`);
  if(!path.startsWith(client+sep)){response.writeHead(403).end();return;}
  try {
    const canonical=await realpath(path);
    const info=await stat(canonical);
    if(!canonical.startsWith(client+sep)||!info.isFile()){response.writeHead(404).end();return;}
    response.writeHead(200,{'Content-Type':mime[extname(path)]??'application/octet-stream','Content-Length':info.size,'X-Content-Type-Options':'nosniff','Cache-Control':pathname.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache'});
    if(request.method==='HEAD')response.end();else createReadStream(canonical).on('error',()=>response.destroy()).pipe(response);
  }catch{response.writeHead(404).end();}
}
const server=createServer((request,response)=>{
  // Local media remains available only to the loopback page, including POSTs.
  const host=request.headers.host;
  if(!host||!['localhost','127.0.0.1'].includes(host.split(':')[0])){response.writeHead(403).end();return;}
  if(request.headers.origin&&request.headers.origin!==`http://${host}`){response.writeHead(403).end();return;}
  localHandler(request,response,()=>{void servePage(request,response).catch(()=>{if(!response.headersSent)response.writeHead(400);response.end();});});
});
server.once('close',()=>{stopRoutes();index.close();void plugins?.close();});
server.on('error',error=>{console.error(error.message);stopRoutes();index.close();process.exitCode=1;});
const port=Number(process.env.PORT??3000);
if(!Number.isInteger(port)||port<0||port>65535)throw new Error('PORT 必须是有效端口号。');
server.listen(port,'127.0.0.1',()=>{const address=server.address();const actualPort=typeof address==='object'&&address?address.port:port;const url=`http://127.0.0.1:${actualPort}/`;console.log(`EVIDENCE_LOCAL_SERVER_READY ${url}`);console.log(`证据台本地服务：${url}`);});
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{stopRoutes();server.close();server.closeIdleConnections();});
