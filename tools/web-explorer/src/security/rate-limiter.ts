import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import type { NowFn, SleepFn } from "../types.ts";

export interface DomainRateLimiterOptions {
  /** 同一主机名两次请求的最小间隔（毫秒），允许为 0。 */
  readonly minIntervalMs: number;
  /** 可注入时钟函数，默认 Date.now。 */
  readonly now?: NowFn;
  /** 可注入等待函数，默认基于 setTimeout 且支持 AbortSignal。 */
  readonly sleep?: SleepFn;
}

/** 触发 AbortError，保持与标准 Fetch/AbortSignal 语义一致。 */
function createAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error(reason !== undefined ? String(reason) : "操作已取消");
  error.name = "AbortError";
  return error;
}

/** 默认的可取消等待实现，取消时立即清理定时器与事件监听。 */
export const defaultSleep: SleepFn = (ms: number, signal?: AbortSignal) => {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

const PRUNE_THRESHOLD = 1024;

/**
 * 按主机名执行最小间隔限速。
 * 使用同步预约槽位（nextAllowedAt），确保并发请求不会击穿间隔限制。
 */
export class DomainRateLimiter {
  private readonly minIntervalMs: number;
  private readonly now: NowFn;
  private readonly sleep: SleepFn;
  private readonly nextAllowedAt = new Map<string, number>();

  constructor(options: DomainRateLimiterOptions) {
    if (
      typeof options.minIntervalMs !== "number" ||
      !Number.isFinite(options.minIntervalMs) ||
      options.minIntervalMs < 0
    ) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        "minIntervalMs 必须是大于或等于 0 的有限数字",
        { details: { minIntervalMs: options.minIntervalMs } },
      );
    }
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "now 必须是函数");
    }
    if (options.sleep !== undefined && typeof options.sleep !== "function") {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "sleep 必须是函数");
    }
    this.minIntervalMs = options.minIntervalMs;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * 为指定主机名申请一次请求窗口；返回实际等待毫秒数。
   */
  async acquire(hostname: string, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    if (this.minIntervalMs === 0) {
      return 0;
    }

    const key = hostname.toLowerCase();
    const current = this.now();
    if (this.nextAllowedAt.size > PRUNE_THRESHOLD) {
      for (const [host, allowedAt] of this.nextAllowedAt) {
        if (allowedAt <= current) {
          this.nextAllowedAt.delete(host);
        }
      }
    }

    const previousAllowed = this.nextAllowedAt.get(key) ?? 0;
    const scheduled = Math.max(current, previousAllowed);
    const waitMs = Math.max(0, scheduled - current);
    this.nextAllowedAt.set(key, scheduled + this.minIntervalMs);

    if (waitMs > 0) {
      await this.sleep(waitMs, signal);
    }
    return waitMs;
  }
}
