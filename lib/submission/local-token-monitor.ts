export interface LocalTokenCandidate {
  token: string | null;
  sequence: number | null;
  profile: string | null;
}

export interface TokenWatchState {
  state: 'idle' | 'watching' | 'found' | 'expired' | 'error';
  message: string;
  startedAt: string | null;
  checkedAt: string | null;
  profiles?: number;
  problem?: { code: string; message: string } | null;
}

function extractTokenProblem(error: unknown): { code: string; message: string } | null {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    const code = (error as { code: string }).code;
    if (code === 'EACCES' || code === 'EPERM') {
      return { code: 'wechat_access_denied', message };
    }
    return { code, message };
  }
  if (/完全磁盘访问|wechat_access_denied|operation not permitted|permission denied/iu.test(message)) {
    return { code: 'wechat_access_denied', message };
  }
  return null;
}

export class LocalTokenMonitor {
  private readonly readRecords: () => Promise<LocalTokenCandidate[]>;
  private readonly checkToken: (token: string) => Promise<{ status: string; message: string }>;
  private current: TokenWatchState = { state: 'idle', message: '', startedAt: null, checkedAt: null };
  private timer: ReturnType<typeof setInterval> | null = null;
  private baseline = new Map<string, string>();
  private polling = false;

  constructor(
    readRecords: () => Promise<LocalTokenCandidate[]>,
    checkToken: (token: string) => Promise<{ status: string; message: string }>,
  ) {
    this.readRecords = readRecords;
    this.checkToken = checkToken;
  }

  status(): TokenWatchState {
    return { ...this.current };
  }

  stop(): TokenWatchState {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.baseline.clear();
    this.current = { state: 'idle', message: '', startedAt: null, checkedAt: null };
    return this.status();
  }

  async start(): Promise<TokenWatchState> {
    this.stop();
    const now = new Date().toISOString();
    try {
      const initial = await this.readRecords();
      for (const rec of initial) {
        if (rec.profile && rec.token) {
          this.baseline.set(rec.profile, `${rec.sequence ?? 0}:${rec.token}`);
        }
      }
      this.current = {
        state: 'watching',
        message: '正在等待平台提交插件写入新的登录态…',
        startedAt: now,
        checkedAt: now,
        profiles: initial.length,
      };
      this.timer = setInterval(() => {
        void this.poll();
      }, 2500);
      this.timer.unref?.();
    } catch (error) {
      this.current = {
        state: 'error',
        message: error instanceof Error ? error.message : '无法读取本地登录态。',
        startedAt: now,
        checkedAt: now,
        problem: extractTokenProblem(error),
      };
    }
    return this.status();
  }

  private async poll(): Promise<void> {
    if (this.polling || this.current.state !== 'watching') return;
    this.polling = true;
    try {
      const records = await this.readRecords();
      this.current.checkedAt = new Date().toISOString();
      this.current.profiles = records.length;
      for (const rec of records) {
        if (!rec.token || !rec.profile) continue;
        const stamp = `${rec.sequence ?? 0}:${rec.token}`;
        if (this.baseline.get(rec.profile) === stamp) continue;
        const checked = await this.checkToken(rec.token);
        if (checked.status === 'valid') {
          this.stop();
          this.current = {
            state: 'found',
            message: '已检测到新的登录态，并通过平台验证。',
            startedAt: null,
            checkedAt: new Date().toISOString(),
            profiles: records.length,
          };
          return;
        }
        this.baseline.set(rec.profile, stamp);
        this.current = {
          state: 'expired',
          message: checked.message || '检测到新的本地登录态，但验证未通过。',
          startedAt: this.current.startedAt,
          checkedAt: new Date().toISOString(),
          profiles: records.length,
        };
      }
    } catch (error) {
      this.current = {
        state: 'error',
        message: error instanceof Error ? error.message : '监测本地登录态失败。',
        startedAt: this.current.startedAt,
        checkedAt: new Date().toISOString(),
        problem: extractTokenProblem(error),
      };
    } finally {
      this.polling = false;
    }
  }
}
