import { setTimeout as delay } from 'node:timers/promises';

export class AiServiceError extends Error {
  readonly status?: number;
  readonly retryAt?: number;
  constructor(message: string, status?: number, retryAt?: number) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.retryAt = retryAt;
  }
}

export function serviceRetryAt(headers: Headers, now = Date.now()) {
  const value = headers.get('retry-after');
  if (!value?.trim()) return undefined;
  const seconds = Number(value),
    at = Number.isFinite(seconds)
      ? now + Math.max(0, seconds) * 1000
      : Date.parse(value);
  return Number.isFinite(at) ? Math.max(now, at) : undefined;
}

export function aiFailureRetryAt(error: unknown): number | undefined {
  if (error instanceof AggregateError) {
    const times = error.errors
      .map(aiFailureRetryAt)
      .filter((at): at is number => at !== undefined);
    return times.length ? Math.max(...times) : undefined;
  }
  return error instanceof AiServiceError
    ? error.retryAt
    : error instanceof Error && error.cause
      ? aiFailureRetryAt(error.cause)
      : undefined;
}

export type RetryWait = (ms: number, signal?: AbortSignal) => Promise<void>;
export const waitForRetry: RetryWait = async (ms, signal) => {
  signal?.throwIfAborted();
  // Long server cooldowns remain cancellable and avoid Node timer overflow.
  const end = Date.now() + ms;
  do {
    await delay(Math.min(60000, Math.max(0, end - Date.now())), undefined, {
      signal,
    });
  } while (Date.now() < end);
};

export async function requestAiService(
  url: Parameters<typeof fetch>[0],
  options: RequestInit | undefined,
  input: {
    send: typeof fetch;
    label: string;
    onDiagnostic?: (message: string) => void;
    wait?: RetryWait;
    shouldRetryResponse?: (response: Response) => boolean | Promise<boolean>;
  },
): Promise<Response> {
  const wait = input.wait ?? waitForRetry,
    signal = options?.signal ?? undefined;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    let failure: AiServiceError;
    try {
      const response = await input.send(url, options);
      if (
        response.status !== 408 &&
        response.status !== 429 &&
        response.status < 500
      )
        return response;
      if (
        input.shouldRetryResponse &&
        !(await input.shouldRetryResponse(response))
      )
        return response;
      const retryAt = Math.max(
        serviceRetryAt(response.headers) ?? 0,
        Date.now() + (response.status === 429 ? 60000 : 5000) * 2 ** attempt,
      );
      failure = new AiServiceError(
        `${input.label}请求失败（HTTP ${response.status}），本案保留待核对。`,
        response.status,
        retryAt,
      );
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      signal?.throwIfAborted();
      failure = new AiServiceError(
        `${input.label}连接暂未完成：${error instanceof Error ? error.message : '网络异常'}`,
        undefined,
        Date.now() + 5000 * 2 ** attempt,
      );
    }
    if (attempt >= 2) throw failure;
    input.onDiagnostic?.(
      `模型服务暂未完成${failure.status ? `（HTTP ${failure.status}）` : ''}，等待 ${Math.ceil((failure.retryAt! - Date.now()) / 1000)} 秒后继续`,
    );
    try {
      await wait(Math.max(0, failure.retryAt! - Date.now()), signal);
    } catch (error) {
      // Keep a long Retry-After when the individual request timeout expires.
      throw Error(error instanceof Error ? error.message : String(error), {
        cause: failure,
      });
    }
  }
}
