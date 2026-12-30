import { randomUUID } from "node:crypto";
import type { ApprovalStore } from "../ports/approval-store.js";
import { isOrigin, type ApprovalAuditEvent, type ApprovalOutcome, type ApprovalRequest, type ApprovalRequestInput, type ApprovalRespondResult, type ApprovalResponder } from "../domain/approval.js";
import type { ActionPreview } from "../domain/action-preview.js";

/** 审批服务依赖。 */
export interface ApprovalServiceOptions {
  /** 审计落盘端口。 */
  readonly store: ApprovalStore;
  /** 默认等待时长；默认 120 秒，与 QQ 原行为一致。 */
  readonly timeoutMs?: number;
  /** 当前时间函数。 */
  readonly now?: () => string;
  /** ID 生成函数；测试可注入稳定值。 */
  readonly generateId?: () => string;
  /** 持久化失败等不可忽略错误的观测出口。 */
  readonly onError?: (error: unknown) => void;
}

/** 一次 pending 请求的进程内状态。 */
interface PendingApproval {
  readonly request: ApprovalRequest;
  readonly resolve: (outcome: ApprovalOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

type TerminalStatus = "approved" | "rejected" | "expired";
type ExpireReason = "timeout" | "shutdown" | "recovered";

/** 默认审批等待上限。 */
const DEFAULT_TIMEOUT_MS = 120_000;
/** 避免调用方把审批挂成永久等待。 */
const MAX_TIMEOUT_MS = 15 * 60_000;
/** 仅用于区分重复答复；审计文件才是长期事实来源。 */
const MAX_SETTLED_ENTRIES = 5_000;

/**
 * 统一审批服务。
 *
 * 桌面写操作先在这里登记 pending，再把提示交给发起渠道；CLI 终端、QQ 下一条
 * 消息与主界面确认卡片最终都调用同一个 `respond`。终态审计必须先落盘，之后
 * 才 resolve 等待 Promise；这样即使磁盘写失败，也不会发生“动作已经执行但没有
 * 审计事实”的情况。每个审批 ID 通过 transition 链串行化，防止答复和超时竞态。
 *
 * pending 的等待 Promise 只存在当前进程内；Runtime 重启时不会恢复执行，启动时
 * 把遗留 pending 统一标记为 expired，旧 ID 之后只能得到 already-handled。
 */
export class ApprovalService {
  private readonly store: ApprovalStore;
  private readonly timeoutMs: number;
  private readonly now: () => string;
  private readonly generateId: () => string;
  private readonly onError: (error: unknown) => void;
  private readonly pending = new Map<string, PendingApproval>();
  /** 已结束的请求及终态；用于区分“已处理”与“不存在”。 */
  private readonly settled = new Map<string, TerminalStatus>();
  /** 请求 ID 生成期间的保留集合，防止注入的生成器并发撞 ID。 */
  private readonly reservedIds = new Set<string>();
  /** 同一审批 ID 的答复、超时、恢复动作串行执行。 */
  private readonly transitions = new Map<string, Promise<unknown>>();
  /** 待审批数量变化订阅者（如桌宠状态联动）。 */
  private readonly pendingListeners = new Set<(pendingCount: number) => void>();

  constructor(options: ApprovalServiceOptions) {
    this.store = options.store;
    this.timeoutMs = normalizeTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateId =
      options.generateId ??
      (() => `approval-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`);
    this.onError = options.onError ?? (() => undefined);
  }

  /** 登记一条待审批请求；只有请求审计成功后才对外返回。 */
  async request(
    input: ApprovalRequestInput,
    notify?: (request: ApprovalRequest) => void | Promise<void>,
  ): Promise<{ readonly id: string; readonly result: Promise<ApprovalOutcome> }> {
    if (!isOrigin(input.origin)) {
      throw new Error("审批来源不受支持");
    }

    const createdAt = this.now();
    const timeoutMs = normalizeTimeout(input.timeoutMs ?? this.timeoutMs);
    const createdTime = Date.parse(createdAt);

    if (Number.isNaN(createdTime)) {
      throw new Error("审批创建时间不是有效的 ISO 时间");
    }

    const id = requireText(this.generateId(), "审批 ID", 200);

    if (input.origin === "qq" && input.requesterId === undefined) {
      throw new Error("QQ 审批必须绑定发起者身份");
    }

    if (this.pending.has(id) || this.settled.has(id) || this.reservedIds.has(id)) {
      throw new Error(`审批 ID 已存在：${id}`);
    }
    const request: ApprovalRequest = {
      schemaVersion: 1,
      id,
      origin: input.origin,
      ...optionalText(input.requesterId, "requesterId", 200),
      ...optionalText(input.taskId, "taskId", 200),
      title: sanitizeText(input.title, "审批标题", 200),
      detail: sanitizeText(input.detail ?? input.title, "审批详情", 2_000),
      ...optionalSanitizedText(input.taskText, "taskText", 2_000),
      ...optionalSanitizedText(input.toolName, "toolName", 200),
      ...optionalSanitizedText(input.argsPreview, "argsPreview", 1_000),
      ...(input.preview === undefined
        ? {}
        : { preview: sanitizePreview(input.preview) }),
      risk: "write",
      createdAt,
      expiresAt: new Date(createdTime + timeoutMs).toISOString(),
      status: "pending",
    };
    this.reservedIds.add(id);

    let resolve!: (outcome: ApprovalOutcome) => void;
    const result = new Promise<ApprovalOutcome>((resolvePromise) => {
      resolve = resolvePromise;
    });

    // 请求落盘与内存登记放在同一 ID 串行迁移里，避免与并发 expireAll() 竞态。
    await this.transition(id, async () => {
      try {
        await this.store.append({
          schemaVersion: 1,
          kind: "requested",
          at: createdAt,
          request,
        });
      } finally {
        this.reservedIds.delete(id);
      }

      const timer = setTimeout(() => {
        void this.expireRequest(request.id, "timeout").catch((error: unknown) =>
          this.report(error),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(request.id, { request, resolve, timer });
      this.notifyPendingChange();
    });

    try {
      await notify?.(request);
    } catch (error) {
      // 提示发送失败不改变审批事实；Web 收件箱仍能看到，错误必须可观测。
      this.report(error);
    }

    return { id: request.id, result };
  }

  /** 答复一条 pending；只有本机 Web/CLI 或同一 QQ 身份可以生效。 */
  respond(
    id: string,
    approved: boolean,
    responder: ApprovalResponder,
  ): Promise<ApprovalRespondResult> {
    const normalizedId = requireText(id, "审批 ID", 200);
    return this.transition(normalizedId, async () => {
      const pending = this.pending.get(normalizedId);

      if (pending === undefined) {
        const cached = this.settled.get(normalizedId);
        if (cached !== undefined) {
          return { ok: false, reason: "already-handled" as const, status: cached };
        }
        const status = await this.findHistoricalStatus(normalizedId);
        if (status === "pending") {
          await this.expireHistorical(normalizedId, "recovered");
          return { ok: false, reason: "already-handled" as const, status: "expired" as const };
        }
        return status === undefined
          ? { ok: false, reason: "not-found" as const }
          : { ok: false, reason: "already-handled" as const, status };
      }

      const normalizedResponder = normalizeResponder(responder);
      if (!isResponderAllowed(pending.request, normalizedResponder)) {
        return { ok: false, reason: "forbidden" as const };
      }

      const status: TerminalStatus = approved ? "approved" : "rejected";
      // 先写终态事实；写失败时保留 pending，调用方可以重试，绝不提前执行动作。
      await this.store.append({
        schemaVersion: 1,
        kind: "resolved",
        at: this.now(),
        id: normalizedId,
        status,
        responder: normalizedResponder,
      });

      const outcome = this.settleInMemory(pending, status);
      return { ok: true, status, request: outcome.request };
    });
  }

  /** 当前所有 pending，按发起时间正序；供主界面收件箱。 */
  list(): readonly ApprovalRequest[] {
    return [...this.pending.values()]
      .map((item) => item.request)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  /** 是否有等待中的审批。 */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** 订阅待审批数量变化；返回取消订阅函数。 */
  onPendingChange(listener: (pendingCount: number) => void): () => void {
    this.pendingListeners.add(listener);
    return () => {
      this.pendingListeners.delete(listener);
    };
  }

  /** 由 Runtime 退出或渠道关闭调用；不受渠道身份限制。 */
  expireRequest(
    id: string,
    reason: ExpireReason = "shutdown",
  ): Promise<boolean> {
    return this.transition(id, async () => this.expireLocked(id, reason));
  }

  /**
   * 把内存中的 pending 与上次进程遗留的 pending 统一标记过期。
   *
   * 启动时调用 reason=recovered；退出时调用 reason=shutdown。历史终态会先重建到
   * settled，重复调用是幂等的；返回本次新追加 expired 事件的数量。
   */
  async expireAll(reason: "recovered" | "shutdown" = "recovered"): Promise<number> {
    let count = 0;

    for (const id of [...this.pending.keys()]) {
      if (await this.expireRequest(id, reason)) {
        count += 1;
      }
    }

    const events = await this.store.readAll();
    const latest = latestStatuses(events);

    for (const [id, status] of latest) {
      if (status !== "pending") {
        if (status !== undefined) {
          this.rememberSettled(id, status);
        }
        continue;
      }

      if (
        await this.transition(id, () =>
          this.pending.has(id)
            ? this.expireLocked(id, reason)
            : this.expireHistorical(id, reason),
        )
      ) {
        count += 1;
      }
    }

    return count;
  }

  /** 退出前调用：让所有等待 Promise 收敛，避免挂起。 */
  async dispose(): Promise<void> {
    await this.expireAll("shutdown");
  }

  /** 按 ID 串行执行状态迁移，避免答复/超时/恢复互相覆盖。 */
  private transition<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.transitions.get(id) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.transitions.set(id, current);
    void current.then(
      () => this.clearTransition(id, current),
      () => this.clearTransition(id, current),
    );
    return current;
  }

  /** 清理已完成的迁移链，但不误删后来注册的新迁移。 */
  private clearTransition(id: string, current: Promise<unknown>): void {
    if (this.transitions.get(id) === current) {
      this.transitions.delete(id);
    }
  }

  /** 追加 expired 并收敛当前进程中的 pending。 */
  private async expireLocked(id: string, reason: ExpireReason): Promise<boolean> {
    const pending = this.pending.get(id);

    if (pending === undefined) {
      return this.expireHistorical(id, reason);
    }

    await this.store.append({
      schemaVersion: 1,
      kind: "expired",
      at: this.now(),
      id,
      reason,
    });
    this.settleInMemory(pending, "expired");
    return true;
  }

  /** 只在历史仍为 requested/pending 时追加一次 expired。 */
  private async expireHistorical(id: string, reason: ExpireReason): Promise<boolean> {
    const status = await this.findHistoricalStatus(id);

    if (status !== "pending") {
      if (status !== undefined) {
        this.rememberSettled(id, status);
      }
      return false;
    }

    await this.store.append({
      schemaVersion: 1,
      kind: "expired",
      at: this.now(),
      id,
      reason,
    });
    this.rememberSettled(id, "expired");
    return true;
  }

  /** 从审计恢复某个 ID 的最新状态。 */
  private async findHistoricalStatus(
    id: string,
  ): Promise<TerminalStatus | "pending" | undefined> {
    const events = await this.store.readAll();
    const latest = latestStatuses(events).get(id);

    if (latest === "approved" || latest === "rejected" || latest === "expired") {
      this.rememberSettled(id, latest);
      return latest;
    }

    return latest;
  }

  /** 把一条 pending 收敛成终态，并 resolve 等待方。 */
  private settleInMemory(
    pending: PendingApproval,
    status: TerminalStatus,
  ): ApprovalOutcome {
    const { request } = pending;
    this.pending.delete(request.id);
    clearTimeout(pending.timer);
    this.rememberSettled(request.id, status);

    const resolved: ApprovalRequest = { ...request, status };
    const outcome: ApprovalOutcome = {
      approved: status === "approved",
      status,
      request: resolved,
    };

    pending.resolve(outcome);
    this.notifyPendingChange();
    return outcome;
  }

  /** 通知外部订阅者当前待审批数量；回调异常不能破坏审批状态机。 */
  private notifyPendingChange(): void {
    const count = this.pending.size;
    for (const listener of this.pendingListeners) {
      try {
        listener(count);
      } catch (error) {
        this.report(error);
      }
    }
  }

  /** 记住有限数量的终态；长时间运行不能因重复答复无限增长。 */
  private rememberSettled(id: string, status: TerminalStatus): void {
    this.settled.delete(id);
    this.settled.set(id, status);
    while (this.settled.size > MAX_SETTLED_ENTRIES) {
      const oldest = this.settled.keys().next().value;
      if (typeof oldest !== "string") return;
      this.settled.delete(oldest);
    }
  }

  /** 统一观测错误；不把错误静默吞掉。 */
  private report(error: unknown): void {
    try {
      this.onError(error);
    } catch {
      // 观测出口不能反过来破坏审批状态机。
    }
  }
}

/** 只允许本机主界面/CLI 跨渠道处理；QQ 必须回到同一绑定身份。 */
function isResponderAllowed(
  request: ApprovalRequest,
  responder: ApprovalResponder,
): boolean {
  if (responder.origin !== "qq") {
    return responder.origin === "cli" || responder.origin === "web";
  }

  return (
    request.origin === "qq" &&
    request.requesterId !== undefined &&
    responder.userId !== undefined &&
    request.requesterId === responder.userId
  );
}

/** 审计中的答复者只保留合法、有限长度的字段。 */
function normalizeResponder(responder: ApprovalResponder): ApprovalResponder {
  return {
    origin: responder.origin,
    ...(responder.userId === undefined
      ? {}
      : { userId: requireText(responder.userId, "审批答复者", 200) }),
  };
}

/** 计算 JSONL 中每个请求的最新事实状态。 */
function latestStatuses(
  events: readonly ApprovalAuditEvent[],
): Map<string, TerminalStatus | "pending"> {
  const result = new Map<string, TerminalStatus | "pending">();

  for (const event of events) {
    if (event.kind === "requested") {
      result.set(event.request.id, event.request.status);
    } else if (event.kind === "resolved") {
      result.set(event.id, event.status);
    } else {
      result.set(event.id, "expired");
    }
  }

  return result;
}

/** 校验并规范化等待时长。 */
function normalizeTimeout(value: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new Error("审批超时必须是正整数毫秒");
  }

  if (value > MAX_TIMEOUT_MS) {
    throw new Error(`审批超时不能超过 ${MAX_TIMEOUT_MS} 毫秒`);
  }

  return value;
}

/** 校验一个必须存在的文本字段。 */
function requireText(value: string, label: string, max: number): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}不能为空`);
  }

  return sanitizeText(value, label, max);
}

/** 可选字段的轻量校验；undefined 不写入 JSONL。 */
function optionalText(
  value: string | undefined,
  field: string,
  max: number,
): { readonly [key: string]: string } {
  return value === undefined ? {} : { [field]: requireText(value, field, max) };
}

/** 可选的脱敏文本字段。 */
function optionalSanitizedText(
  value: string | undefined,
  field: string,
  max: number,
): { readonly [key: string]: string } {
  return value === undefined ? {} : { [field]: sanitizeText(value, field, max) };
}

/**
 * 预览字段逐项脱敏并限制长度。
 *
 * 预览要展示具体内容供用户判断，因此不整体丢弃；但密钥、令牌等模式仍需
 * 脱敏，避免审批审计变成凭据泄漏点。
 */
function sanitizePreview(preview: ActionPreview): ActionPreview {
  const sanitize = (value: string | undefined, max: number): string | undefined =>
    value === undefined ? undefined : sanitizeText(value, "预览", max);

  return {
    kind: preview.kind,
    action: sanitizeText(preview.action, "预览动作", 200),
    ...optionalPreviewText(sanitize(preview.target, 500), "target"),
    ...optionalPreviewText(sanitize(preview.window, 300), "window"),
    ...optionalPreviewText(sanitize(preview.element, 300), "element"),
    ...optionalPreviewText(sanitize(preview.content, 2_000), "content"),
    ...optionalPreviewText(sanitize(preview.address, 2_000), "address"),
    ...optionalPreviewText(sanitize(preview.recipient, 500), "recipient"),
    summary: sanitizeText(preview.summary, "预览摘要", 500),
    detail: sanitizeText(preview.detail, "预览明细", 2_000),
  };
}

/** 可选预览字段；undefined 不写入。 */
function optionalPreviewText(
  value: string | undefined,
  field: string,
): { readonly [key: string]: string } {
  return value === undefined ? {} : { [field]: value };
}

/** 审批记录统一脱敏并截断，避免把密钥/完整输入写入审计。 */
function sanitizeText(value: string, label: string, max: number): string {  const normalized = value.trim();

  if (normalized === "") {
    throw new Error(`${label}不能为空`);
  }

  const redacted = normalized
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/gu, "sk-***")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/giu, "$1 ***")
    .replace(
      /\b(api[_-]?key|token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)\b(\s*[:=]\s*)["']?[^\s"',;}]+/giu,
      "$1$2***",
    );

  return redacted.length <= max ? redacted : `${redacted.slice(0, max)}…`;
}
