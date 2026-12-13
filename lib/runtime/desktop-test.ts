import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export class DesktopTestAccessError extends Error {}

export function isDesktopTest(): boolean {
  return process.env.ACCIDANT_DESKTOP_CHANNEL === 'test';
}

export function assertWechatAccessAllowed(): void {
  if (isDesktopTest()) throw new DesktopTestAccessError('测试版不读取或修改 Mac 微信登录资料。');
}

/** Resolve existing parents too, so links cannot redirect test writes outside its data directory. */
export async function assertDesktopTestPath(path: string): Promise<void> {
  if (!isDesktopTest()) return;
  const configured = process.env.ACCIDANT_TEST_ROOT;
  if (!configured || !isAbsolute(configured)) throw new DesktopTestAccessError('测试目录配置缺失。');
  const root = await realpath(configured);
  let parent = resolve(path);
  let suffix = '';
  for (;;) {
    try {
      parent = resolve(await realpath(parent), suffix);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const next = dirname(parent);
      if (next === parent) throw error;
      suffix = relative(next, resolve(parent, suffix));
      parent = next;
    }
  }
  if (!parent.startsWith(root + sep))
    throw new DesktopTestAccessError(
      '测试版仅使用独立测试目录，请先把素材副本或导出目录放到测试目录内。',
    );
}
