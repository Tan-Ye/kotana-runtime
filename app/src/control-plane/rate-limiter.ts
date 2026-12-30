/**
 * 控制面限流与请求体上限。
 *
 * 控制面只面向本机，但仍是高权限入口：沿用控制接口既有的默认值，
 * 不引入外部依赖。限流命中与超限都由调用方写入审计，不能静默丢弃。
 */

/** 单个来源在窗口内允许的最大请求数；控制接口默认值。 */
export const DEFAULT_CONTROL_RATE_LIMIT_MAX_REQUESTS = 120;

/**
 * 主界面 IPC 的默认限流上限。
 *
 * 主界面会按秒轮询审批、急停和派活状态，读请求明显多于控制接口；
 * 600/分钟 仍能阻止滥用，同时不会误伤正常轮询。
 */
export const DEFAULT_WEB_CONSOLE_RATE_LIMIT_MAX_REQUESTS = 600;

/** 限流窗口（毫秒）。 */
export const DEFAULT_CONTROL_RATE_LIMIT_WINDOW_MS = 60_000;

/** 单个请求体最大字节数（64 KiB）。 */
export const DEFAULT_CONTROL_MAX_BODY_BYTES = 64 * 1024;

/** 简单的按来源固定窗口限流器。 */
export class RequestRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly windows = new Map<
    string,
    { startedAt: number; count: number }
  >();

  constructor(options: {
    readonly maxRequests: number;
    readonly windowMs: number;
  }) {
    if (!Number.isInteger(options.maxRequests) || options.maxRequests <= 0) {
      throw new Error("控制接口限流次数必须是正整数");
    }
    if (!Number.isInteger(options.windowMs) || options.windowMs <= 0) {
      throw new Error("控制接口限流窗口必须是正整数毫秒");
    }
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
  }

  /** 返回需要等待的秒数；未命中时返回 undefined。 */
  check(source: string): number | undefined {
    const now = Date.now();
    const current = this.windows.get(source);
    if (current === undefined || now - current.startedAt >= this.windowMs) {
      this.windows.set(source, { startedAt: now, count: 1 });
      this.prune(now);
      return undefined;
    }
    if (current.count >= this.maxRequests) {
      return Math.max(
        1,
        Math.ceil((this.windowMs - (now - current.startedAt)) / 1000),
      );
    }
    current.count += 1;
    return undefined;
  }

  private prune(now: number): void {
    for (const [source, window] of this.windows) {
      if (now - window.startedAt >= this.windowMs) this.windows.delete(source);
    }
  }
}
