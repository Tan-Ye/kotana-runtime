import { describe, expect, it } from "vitest";
import { ApprovalService } from "../../src/application/approval-service.js";
import type {
  ApprovalAuditEvent,
  ApprovalRequest,
} from "../../src/domain/approval.js";
import type { ApprovalStore } from "../../src/ports/approval-store.js";

/** 内存审计存储；测试只关心事件顺序与内容。 */
class MemoryApprovalStore implements ApprovalStore {
  readonly events: ApprovalAuditEvent[] = [];

  async append(event: ApprovalAuditEvent): Promise<void> {
    this.events.push(event);
  }

  async readAll(): Promise<readonly ApprovalAuditEvent[]> {
    return [...this.events];
  }
}

/** 固定时刻，便于断言。 */
const NOW = "2026-01-01T00:00:00.000Z";

/** 构造一条历史 requested 事件。 */
function requestedEvent(id: string): ApprovalAuditEvent {
  const request: ApprovalRequest = {
    schemaVersion: 1,
    id,
    origin: "qq",
    requesterId: "user-1",
    taskId: "task-old",
    title: "桌面写操作：desktop_click",
    detail: "{}",
    risk: "write",
    createdAt: NOW,
    expiresAt: "2026-01-01T00:02:00.000Z",
    status: "pending",
  };

  return { schemaVersion: 1, kind: "requested", at: NOW, request };
}

