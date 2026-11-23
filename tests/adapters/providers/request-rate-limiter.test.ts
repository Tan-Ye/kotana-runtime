import { describe, expect, it, vi } from "vitest";
import {
  RequestRateLimiter,
} from "../../../src/adapters/providers/request-rate-limiter.js";

describe("RequestRateLimiter", () => {
  it("按提交顺序等待并计算最小请求间隔", async () => {
    const sleeps: number[] = [];
    const limiter = new RequestRateLimiter({
      maxRequests: 2,
      windowMs: 1_000,
      now: () => 0,
      sleep: async (delayMs) => {
        sleeps.push(delayMs);
      },
    });

    await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);

    expect(sleeps).toEqual([500, 1_000]);
  });

  it("允许配置为零时不等待", async () => {
    const sleep = vi.fn(async () => undefined);
    const limiter = new RequestRateLimiter({
      maxRequests: 0,
      windowMs: 1_000,
      sleep,
    });

    await limiter.acquire();
    await limiter.acquire();

    expect(sleep).not.toHaveBeenCalled();
  });

  it("在等待期间响应取消信号", async () => {
    let resolveSleep!: () => void;
    const sleep = () => new Promise<void>((resolve) => {
      resolveSleep = resolve;
    });
    const limiter = new RequestRateLimiter({
      maxRequests: 1,
      windowMs: 1_000,
      now: () => 0,
      sleep,
    });

    await limiter.acquire();
    const controller = new AbortController();
    const pending = limiter.acquire(controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});



