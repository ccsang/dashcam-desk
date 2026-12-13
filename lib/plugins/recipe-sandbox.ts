import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';

export type ObjectValue = Record<string, unknown>;

function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('参数必须为 JSON 对象。');
  return value as ObjectValue;
}

function errorMessage(error: unknown): string {
  // SDK errors can include response bodies and credentials; never persist them verbatim.
  return (error instanceof Error ? error.message : '操作未完成')
    .replace(
      /(?:Bearer\s+|(?:api[_-]?key|token|authorization)[=:"\s]+)[^\s,"}]+/giu,
      '凭据已隐藏',
    )
    .replace(/(?:\/Users\/|\/Volumes\/)[^\s"}]+/gu, '[本机文件]')
    .slice(0, 1000);
}

interface SandboxTool {
  name: string;
  execute: (
    value: ObjectValue,
    context: { signal: AbortSignal },
  ) => Promise<unknown>;
}
type SandboxResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { kind: string; message: string } };

/** Untrusted recipe JavaScript runs only in a bounded QuickJS WASM worker. */
export class RecipeSandbox {
  private worker: Worker | null = null;
  private stop: (() => void) | null = null;
  private closed = false;
  private options: {
    memoryLimitBytes: number;
    timeoutMs: number;
    tools?: SandboxTool[];
  };
  constructor(options: {
    memoryLimitBytes: number;
    timeoutMs: number;
    tools?: SandboxTool[];
  }) {
    this.options = options;
  }
  async execute(
    source: string,
    options: { signal: AbortSignal; store?: ObjectValue },
  ): Promise<SandboxResult> {
    options.signal.throwIfAborted();
    if (this.closed || this.worker) throw Error('沙箱已关闭或正在执行。');
    const tools = new Map((this.options.tools ?? []).map((t) => [t.name, t]));
    const built = new URL('./recipe-worker.mjs', import.meta.url);
    const entry = existsSync(built)
      ? built
      : new URL('./recipe-worker.ts', import.meta.url);
    const worker = new Worker(entry, {
      execArgv: entry.pathname.endsWith('.ts')
        ? ['--experimental-strip-types']
        : [],
      env: {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 64, stackSizeMb: 4 },
      workerData: {
        source,
        store: options.store ?? {},
        toolNames: [...tools.keys()],
        memoryLimitBytes: this.options.memoryLimitBytes,
        timeoutMs: this.options.timeoutMs,
      },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    this.worker = worker;
    const controller = new AbortController();
    return new Promise<SandboxResult>((resolve) => {
      let finished = false;
      const finish = (result: SandboxResult) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        options.signal.removeEventListener('abort', abort);
        controller.abort();
        this.stop = null;
        this.worker = null;
        void worker.terminate().finally(() => resolve(result));
      };
      const fail = (kind: string, message: string) =>
        finish({ ok: false, error: { kind, message } });
      const abort = () => fail('aborted', '插件执行已取消。');
      const timer = setTimeout(
        () => fail('timeout', '插件执行超时。'),
        this.options.timeoutMs,
      );
      this.stop = abort;
      options.signal.addEventListener('abort', abort, { once: true });
      if (options.signal.aborted) abort();
      worker.on('error', (error) => fail('worker', errorMessage(error)));
      worker.on('exit', () => {
        if (!finished) fail('worker', '插件沙箱工作进程已退出。');
      });
      worker.on('message', (message: unknown) => {
        if (finished) return;
        const m = object(message);
        if (m.type === 'result') {
          if (typeof m.json !== 'string' || m.json.length > 64000) {
            fail('output_limit', '插件输出超限或不是 JSON。');
            return;
          }
          try {
            finish({ ok: true, value: JSON.parse(m.json) });
          } catch {
            fail('invalid_output', '插件输出不是有效 JSON。');
          }
          return;
        }
        if (m.type === 'error') {
          fail(
            'runtime',
            typeof m.message === 'string'
              ? m.message.slice(0, 400)
              : '插件执行失败。',
          );
          return;
        }
        if (m.type !== 'tool') return;
        const tool = tools.get(String(m.name));
        if (!tool || !Number.isSafeInteger(m.id)) {
          fail('authority', '插件调用了未授予的能力。');
          return;
        }
        void (async () => {
          try {
            controller.signal.throwIfAborted();
            const value = await tool.execute(object(m.args), {
              signal: controller.signal,
            });
            controller.signal.throwIfAborted();
            const json = JSON.stringify(value ?? null);
            if (json.length > 64000) throw Error('插件工具结果超限。');
            if (!finished)
              worker.postMessage({ type: 'tool-result', id: m.id, json });
          } catch (error) {
            if (!finished)
              worker.postMessage({
                type: 'tool-result',
                id: m.id,
                error: errorMessage(error),
              });
          }
        })();
      });
    });
  }
  async close() {
    this.closed = true;
    this.stop?.();
    await this.worker?.terminate();
  }
}
