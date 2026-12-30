/**
 * 控制面执行与审计服务。
 *
 * 所有值台 / 控制接口请求都先经过这里：方法白名单、危险方法确认、
 * 请求体上限、来源限流，以及写操作审计都在控制面模块内完成。
 * Runtime 只负责装配，不在这里另写判定。
 */
import type { ControlAuditStore } from "../ports/control-audit.js";
import {
  exportAuditEntries,
  queryAuditEntries,
  type ControlAuditEntry,
  type ControlAuditExport,
  type ControlAuditOutcome,
  type ControlAuditQuery,
  type ControlRisk,
} from "./audit.js";
import {
  checkControlConfirmation,
  controlMethodTarget,
  findControlMethodPolicy,
  type ControlMethodPolicy,
} from "./method-policy.js";
import {
  DEFAULT_CONTROL_MAX_BODY_BYTES,
  DEFAULT_CONTROL_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_CONTROL_RATE_LIMIT_WINDOW_MS,
  RequestRateLimiter,
} from "./rate-limiter.js";
import {
  summarizeControlError,
  summarizeControlParams,
  summarizeControlResult,
} from "./redaction.js";

/** 控制面服务配置。 */
export interface ControlPlaneOptions {
  /** 审计存储；所有写方法与异常请求都写入这里。 */
  readonly audit: ControlAuditStore;
  /** 当前时间；测试可注入。 */
  readonly now?: () => string;
  /** 限流窗口内允许的最大请求数；默认沿用控制接口的 120。 */
  readonly rateLimitMaxRequests?: number;
  /** 限流窗口；默认沿用控制接口的 60 秒。 */
  readonly rateLimitWindowMs?: number;
  /** 单个请求体最大字节数；默认沿用控制接口的 64 KiB。 */
  readonly maxBodyBytes?: number;
  /** 控制面内部警告出口；默认静默。 */
  readonly log?: (level: "warn" | "error", message: string) => void;
}

/** 一次控制面调用。 */
export interface ControlPlaneRequest {
  /** 方法名或路由标签。 */
  readonly method: string;
  /** 调用者来源。 */
  readonly source: string;
  /** 原始请求参数。 */
  readonly payload?: unknown;
  /** 显式目标对象；不传时从 payload 推断。 */
  readonly target?: string | null;
  /** 显式策略；用于控制接口不是主界面方法名的场景。 */
  readonly policy?: ControlMethodPolicy;
}

/** 一条被拒绝请求的审计输入。 */
export interface ControlPlaneRejection {
  readonly method: string;
  readonly source: string;
  readonly outcome: Extract<
    ControlAuditOutcome,
    "confirmation-required" | "rate-limited" | "too-large"
  >;
  readonly error: string;
  /** 原始请求参数；仅在未超限时使用。 */
  readonly payload?: unknown;
  readonly target?: string | null;
  readonly risk?: ControlRisk;
}

/** 控制面服务。 */
export class ControlPlaneService {
  private readonly audit: ControlAuditStore;
  private readonly now: () => string;
  private readonly limiter: RequestRateLimiter;
  private readonly maxBodyBytes: number;
  private readonly log: (level: "warn" | "error", message: string) => void;

  constructor(options: ControlPlaneOptions) {
    this.audit = options.audit;
    this.now = options.now ?? (() => new Date().toISOString());
    this.maxBodyBytes =
      options.maxBodyBytes ?? DEFAULT_CONTROL_MAX_BODY_BYTES;
    if (!Number.isInteger(this.maxBodyBytes) || this.maxBodyBytes <= 0) {
      throw new Error("控制面请求体上限必须是正整数");
    }
    this.limiter = new RequestRateLimiter({
      maxRequests:
        options.rateLimitMaxRequests ??
        DEFAULT_CONTROL_RATE_LIMIT_MAX_REQUESTS,
      windowMs:
        options.rateLimitWindowMs ?? DEFAULT_CONTROL_RATE_LIMIT_WINDOW_MS,
    });
    this.log = options.log ?? (() => undefined);
  }

  /** 查找已登记的方法策略。 */
  policyFor(method: string): ControlMethodPolicy | undefined {
    return findControlMethodPolicy(method);
  }

  /** 判断方法是否在控制面白名单内。 */
  isAllowed(method: string): boolean {
    return this.policyFor(method) !== undefined;
  }

