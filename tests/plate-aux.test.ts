import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { readAuxiliaryPlate } from '../lib/recognition/plate-aux.ts';

void test('target reader caches by source pixels, model and rectangle; failures remain retryable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plate-aux-test-'));
  const previous = {
    binary: process.env.HYPERLPR_PYTHON,
    model: process.env.PLATE_AUX_MODEL_DIR,
    cache: process.env.LOCAL_OCR_CACHE_DIR,
  };
  try {
    const binary = join(root, 'python.cjs'),
      image = join(root, 'source.jpg'),
      directory = join(root, 'model');
    process.env.HYPERLPR_PYTHON = binary;
    process.env.PLATE_AUX_MODEL_DIR = directory;
    process.env.LOCAL_OCR_CACHE_DIR = join(root, 'cache');
    await writeFile(image, 'test source bytes');
    const box = { x: 0.2, y: 0.3, width: 0.1, height: 0.04 };
    assert.equal((await readAuxiliaryPlate(image, [box])).available, false);
    await mkdir(directory);
    const model = Buffer.from('test model bytes');
    await writeFile(join(directory, 'plate-rec.onnx'), model);
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        modelFile: 'plate-rec.onnx',
        modelSha256: createHash('sha256').update(model).digest('hex'),
      }),
    );
    await writeFile(
      binary,
      `#!/usr/bin/env node
const fs=require('node:fs');const path=require('node:path');
const request=JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--requests')+1]));
fs.appendFileSync(path.join(__dirname,'calls'),'1');
if(fs.existsSync(path.join(__dirname,'fail')))process.exit(2);
process.stdout.write(JSON.stringify(request.map(r=>({path:r.path,engine:'plate-aux',observations:r.boxes.map(b=>({text:'粤B12345',confidence:.98,box:{x:b.x,y:1-b.y-b.height,width:b.width,height:b.height}}))}))));
`,
      { mode: 0o700 },
    );
    const first = await readAuxiliaryPlate(image, [box]);
    assert.equal(first.available, true);
    assert.equal(first.results[0].observations[0].box.x, 0.2);
    await readAuxiliaryPlate(image, [box]);
    assert.equal((await readFile(join(root, 'calls'), 'utf8')).length, 1);
    const other = { ...box, x: 0.6 };
    assert.equal(
      (await readAuxiliaryPlate(image, [other])).results[0].observations[0].box
        .x,
      0.6,
    );
    assert.equal((await readFile(join(root, 'calls'), 'utf8')).length, 2);
    await writeFile(join(root, 'fail'), '1');
    const fresh = { ...box, x: 0.4 };
    assert.equal((await readAuxiliaryPlate(image, [fresh])).available, false);
    await rm(join(root, 'fail'));
    assert.equal((await readAuxiliaryPlate(image, [fresh])).available, true);
    await writeFile(join(directory, 'plate-rec.onnx'), 'changed model');
    assert.equal((await readAuxiliaryPlate(image, [box])).available, false);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(readAuxiliaryPlate(image, [box], controller.signal), {
      name: 'AbortError',
    });
  } finally {
    for (const [name, value] of Object.entries({
      HYPERLPR_PYTHON: previous.binary,
      PLATE_AUX_MODEL_DIR: previous.model,
      LOCAL_OCR_CACHE_DIR: previous.cache,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
