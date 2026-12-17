import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_HELPER_TIMEOUT,
  UPLOAD_HELPER_TIMEOUT,
  invokeHelper,
} from '../lib/plugins/signed-helper.ts';
import { SubmissionError } from '../lib/submission/types.ts';

function writeNodeHelper(dir: string, name: string, body: string): string {
  const scriptPath = join(dir, name);
  const content = `#!${process.execPath}\n${body}\n`;
  writeFileSync(scriptPath, content, 'utf8');
  chmodSync(scriptPath, 0o700);
  return scriptPath;
}

void test('upload helper timeout allows long-running uploads while keeping idle timeout bounded', () => {
  assert.ok(UPLOAD_HELPER_TIMEOUT.maxTimeoutMs >= 1_800_000);
  assert.ok(UPLOAD_HELPER_TIMEOUT.idleTimeoutMs >= 240_000);
  assert.ok(UPLOAD_HELPER_TIMEOUT.maxTimeoutMs > DEFAULT_HELPER_TIMEOUT.maxTimeoutMs);
});

void test(
  'invokeHelper refreshes idle timeout on PROGRESS heartbeats and succeeds past idleTimeoutMs',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'signed-helper-progress-'));
    try {
      const helper = writeNodeHelper(
        dir,
        'steady-upload.mjs',
        `
        let step = 0;
        const emit = () => {
          step += 1;
          process.stderr.write('PROGRESS:' + JSON.stringify({ percent: step * 20, message: '上传视频 ' + step + '/5' }) + '\\n');
          if (step >= 5) {
            process.stdout.write(JSON.stringify({ ok: true, data: { uploaded: true } }) + '\\n');
            process.exit(0);
          }
          setTimeout(emit, 200);
        };
        emit();
        `,
      );
      const events: Array<{ percent: number; message: string }> = [];
      const res = await invokeHelper(
        helper,
        { action: 'upload' },
        (percent, message) => events.push({ percent, message }),
        { idleTimeoutMs: 600, maxTimeoutMs: 5_000 },
      );
      assert.equal(res.ok, true);
      assert.equal(events.length, 5);
      assert.equal(events.at(-1)?.message, '上传视频 5/5');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

void test(
  'invokeHelper terminates stalled helper after idleTimeoutMs and reports last progress stage',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'signed-helper-stall-'));
    try {
      const helper = writeNodeHelper(
        dir,
        'stalled-upload.mjs',
        `
        process.stderr.write('PROGRESS:' + JSON.stringify({ percent: 35, message: '上传视频 12/30' }) + '\\n');
        setTimeout(() => {}, 10_000);
        `,
      );
      await assert.rejects(
        () =>
          invokeHelper(
            helper,
            { action: 'upload' },
            undefined,
            { idleTimeoutMs: 500, maxTimeoutMs: 5_000 },
          ),
        (err: unknown) => {
          assert.ok(err instanceof SubmissionError);
          assert.equal(err.kind, 'transient');
          assert.match(err.message, /插件辅助进程执行超时（停留在：上传视频 12\/30）。/u);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

void test(
  'invokeHelper enforces maxTimeoutMs hard ceiling even when PROGRESS keeps arriving',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'signed-helper-max-'));
    try {
      const helper = writeNodeHelper(
        dir,
        'endless-progress.mjs',
        `
        let i = 0;
        const tick = () => {
          i += 1;
          process.stderr.write('PROGRESS:' + JSON.stringify({ percent: i % 100, message: '持续心跳 ' + i }) + '\\n');
          setTimeout(tick, 100);
        };
        tick();
        `,
      );
      await assert.rejects(
        () =>
          invokeHelper(
            helper,
            { action: 'upload' },
            undefined,
            { idleTimeoutMs: 500, maxTimeoutMs: 750 },
          ),
        (err: unknown) => {
          assert.ok(err instanceof SubmissionError);
          assert.equal(err.kind, 'transient');
          assert.match(err.message, /插件辅助进程执行超时（停留在：持续心跳 \d+）。/u);
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
