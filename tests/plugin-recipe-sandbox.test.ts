import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecipeSandbox } from '../lib/plugins/recipe-sandbox.ts';

const signal = () => new AbortController().signal;
const sandbox = (timeoutMs = 1000) =>
  new RecipeSandbox({ memoryLimitBytes: 32 * 1024 * 1024, timeoutMs });

void test('recipe guest has no host globals, modules or constructor escape to the host', async () => {
  const vm = sandbox();
  try {
    const result = await vm.execute(
      `
      let imported=false;
      try { await import('node:fs'); imported=true; } catch {}
      return {
        globals:[typeof process,typeof require,typeof fetch,typeof Bun,typeof Worker,typeof parentPort],
        constructor: ({}).constructor.constructor('return typeof process')(),
        imported,
      };`,
      { signal: signal() },
    );
    assert.deepEqual(result, {
      ok: true,
      value: {
        globals: Array(6).fill('undefined'),
        constructor: 'undefined',
        imported: false,
      },
    });
  } finally {
    await vm.close();
  }
});

void test('recipe tool calls cross a JSON-only allowlisted bridge and cannot mutate host input', async () => {
  const input = { nested: { value: 3 } };
  const vm = new RecipeSandbox({
    memoryLimitBytes: 32 * 1024 * 1024,
    timeoutMs: 1000,
    tools: [
      {
        name: 'read',
        execute: async (args) => ({ value: Number(args.value) + 1 }),
      },
    ],
  });
  try {
    const result = await vm.execute(
      `
      const input=load('input'); input.nested.value=10;
      const read=await tools.read({value:input.nested.value});
      let blocked=false; try { await __recipe_call('write',{}); } catch { blocked=true; }
      return {read,blocked};`,
      { signal: signal(), store: { input } },
    );
    assert.deepEqual(result, {
      ok: true,
      value: { read: { value: 11 }, blocked: true },
    });
    assert.deepEqual(input, { nested: { value: 3 } });
  } finally {
    await vm.close();
  }
});

void test('recipe CPU loops, unresolved promises and excessive memory are bounded', async () => {
  for (const source of [
    'while(true){}',
    'await new Promise(()=>{});',
    'return new Array(10000000).fill("memory");',
  ]) {
    const vm = sandbox(500);
    try {
      const result = await vm.execute(source, { signal: signal() });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error.kind, /timeout|runtime|worker/);
    } finally {
      await vm.close();
    }
  }
});

void test('aborting a recipe terminates its worker and aborts an in-flight host call', async () => {
  let entered!: () => void;
  let callSignal: AbortSignal | undefined;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const controller = new AbortController();
  const vm = new RecipeSandbox({
    memoryLimitBytes: 32 * 1024 * 1024,
    timeoutMs: 3000,
    tools: [
      {
        name: 'wait',
        execute: async (_args, context) => {
          callSignal = context.signal;
          entered();
          await new Promise<void>((resolve) =>
            context.signal.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
          return {};
        },
      },
    ],
  });
  try {
    const running = vm.execute('return await tools.wait({});', {
      signal: controller.signal,
    });
    await started;
    controller.abort();
    const result = await running;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.kind, 'aborted');
    assert.equal(callSignal?.aborted, true);
  } finally {
    await vm.close();
  }
});

void test('recipe output and tool-result payloads have explicit bounds', async () => {
  const vm = sandbox();
  try {
    const result = await vm.execute('return "x".repeat(65000);', {
      signal: signal(),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error.message, /超限/);
  } finally {
    await vm.close();
  }
});
