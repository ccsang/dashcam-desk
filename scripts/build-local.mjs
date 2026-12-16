import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {builtinPluginFiles} from './builtin-plugin-files.mjs';

const project=process.cwd();
const builtinHashes = Object.fromEntries(await Promise.all(Object.entries(builtinPluginFiles).map(async ([id, [folder, ...support]]) => {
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
