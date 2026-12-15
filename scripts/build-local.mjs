import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

const project=process.cwd();
const pluginFiles = {
  'builtin.source.vantrue': ['source-vantrue', 'lib/media/date.ts', 'lib/media/gps-dat.ts', 'lib/plugins/source-policy.ts'],
  'builtin.source.generic': ['source-generic', 'lib/media/date.ts', 'lib/plugins/source-policy.ts'],
  'builtin.anchor.photo': ['anchor-photo'],
  'builtin.anchor.locked-video': ['anchor-locked-video'],
  'builtin.anchor.all-videos': ['anchor-all-videos', 'plugins/builtin/anchor-locked-video/index.ts'],
  'builtin.platform.offline': ['platform-offline', 'lib/export/case-summary.ts'],
  'builtin.geo.amap': ['geo-amap', 'lib/recognition/map-roads.ts', 'lib/recognition/location-fields.ts'],
  'builtin.geo.apple': ['geo-apple', 'scripts/reverse-geocode-json.swift'],
  'builtin.plate.apple-vision': ['plate-apple-vision', 'scripts/vision-text-json.swift', 'lib/plugins/plate-script.ts'],
  'builtin.plate.hyperlpr3': ['plate-hyperlpr3', 'lib/recognition/hyperlpr-onnx.ts', 'lib/plugins/plate-script.ts'],
  'builtin.plate.aux-onnx': ['plate-aux-onnx', 'scripts/plate-target-json.py', 'lib/recognition/plate-aux.ts'],
  'builtin.judgment.gemini': ['judgment-gemini', 'lib/recognition/cloud-judgment.ts', 'lib/recognition/review-ai.ts'],
};
const builtinHashes = Object.fromEntries(await Promise.all(Object.entries(pluginFiles).map(async ([id, [folder, ...support]]) => {
  const digest = createHash('sha256').update(id);
  for (const file of [`plugins/builtin/${folder}/index.ts`, ...support]) {
    const contents = await readFile(resolve(project, file));
    digest.update(`${file}:${contents.length}:`).update(contents);
  }
  return [id, digest.digest('hex')];
})));
await build({configFile:false,root:resolve(project,'local'),publicDir:resolve(project,'public'),
  resolve:{alias:{'@':project,'next/image':'vinext/shims/image'}},plugins:[react()],css:{postcss:{plugins:[tailwindcss()]}},
  build:{outDir:resolve(project,'dist/local/client'),emptyOutDir:true}});
await build({configFile:false,root:project,ssr:{noExternal:['yazl','buffer-crc32','ajv']},
  define:{__MYGO_BUILTIN_HASHES__:JSON.stringify(builtinHashes)},
  build:{ssr:'local/server.ts',target:'node22',outDir:'dist/local',emptyOutDir:false,
    rolldownOptions:{output:{entryFileNames:'server.mjs'}}}});

await build({configFile:false,root:project,ssr:{noExternal:['yazl','buffer-crc32']},build:{ssr:'local/recover.ts',target:'node22',outDir:'dist/local',emptyOutDir:false,rolldownOptions:{output:{entryFileNames:'recover.mjs'}}}});

await build({configFile:false,root:project,build:{ssr:'lib/plugins/recipe-worker.ts',target:'node22',outDir:'dist/local',emptyOutDir:false,
  rolldownOptions:{output:{entryFileNames:'recipe-worker.mjs'}}}});
