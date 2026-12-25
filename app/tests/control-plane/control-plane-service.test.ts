import { describe, expect, it } from "vitest";
import type { ControlAuditEntry } from "../../src/control-plane/audit.js";
import { ControlPlaneService } from "../../src/control-plane/control-plane-service.js";
import {
  listControlMethodPolicies,
  type ControlMethodPolicy,
} from "../../src/control-plane/method-policy.js";

/** 内存审计存储；测试里直接检查写入事实。 */
function memoryAudit(): {
  entries: ControlAuditEntry[];
  store: {
    append(entry: ControlAuditEntry): Promise<void>;
    readAll(): Promise<readonly ControlAuditEntry[]>;
  };
} {
  const entries: ControlAuditEntry[] = [];
  return {
    entries,
    store: {
      append: async (entry) => {
        entries.push(entry);
      },
      readAll: async () => [...entries],
    },
  };
}

/** 为策略构造一个能通过确认的最小 payload。 */
function payloadFor(policy: ControlMethodPolicy): Record<string, unknown> {
  if (policy.confirmation === undefined) {
    return { id: "target-1" };
  }
  return {
    id: "target-1",
    [policy.confirmation.field]: policy.confirmation.value,
  };
}

describe("ControlPlaneService", () => {
  it("每个写方法执行后都产生审计", async () => {
    const { entries, store } = memoryAudit();
    const service = new ControlPlaneService({ audit: store });
    const writePolicies = listControlMethodPolicies().filter(
      (policy) => policy.risk !== "read",
    );

    for (const policy of writePolicies) {
      await service.execute(
        {
          method: policy.method,
          source: "test",
          payload: payloadFor(policy),
        },
        async () => ({ ok: true }),
      );
    }

    expect(entries).toHaveLength(writePolicies.length);
    expect(entries.map((entry) => entry.method)).toEqual(
      writePolicies.map((policy) => policy.method),
    );
    expect(entries.every((entry) => entry.outcome === "ok")).toBe(true);
    expect(entries.every((entry) => entry.risk !== "read")).toBe(true);
  });

  it("危险方法缺少确认参数时直接拒绝并写审计", async () => {
    const { entries, store } = memoryAudit();
    const service = new ControlPlaneService({ audit: store });

    await expect(
      service.execute(
        { method: "data.clear", source: "test", payload: {} },
        async () => ({ deleted: [] }),
      ),
    ).rejects.toThrow('confirmation="DELETE"');

    await expect(
      service.execute(
        { method: "backup.restore", source: "test", payload: { archivePath: "a" } },
        async () => ({ restored: [] }),
      ),
    ).rejects.toThrow("confirm=true");

    await expect(
      service.execute(
        { method: "dispatch.cancel", source: "test", payload: { id: "d1" } },
        async () => ({ canceled: true }),
      ),
    ).rejects.toThrow("confirm=true");

    expect(entries.map((entry) => entry.outcome)).toEqual([
      "confirmation-required",
      "confirmation-required",
      "confirmation-required",
    ]);
    expect(entries.every((entry) => entry.risk === "dangerous")).toBe(true);
  });

  it("请求体超限与来源限流都写审计，不静默丢弃", async () => {
    const { entries, store } = memoryAudit();
    const service = new ControlPlaneService({
      audit: store,
      maxBodyBytes: 8,
      rateLimitMaxRequests: 1,
      rateLimitWindowMs: 60_000,
    });

    await expect(
      service.execute(
        {
          method: "memory.delete",
          source: "test",
          payload: { id: "x".repeat(100) },
        },
        async () => true,
      ),
    ).rejects.toThrow("请求体过大");

    expect(entries.at(-1)).toMatchObject({
      method: "memory.delete",
      outcome: "too-large",
      source: "test",
    });

    // 第一次限流窗口内的请求正常执行；第二次命中限流。
    await service.execute(
      { method: "metadata.get", source: "test", payload: {} },
      async () => ({}),
    );
    await expect(
      service.execute(
        { method: "metadata.get", source: "test", payload: {} },
        async () => ({}),
      ),
    ).rejects.toThrow("请求过于频繁");

    expect(entries.at(-1)).toMatchObject({
      method: "metadata.get",
      outcome: "rate-limited",
      source: "test",
    });
  });

  it("参数与结果按脱敏规则写入审计", async () => {
    const { entries, store } = memoryAudit();
    const service = new ControlPlaneService({ audit: store });

    await service.execute(
      {
        method: "chat.send",
        source: "web-console",
        payload: {
          text: "消息正文".repeat(50),
          apiKey: "sk-abcdefghijklmnopqrstuvwx",
          token: "secret-token",
        },
      },
      async () => ({
        text: "助手回复".repeat(50),
        dispatch: { id: "dispatch-1" },
        error: null,
        memoryWritten: [],
      }),
    );

    const entry = entries.at(-1)!;
    expect(entry.params).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(entry.params).not.toContain("secret-token");
    expect(entry.params).not.toContain("消息正文".repeat(30));
    expect(entry.result).not.toContain("助手回复".repeat(20));
    expect(entry.result).toContain('"textLength":200');
  });

  it("按时间查询与导出审计", async () => {
    const { store } = memoryAudit();
    const times = [
      "2026-12-01T00:00:00.000Z",
      "2026-12-02T00:00:00.000Z",
      "2026-12-03T00:00:00.000Z",
    ];
    let index = 0;
    const service = new ControlPlaneService({
      audit: store,
      now: () => times[Math.min(index++, times.length - 1)]!,
    });

    for (const method of ["memory.update", "memory.archive", "memory.delete"]) {
      await service.execute(
        { method, source: "test", payload: { id: "m1" } },
        async () => true,
      );
    }

    const queried = await service.queryAudit({
      from: "2026-12-02T00:00:00.000Z",
      to: "2026-12-02T23:59:59.999Z",
    });
    expect(queried.map((entry) => entry.at)).toEqual([
      "2026-12-02T00:00:00.000Z",
    ]);

    const exported = await service.exportAudit({ limit: 2 });
    expect(exported.count).toBe(2);
    expect(exported.entries.map((entry) => entry.method)).toEqual([
      "memory.delete",
      "memory.archive",
    ]);
  });

  it("拒绝白名单外的方法", async () => {
    const { store } = memoryAudit();
    const service = new ControlPlaneService({ audit: store });

    await expect(
      service.execute(
        { method: "chat.start", source: "test", payload: {} },
        async () => true,
      ),
    ).rejects.toThrow("不在白名单");
  });
});
