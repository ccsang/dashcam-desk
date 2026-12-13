import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submissionClipboardFiles } from '../lib/submission/clipboard-image.ts';

const unexpectedRead = async (): Promise<never> => {
  assert.fail('clipboard reader should not run');
};

void test('Cmd+V uses JPEG and WebP event files before either clipboard reader', async () => {
  const files = ['image/jpeg', 'image/webp'].map(type => new File(['fixture'], 'snapshot', { type }));
  assert.equal(await submissionClipboardFiles(unexpectedRead, unexpectedRead, files), files);
});

void test('an empty paste event can use a desktop image with its original MIME type', async () => {
  for (const extension of ['png', 'jpeg', 'webp']) {
    const mimeType = `image/${extension}`;
    const [file] = await submissionClipboardFiles(
      async () => ({ mimeType, base64: 'AQID' }),
      unexpectedRead,
      [],
    );
    assert.equal(file.name, `提交截图.${extension}`);
    assert.equal(file.type, mimeType);
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([1, 2, 3]));
  }
});

void test('the paste button uses the web reader in a browser without a native reader', async () => {
  const [file] = await submissionClipboardFiles(
    undefined,
    async () => [{
      types: ['text/plain', 'image/webp'],
      getType: async type => {
        assert.equal(type, 'image/webp');
        return new Blob(['fixture'], { type });
      },
    }],
  );
  assert.equal(file.type, 'image/webp');
  assert.equal(await file.text(), 'fixture');
});

void test('an empty desktop read keeps the existing file-picker prompt without a web prompt', async () => {
  await assert.rejects(
    submissionClipboardFiles(async () => null, unexpectedRead),
    { message: '剪贴板中没有图片，请在截图工具中复制图片，或选择图片文件' },
  );
});

void test('native size errors reach the existing UI and skip the web reader', async () => {
  const oversized = new Error('截图超过 10 MB，请裁剪后重试。');
  await assert.rejects(
    submissionClipboardFiles(async () => { throw oversized; }, unexpectedRead),
    error => error === oversized,
  );
});
