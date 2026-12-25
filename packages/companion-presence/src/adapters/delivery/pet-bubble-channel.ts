import { CompanionPresenceError } from "../../domain/errors.js";
import type { ProactiveChannel } from "../../ports/proactive-channel.js";

/** 桌宠气泡渠道配置。 */
export interface PetBubbleChannelOptions {
  /** 桌宠本机端口；未启动时返回 undefined，渠道即不可用。 */
  readonly getPort: () => number | undefined;
  /** 桌宠 id，默认 main。 */
  readonly petId?: string;
  /** 注入 fetch，便于测试。 */
  readonly fetch?: typeof fetch;
  /** 占用锁的 TTL；默认 30 秒。 */
  readonly lockTtlMs?: number;
  /** 单次请求超时；默认 5 秒。 */
  readonly timeoutMs?: number;
}

/** 桌宠 API 路由前缀。 */
const ROUTE_PREFIX = "dsh-pet-7340";

/**
 * 桌宠气泡渠道。
 *
 * 通过桌宠第三方 API 的 `/lock` → `/broadcast` → `/lock/release`
 * 把外部文本写进气泡；不生成新内容，也不碰其他桌宠状态。
 */
export class PetBubbleChannel implements ProactiveChannel {
  /** 渠道标识。 */
  readonly id = "pet" as const;

  private readonly getPort: () => number | undefined;
  private readonly petId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly lockTtlMs: number;
  private readonly timeoutMs: number;

  /** 创建桌宠气泡渠道。 */
  constructor(options: PetBubbleChannelOptions) {
    const lockTtlMs = options.lockTtlMs ?? 30_000;
    const timeoutMs = options.timeoutMs ?? 5_000;

    if (!Number.isFinite(lockTtlMs) || lockTtlMs <= 0) {
      throw new CompanionPresenceError(
        "INVALID_CONFIG",
        "PetBubbleChannel 的 lockTtlMs 必须是正数",
      );
    }

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new CompanionPresenceError(
        "INVALID_CONFIG",
        "PetBubbleChannel 的 timeoutMs 必须是正数",
      );
    }

    this.getPort = options.getPort;
    this.petId = options.petId?.trim() || "main";
    this.fetchImpl = options.fetch ?? fetch;
    this.lockTtlMs = lockTtlMs;
    this.timeoutMs = timeoutMs;
  }

  /** 桌宠已启动且端口合法时可用。 */
  isAvailable(): boolean {
    return this.resolveValidPort() !== undefined;
  }

  /** 投递到桌宠气泡；先取占用锁，失败也保证释放。 */
  async send(text: string): Promise<void> {
    const baseUrl = this.baseUrl();
    const pet = this.petId;
    const lock = await this.postJson(
      `${baseUrl}/lock?${new URLSearchParams({ pet }).toString()}`,
      { ttl: this.lockTtlMs },
    );

    if (lock.ok !== true) {
      throw new Error(`桌宠取锁失败：${readReason(lock)}`);
    }

    const lockId = typeof lock.lockId === "string" ? lock.lockId : "";

    if (!lockId) {
      throw new Error("桌宠取锁响应缺少 lockId");
    }

    try {
      const broadcast = await this.postJson(
        `${baseUrl}/broadcast?${new URLSearchParams({
          pet,
          lock: lockId,
        }).toString()}`,
        { text, anim: false },
      );

      if (broadcast.ok !== true) {
        throw new Error(`桌宠气泡投递失败：${readReason(broadcast)}`);
      }
    } finally {
      await this.postJson(
        `${baseUrl}/lock/release?${new URLSearchParams({ pet }).toString()}`,
        { lockId },
      ).catch(() => undefined);
    }
  }

  /** 组合本机 API 基址。 */
  private baseUrl(): string {
    const port = this.resolveValidPort();

    if (port === undefined) {
      throw new Error("桌宠未启动，无法投递气泡");
    }

    return `http://127.0.0.1:${String(port)}/${ROUTE_PREFIX}`;
  }

  /** 读取并校验桌宠监听端口（1~65535 的整数）。 */
  private resolveValidPort(): number | undefined {
    const port = this.getPort();
    return port !== undefined &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65_535
      ? port
      : undefined;
  }

  /** POST 一个 JSON 请求并解析响应。 */
  private async postJson(
    url: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`桌宠接口返回 HTTP ${String(response.status)}`);
    }

    const payload: unknown = await response.json();

    if (typeof payload !== "object" || payload === null) {
      throw new Error("桌宠接口响应不是对象");
    }

    return payload as Record<string, unknown>;
  }
}

/** 读取桌宠失败响应里的原因。 */
function readReason(payload: Readonly<Record<string, unknown>>): string {
  for (const key of ["reason", "message", "error"] as const) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  return "未知原因";
}
