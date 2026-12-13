import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { QuickJS, type Deferred } from 'quickjs-wasi';

const port = parentPort!;
const data = workerData as {
  source: string;
  store: Record<string, unknown>;
  toolNames: string[];
  memoryLimitBytes: number;
  timeoutMs: number;
};
let vm: QuickJS | undefined;
let done = false;
const pending = new Map<number, Deferred>();
const fail = (error: unknown) => {
  if (done) return;
  done = true;
  port.postMessage({
    type: 'error',
    message:
      error instanceof Error ? error.message.slice(0, 400) : '插件执行失败。',
  });
};

async function main() {
  const wasm = await readFile(
    new URL(import.meta.resolve('quickjs-wasi/quickjs.wasm')),
  );
  const deadline = Date.now() + data.timeoutMs;
  vm = await QuickJS.create({
    wasm,
    memoryLimit: data.memoryLimitBytes,
    maxStackSize: 256 * 1024,
    interruptHandler: () => Date.now() >= deadline,
    // No module loader, filesystem, network, process or host language objects.
    wasi: () => ({ fd_write: () => 8 }),
  });
  const runtime = vm;
  let sequence = 0;
  const allowed = new Set(data.toolNames);
  const call = runtime.newFunction('recipe_call', (name, args) => {
    const deferred = runtime.newPromise();
    try {
      if (!name.isString || !allowed.has(name.toString()))
        throw Error('插件能力不足。');
      const value = runtime.dump(args);
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        JSON.stringify(value).length > 64000
      )
        throw Error('插件工具参数无效或超限。');
      const id = ++sequence;
      pending.set(id, deferred);
      port.postMessage({
        type: 'tool',
        id,
        name: name.toString(),
        args: value,
      });
    } catch (error) {
      const reason = runtime.newError(
        error instanceof Error ? error : '插件工具参数无效。',
      );
      deferred.reject(reason);
      reason.dispose();
    }
    return deferred.handle;
  });
  runtime.global.defineProp('__recipe_call', call);
  call.dispose();
  const store = runtime.hostToHandle(data.store);
  runtime.global.defineProp('__recipe_store', store);
  store.dispose();
  const pump = () => {
    if (!done) runtime.executePendingJobs();
  };
  port.on(
    'message',
    (message: { type: string; id: number; json?: string; error?: string }) => {
      if (done || message.type !== 'tool-result') return;
      const deferred = pending.get(message.id);
      if (!deferred) return;
      pending.delete(message.id);
      try {
        if (message.error !== undefined) {
          const reason = runtime.newError(message.error);
          deferred.reject(reason);
          reason.dispose();
        } else {
          const value = runtime.hostToHandle(JSON.parse(message.json!));
          deferred.resolve(value);
          value.dispose();
        }
        pump();
      } catch (error) {
        fail(error);
      }
    },
  );
  const toolSource = data.toolNames
    .map(
      (name) =>
        `${JSON.stringify(name)}:(args)=>__recipe_call(${JSON.stringify(name)},args)`,
    )
    .join(',');
  const result = runtime.evalCode(
    `(async()=>{
    const tools=Object.freeze({${toolSource}});
    const load=(key)=>Object.prototype.hasOwnProperty.call(__recipe_store,key)?__recipe_store[key]:undefined;
    const stringify=JSON.stringify;
    const value=await (async()=>{${data.source}\n})();
    return stringify(value===undefined?null:value);
  })()`,
    'recipe.js',
  );
  const resolved = runtime.resolvePromise(result);
  pump();
  const output = await resolved;
  if ('error' in output) {
    const reason = output.error.toString();
    output.error.dispose();
    throw Error(reason);
  }
  const json = output.value.toString();
  output.value.dispose();
  result.dispose();
  if (json.length > 64000) throw Error('插件输出超限。');
  if (!done) {
    done = true;
    port.postMessage({ type: 'result', json });
  }
}
void main()
  .catch(fail)
  .finally(() => {
    vm?.dispose();
  });