describe("ApprovalService", () => {
  it("批准后 resolve true，并写入请求与结果审计", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-1",
    });

    const { id, result } = await service.request({
      origin: "qq",
      requesterId: "user-1",
      title: "桌面写操作：desktop_click",
      detail: "点击保存",
      toolName: "desktop_click",
      argsPreview: "{\"x\":1}",
    });

    expect(id).toBe("approval-1");
    expect(service.list()).toHaveLength(1);

    await expect(
      service.respond(id, true, { origin: "web" }),
    ).resolves.toMatchObject({ ok: true, status: "approved", request: { id } });

    await expect(result).resolves.toMatchObject({
      approved: true,
      status: "approved",
    });
    expect(service.list()).toHaveLength(0);

    expect(store.events.map((event) => event.kind)).toEqual([
      "requested",
      "resolved",
    ]);
    expect(store.events[1]).toMatchObject({
      kind: "resolved",
      id,
      status: "approved",
      responder: { origin: "web" },
    });
  });

  it("拒绝后 resolve false，并记录拒绝来源", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-2",
    });
    const { id, result } = await service.request({
      origin: "cli",
      title: "桌面写操作",
    });

    await service.respond(id, false, { origin: "cli" });

    await expect(result).resolves.toMatchObject({
      approved: false,
      status: "rejected",
    });
    expect(store.events.at(-1)).toMatchObject({
      kind: "resolved",
      status: "rejected",
      responder: { origin: "cli" },
    });
  });

  it("并发答复只成功一次，后到者得到 already-handled", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-3",
    });
    const { id } = await service.request({
      origin: "qq",
      requesterId: "user-1",
      title: "桌面写操作",
    });

    const [first, second] = await Promise.all([
      service.respond(id, true, { origin: "qq", userId: "user-1" }),
      service.respond(id, false, { origin: "web" }),
    ]);

    expect(first.ok).toBe(true);
    expect(second).toEqual({
      ok: false,
      reason: "already-handled",
      status: "approved",
    });
  });

  it("把审批绑定到任务并对审计文本脱敏截断", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({ store, generateId: () => "approval-safe" });
    const { id, result } = await service.request({
      origin: "cli",
      taskId: "dispatch-42",
      title: "  写入 sk-abcdefgh12345678  ",
      detail: "token=super-secret-value password:plain-secret",
      taskText: "x".repeat(3_000),
      argsPreview: "Bearer abcdefghijklmnopqrstu",
    });

    expect(service.list()[0]).toMatchObject({
      id,
      taskId: "dispatch-42",
      title: "写入 sk-***",
      detail: "token=*** password:***",
      argsPreview: "Bearer ***",
    });
    expect(service.list()[0]?.taskText?.length).toBeLessThanOrEqual(2_001);
    await service.respond(id, false, { origin: "cli" });
    await expect(result).resolves.toMatchObject({ status: "rejected" });
    expect(store.events.map((event) => event.kind)).toEqual(["requested", "resolved"]);
  });

  it("QQ 答复必须匹配发起者，拒绝跨用户重放", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({ store, generateId: () => "approval-owner" });
    const { id, result } = await service.request({
      origin: "qq",
      requesterId: "user-1",
      title: "桌面写操作",
    });

    await expect(
      service.respond(id, true, { origin: "qq", userId: "user-2" }),
    ).resolves.toEqual({ ok: false, reason: "forbidden" });
    expect(service.list()).toHaveLength(1);

    await service.respond(id, false, { origin: "qq", userId: "user-1" });
    await expect(result).resolves.toMatchObject({ status: "rejected" });
  });

  it("未调用 expireAll 时答复历史 pending 也先过期，不能直接批准", async () => {
    const store = new MemoryApprovalStore();
    store.events.push(requestedEvent("approval-orphan"));
    const service = new ApprovalService({ store });

    await expect(
      service.respond("approval-orphan", true, { origin: "web" }),
    ).resolves.toEqual({
      ok: false,
      reason: "already-handled",
      status: "expired",
    });
    expect(store.events.at(-1)).toMatchObject({
      kind: "expired",
      id: "approval-orphan",
      reason: "recovered",
    });
  });

  it("终态审计写入失败时保留 pending，修复存储后可以重试", async () => {
    class FailingStore extends MemoryApprovalStore {
      fail = true;
      override async append(event: ApprovalAuditEvent): Promise<void> {
        if (this.fail && event.kind === "resolved") throw new Error("磁盘不可写");
        await super.append(event);
      }
    }

    const store = new FailingStore();
    const service = new ApprovalService({ store, generateId: () => "approval-retry" });
    const { id, result } = await service.request({ origin: "cli", title: "桌面写操作" });

    await expect(service.respond(id, true, { origin: "cli" })).rejects.toThrow("磁盘不可写");
    expect(service.list()).toHaveLength(1);
    store.fail = false;
    await expect(service.respond(id, true, { origin: "cli" })).resolves.toMatchObject({ ok: true });
    await expect(result).resolves.toMatchObject({ approved: true });
  });

  it("拒绝非法超时与非法创建时间，避免立即或永久等待", async () => {
    const store = new MemoryApprovalStore();
    expect(() => new ApprovalService({ store, timeoutMs: Number.NaN })).toThrow("正整数");
    const service = new ApprovalService({ store, now: () => "bad-time" });
    await expect(service.request({ origin: "cli", title: "桌面写操作" })).rejects.toThrow("有效的 ISO 时间");
  });

  it("超时后 resolve expired，并写入 timeout 审计", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-4",
    });
    const { result } = await service.request({
      origin: "web",
      title: "桌面写操作",
      timeoutMs: 10,
    });

    await expect(result).resolves.toMatchObject({
      approved: false,
      status: "expired",
    });
    expect(service.list()).toHaveLength(0);
    expect(store.events.at(-1)).toMatchObject({
      kind: "expired",
      id: "approval-4",
      reason: "timeout",
    });
  });

  it("启动时把上次遗留的 pending 标记为 recovered 过期", async () => {
    const store = new MemoryApprovalStore();
    store.events.push(requestedEvent("approval-old"));

    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-new",
    });

    await expect(service.expireAll("recovered")).resolves.toBe(1);
    expect(store.events.at(-1)).toMatchObject({
      kind: "expired",
      id: "approval-old",
      reason: "recovered",
    });

    // 再次启动不会重复标记已经结束的请求。
    await expect(service.expireAll("recovered")).resolves.toBe(0);
  });

  it("dispose 收敛当前等待并写入 shutdown 过期", async () => {
    const store = new MemoryApprovalStore();
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => "approval-5",
    });
    const { result } = await service.request({
      origin: "cli",
      title: "桌面写操作",
    });

    await service.dispose();

    await expect(result).resolves.toMatchObject({ status: "expired" });
    expect(store.events.at(-1)).toMatchObject({
      kind: "expired",
      id: "approval-5",
      reason: "shutdown",
    });
  });

  it("onPendingChange 在新增、答复、过期与取消订阅时正确通知", async () => {
    const store = new MemoryApprovalStore();
    let seq = 0;
    const service = new ApprovalService({
      store,
      now: () => NOW,
      generateId: () => `approval-watch-${++seq}`,
    });
    const counts: number[] = [];
    const unsubscribe = service.onPendingChange((count) => counts.push(count));

    const first = await service.request({ origin: "cli", title: "动作一" });
    expect(service.pendingCount).toBe(1);
    const second = await service.request({ origin: "cli", title: "动作二" });
    expect(service.pendingCount).toBe(2);

    await service.respond(first.id, true, { origin: "cli" });
    await first.result;
    await service.expireAll("shutdown");
    await second.result;
    expect(counts).toEqual([1, 2, 1, 0]);

    unsubscribe();
    const third = await service.request({ origin: "cli", title: "动作三" });
    await service.dispose();
    await third.result;
    expect(counts).toEqual([1, 2, 1, 0]);
  });
});
