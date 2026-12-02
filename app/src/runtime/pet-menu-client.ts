import type { PetLog } from "./pet-runtime.js";

/** 桌宠本机服务的路由前缀。 */
const ROUTE_PREFIX = "dsh-pet-7340";

/** Kotana 在桌宠菜单里的 owner；桌面补丁会把它提到右键一级。 */
export const KOTANA_MENU_OWNER = "kotana";

/** 桌宠菜单客户端配置。 */
export interface PetMenuClientOptions {
  /** 桌宠 `/health` 报告的本机端口。 */
  readonly port: number;
  /** 桌宠写出的能力令牌；写接口鉴权用。 */
  readonly token?: string;
  /** 菜单 owner；默认 `kotana`。 */
  readonly owner?: string;
  readonly log: PetLog;
  /** 测试可注入假 fetch。 */
  readonly fetch?: typeof fetch;
  /** 长轮询等待毫秒数；默认 10 秒。 */
  readonly waitMs?: number;
}

/** `/menu/events` 的响应字段。 */
interface MenuEventsBody {
  readonly ok?: unknown;
  readonly events?: unknown;
  readonly reason?: unknown;
  readonly message?: unknown;
}

/** 注册响应字段。 */
interface MenuRegisterBody {
  readonly ok?: unknown;
  readonly reason?: unknown;
  readonly message?: unknown;
}

/**
 * 桌宠右键菜单客户端。
 *
 * Kotana 通过桌宠自带的第三方菜单 API 注册「打开/关闭值班台」：
 * - `POST /menu/item` 注册（owner 级整体覆盖）；
 * - `GET /menu/events` 长轮询点击（读取即消费）；
 * - `DELETE /menu/item` 注销。
 *
 * 菜单项只在桌面端显示；桌面补丁会把 owner 为 `kotana` 的项放进右键一级。
 */
export class PetMenuClient {
  private readonly baseUrl: string;
  private readonly owner: string;
  private readonly token: string | undefined;
  private readonly log: PetLog;
  private readonly fetchImpl: typeof fetch;
  private readonly waitMs: number;
  private labels: readonly string[] = [];
  private needsRegister = true;
  private running = false;
  private abort: AbortController | undefined;
  private loop: Promise<void> | undefined;

  constructor(options: PetMenuClientOptions) {
    if (!Number.isInteger(options.port) || options.port <= 0) {
      throw new Error(`桌宠端口不合法：${String(options.port)}`);
    }

    this.baseUrl = `http://127.0.0.1:${String(options.port)}/${ROUTE_PREFIX}`;
    this.owner = options.owner ?? KOTANA_MENU_OWNER;
    this.token = options.token;
    this.log = options.log;
    this.fetchImpl = options.fetch ?? fetch;
    this.waitMs = options.waitMs ?? 10_000;
  }

  /** 更新菜单文案；运行中会立即覆盖注册，下一次右键即生效。 */
  async setLabels(labels: readonly string[]): Promise<void> {
    const next = [...labels];
    const changed =
      next.length !== this.labels.length ||
      next.some((label, index) => label !== this.labels[index]);
    this.labels = next;
    if (!changed || next.length === 0) return;

    this.needsRegister = true;
    if (!this.running) return;

    try {
      await this.register();
    } catch (error) {
      this.log("warn", `值班台菜单更新失败：${formatError(error)}`);
    }
  }

  /** 开始长轮询；重复调用只启动一次。 */
  start(onClick: (label: string) => void | Promise<void>): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.loop = this.poll(onClick, this.abort.signal);
  }

  /** 停止轮询并注销菜单项；桌宠已退出时注销失败可以忽略。 */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.abort?.abort();
    await this.loop?.catch(() => undefined);
    this.loop = undefined;
    this.abort = undefined;
    await this.clear();
  }

  /** 组装请求头；桌宠写接口要求能力令牌。 */
  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...extra,
      ...(this.token === undefined ? {} : { "x-dsh-pet-token": this.token }),
    };
  }

  /** 注册或覆盖当前菜单项。 */
  private async register(): Promise<void> {
    if (this.labels.length === 0) return;
    this.needsRegister = false;

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/menu/item`, {
        method: "POST",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          owner: this.owner,
          labels: this.labels,
          target: "desktop",
        }),
        ...(this.abort === undefined ? {} : { signal: this.abort.signal }),
      });
      const body = (await response.json()) as MenuRegisterBody;
      if (!response.ok || body.ok !== true) {
        throw new Error(formatFailure(response.status, body));
      }
    } catch (error) {
      this.needsRegister = true;
      throw error;
    }
  }

  /** 长轮询点击事件；失败后退避重试，停用时立即返回。 */
  private async poll(
    onClick: (label: string) => void | Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    while (this.running) {
      try {
        if (this.needsRegister) await this.register();

        const url = `${this.baseUrl}/menu/events?owner=${encodeURIComponent(this.owner)}&wait=${String(this.waitMs)}`;
        const response = await this.fetchImpl(url, { signal, headers: this.headers() });
        if (!response.ok) {
          throw new Error(`HTTP ${String(response.status)}`);
        }

        const body = (await response.json()) as MenuEventsBody;
        if (body.ok !== true) {
          // 桌宠重启会清空注册表；重新注册后继续轮询。
          if (body.reason === "unknown-owner") {
            this.needsRegister = true;
            continue;
          }
          throw new Error(formatFailure(response.status, body));
        }

        const events = body.events;
        if (events === null || typeof events !== "object" || Array.isArray(events)) {
          continue;
        }

        for (const [label, petId] of Object.entries(events)) {
          if (petId === null) continue;
          void Promise.resolve(onClick(label)).catch((error: unknown) => {
            this.log("warn", `值班台菜单动作失败：${formatError(error)}`);
          });
        }
      } catch (error) {
        if (!this.running || signal.aborted) return;
        this.log("warn", `桌宠菜单轮询失败：${formatError(error)}`);
        await delay(2_000, signal);
      }
    }
  }

  /** 注销本 owner 的全部菜单项。 */
  private async clear(): Promise<void> {
    try {
      await this.fetchImpl(
        `${this.baseUrl}/menu/item?owner=${encodeURIComponent(this.owner)}`,
        { method: "DELETE", headers: this.headers() },
      );
    } catch {
      // 桌宠已经退出或主动停止时，注销失败不影响 Kotana 退出。
    }
  }
}

/** 把响应体里的业务失败整理成一句错误。 */
function formatFailure(
  status: number,
  body: { readonly reason?: unknown; readonly message?: unknown },
): string {
  const reason =
    typeof body.reason === "string" && body.reason
      ? body.reason
      : `HTTP ${String(status)}`;
  const message = typeof body.message === "string" ? body.message : "";
  return message ? `${reason}：${message}` : reason;
}

/** 可被取消信号打断的延迟。 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolvePromise();
    };
    timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** 把未知异常转为日志文本。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
