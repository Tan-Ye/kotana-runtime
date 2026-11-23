/** 请求限流器的配置。 */
export interface RequestRateLimiterOptions {
  /** 时间窗口内允许的最大请求数；0 表示不限制。 */
  readonly maxRequests: number;
  /** 限流时间窗口，单位为毫秒。 */
  readonly windowMs: number;
  /** 当前时间函数，默认使用 Date.now。 */
  readonly now?: () => number;
  /** 等待函数，默认使用 setTimeout。 */
  readonly sleep?: (delayMs: number) => Promise<void>;
}

/**
 * 使用固定间隔保护外部 Provider 请求。
 *
 * 将窗口限制换算为最小请求间隔，可以保证串行请求不会超过配置的
 * 平均速率；同一实例的并发请求会按提交顺序等待，不会同时冲出队列。
 */
export class RequestRateLimiter {
  /** 每次请求之间的最小间隔。 */
  private readonly intervalMs: number;
  /** 当前时间函数。 */
  private readonly now: () => number;
  /** 等待函数。 */
  private readonly sleep: (delayMs: number) => Promise<void>;
  /** 下一次允许发起请求的时间。 */
  private nextAllowedAt = 0;
  /** 将并发 acquire 串行化。 */
  private tail: Promise<void> = Promise.resolve();

  /** 创建请求限流器。 */
  constructor(options: RequestRateLimiterOptions) {
    if (!Number.isInteger(options.maxRequests) || options.maxRequests < 0) {
      throw new Error("限流 maxRequests 必须是非负整数");
    }

    if (!Number.isInteger(options.windowMs) || options.windowMs <= 0) {
      throw new Error("限流 windowMs 必须是正整数毫秒");
    }

    this.intervalMs =
      options.maxRequests === 0
        ? 0
        : Math.ceil(options.windowMs / options.maxRequests);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleep;
  }

  /** 等待直到当前请求可以发起。 */
  acquire(signal?: AbortSignal): Promise<void> {
    const operation = this.tail.then(() => this.acquireTurn(signal));
    // 某个请求取消后不能阻塞后续请求。
    this.tail = operation.catch(() => undefined);
    return operation;
  }

  /** 执行一个排队中的限流轮次。 */
  private async acquireTurn(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);

    const waitMs = Math.max(0, this.nextAllowedAt - this.now());

    if (waitMs > 0) {
      await sleepWithSignal(this.sleep, waitMs, signal);
    }

    throwIfAborted(signal);
    this.nextAllowedAt = Math.max(this.now(), this.nextAllowedAt) + this.intervalMs;
  }
}

/** 默认等待实现。 */
function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** 支持取消的等待。 */
function sleepWithSignal(
  sleepImpl: (delayMs: number) => Promise<void>,
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (!signal) {
    return sleepImpl(delayMs);
  }

  throwIfAborted(signal);

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(createAbortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
    sleepImpl(delayMs).then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** 在进入异步操作前检查取消状态。 */
function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/** 创建统一的取消错误。 */
export function createAbortError(): Error {
  const error = new Error("Provider 请求已取消");
  error.name = "AbortError";
  return error;
}