  /** 执行一次控制面请求；写方法与异常都会写审计。 */
  async execute(
    request: ControlPlaneRequest,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const policy = request.policy ?? this.policyFor(request.method);

    if (policy === undefined) {
      throw new Error(`控制面方法不在白名单：${request.method}`);
    }

    const startedAt = Date.now();
    const target =
      request.target ?? controlMethodTarget(policy, request.payload);
    const payloadBytes = measurePayload(request.payload);

    // 1. 请求体上限：超限时不展开参数，避免二次拷贝大对象。
    if (payloadBytes > this.maxBodyBytes) {
      const error = `请求体过大，最多允许 ${this.maxBodyBytes} 字节`;
      await this.writeAudit({
        policy,
        request,
        target,
        outcome: "too-large",
        params: `[请求体 ${payloadBytes} 字节，超过上限]`,
        result: "",
        durationMs: Date.now() - startedAt,
        error,
      });
      throw new Error(error);
    }

    // 2. 来源限流。
    const retryAfter = this.limiter.check(request.source);
    if (retryAfter !== undefined) {
      const error = `控制面请求过于频繁，请 ${retryAfter} 秒后重试`;
      await this.writeAudit({
        policy,
        request,
        target,
        outcome: "rate-limited",
        params: summarizeControlParams(request.payload),
        result: "",
        durationMs: Date.now() - startedAt,
        error,
      });
      throw new Error(error);
    }

    // 3. 危险方法二次确认。
    const confirmationError = checkControlConfirmation(policy, request.payload);
    if (confirmationError !== undefined) {
      await this.writeAudit({
        policy,
        request,
        target,
        outcome: "confirmation-required",
        params: summarizeControlParams(request.payload),
        result: "",
        durationMs: Date.now() - startedAt,
        error: confirmationError,
      });
      throw new Error(confirmationError);
    }

    // 4. 真正执行；成功与失败都记录耗时和摘要。
    try {
      const result = await run();
      await this.writeAudit({
        policy,
        request,
        target,
        outcome: "ok",
        params: summarizeControlParams(request.payload),
        result: summarizeControlResult(request.method, result),
        durationMs: Date.now() - startedAt,
      });
      return result;
    } catch (error) {
      await this.writeAudit({
        policy,
        request,
        target,
        outcome: "error",
        params: summarizeControlParams(request.payload),
        result: "",
        durationMs: Date.now() - startedAt,
        error: summarizeControlError(error),
      });
      throw error;
    }
  }

  /**
   * 记录一次由传输层直接拒绝的请求。
   *
   * 控制接口在读取 body 前就返回 413/429，此时无法进入 execute，
   * 但仍必须留下审计，不能静默丢弃。
   */
  async recordRejection(rejection: ControlPlaneRejection): Promise<void> {
    const policy = findControlMethodPolicy(rejection.method);
    const risk = rejection.risk ?? policy?.risk ?? "write";
    const startsNow = this.now();

    await this.audit.append({
      schemaVersion: 1,
      at: startsNow,
      source: rejection.source,
      method: rejection.method,
      target: rejection.target ?? null,
      risk,
      outcome: rejection.outcome,
      params: summarizeControlParams(rejection.payload),
      result: "",
      durationMs: 0,
      error: summarizeControlError(rejection.error),
    });
  }

  /** 按时间查询审计，最新在前。 */
  async queryAudit(
    query: ControlAuditQuery = {},
  ): Promise<readonly ControlAuditEntry[]> {
    return queryAuditEntries(await this.audit.readAll(), query);
  }

  /** 按时间导出审计。 */
  async exportAudit(
    query: ControlAuditQuery = {},
  ): Promise<ControlAuditExport> {
    return exportAuditEntries(await this.audit.readAll(), query, this.now());
  }

  /** 写入一条审计；成功读方法不落盘，异常与写方法必须落盘。 */
  private async writeAudit(input: {
    readonly policy: ControlMethodPolicy;
    readonly request: ControlPlaneRequest;
    readonly target: string | null;
    readonly outcome: ControlAuditOutcome;
    readonly params: string;
    readonly result: string;
    readonly durationMs: number;
    readonly error?: string;
  }): Promise<void> {
    const shouldAudit =
      input.policy.risk !== "read" || input.outcome !== "ok";

    if (!shouldAudit) {
      return;
    }

    try {
      await this.audit.append({
        schemaVersion: 1,
        at: this.now(),
        source: input.request.source,
        method: input.request.method,
        target: input.target,
        risk: input.policy.risk,
        outcome: input.outcome,
        params: input.params,
        result: input.result,
        durationMs: input.durationMs,
        ...(input.error === undefined ? {} : { error: input.error }),
      });
    } catch (error) {
      // 审计写失败不能静默；把事实暴露给调用方，避免出现「执行了但无记录」。
      this.log(
        "error",
        `控制面审计写入失败：${summarizeControlError(error)}`,
      );
      throw new Error(
        `控制面审计写入失败：${summarizeControlError(error)}`,
        { cause: error },
      );
    }
  }
}

/** 估算 payload 的 JSON 字节数；无法序列化时按 0 处理。 */
function measurePayload(payload: unknown): number {
  if (payload === undefined) {
    return 0;
  }
  try {
    const text = JSON.stringify(payload);
    return text === undefined ? 0 : Buffer.byteLength(text, "utf8");
  } catch {
    return 0;
  }
}
