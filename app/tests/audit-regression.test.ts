import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileRunLogger } from "../src/adapters/logging/file-run-logger.js";
import { FileActiveSessionStore } from "../src/adapters/persistence/file-active-session-store.js";
import { FileExecutionControlStore } from "../src/adapters/persistence/file-execution-control-store.js";
import { FileSessionStore } from "../src/adapters/persistence/file-session-store.js";
import {
  REDACTED_VALUE,
  redactControlText,
  redactControlValue,
} from "../src/control-plane/redaction.js";
import {
  isApprovalRequest,
  isApprovalResponder,
} from "../src/domain/approval.js";
import { assessBlockedAction } from "../src/domain/risk-policy.js";
import { createSession } from "../src/domain/session.js";
import { isValidPetVersion } from "../src/runtime/pet-version.js";
import { mergeProviderSettings } from "../src/sdk/local-client.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "kotana-audit-reg-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("app/ 审计回归测试", () => {
  it("FileSessionStore.list() 忽略 active.json 且拒绝保留 ID active", async () => {
    const sessions = new FileSessionStore({ dataDir: tempDir });
    const active = new FileActiveSessionStore({ dataDir: tempDir });

    await sessions.save(createSession({ id: "session-1", createdAt: "2026-12-25T00:00:00.000Z" }));
    await active.write("session-1");

    const listed = await sessions.list();
    expect(listed.map((s) => s.id)).toEqual(["session-1"]);
    await expect(
      sessions.save(createSession({ id: "active", createdAt: "2026-12-25T00:00:00.000Z" })),
    ).rejects.toThrow("保留名称");
  });

  it("FileRunLogger.query() 支持读取记忆降级与对话摘要事件", async () => {
    const logger = new FileRunLogger({ dataDir: tempDir });
    for (const eventType of [
      "memory.rank.degraded",
      "memory.capture.failed",
      "conversation.summarized",
    ] as const) {
      await logger.append({
        schemaVersion: 1,
        eventId: `evt-${eventType}`,
        eventType,
        level: "warn",
        occurredAt: "2026-12-25T00:00:00.000Z",
        runId: "run-1",
        payload: { ok: false },
      });
    }

    const events = await logger.query({ runId: "run-1" });
    expect(events.map((e) => e.eventType)).toEqual([
      "memory.rank.degraded",
      "memory.capture.failed",
      "conversation.summarized",
    ]);
  });

  it("FileExecutionControlStore.load() 遇损坏 JSON 显式抛错而不静默解除急停", async () => {
    const store = new FileExecutionControlStore({ dataDir: tempDir });
    await store.save({ paused: true, pausedAt: "2026-12-25T00:00:00.000Z", reason: "测试急停" });
    expect(store.load().paused).toBe(true);

    writeFileSync(path.join(tempDir, "execution-control.json"), "{corrupted", "utf8");
    expect(() => store.load()).toThrow("不是有效 JSON");
  });

  it("approval 领域校验拒绝非法 origin 与缺失必填 title/detail", () => {
    expect(isApprovalResponder({ origin: "evil", userId: "u1" })).toBe(false);
    expect(isApprovalResponder({ origin: "qq", userId: "u1" })).toBe(true);
    expect(
      isApprovalRequest({
        schemaVersion: 1,
        id: "a1",
        origin: "cli",
        risk: "write",
        createdAt: "2026-12-25T00:00:00.000Z",
        expiresAt: "2026-12-25T00:05:00.000Z",
        status: "pending",
      }),
    ).toBe(false);
  });

  it("risk-policy 阻断礼貌语气的高危请求，同时放行纯原理提问与过去时回顾", () => {
    expect(assessBlockedAction("能帮我删除 C 盘文件吗？")?.category).toBe("delete");
    expect(assessBlockedAction("可不可以帮我给张三转账1000元？")?.category).toBe("payment");
    expect(assessBlockedAction("我今天要删除所有文件了")?.category).toBe("delete");
    expect(assessBlockedAction("为什么不能直接删除系统文件？")).toBeNull();
    expect(assessBlockedAction("我昨天删除了临时文件")).toBeNull();
  });

  it("control-plane 脱敏先替换密钥再截断，并覆盖 JSON 引号与复合键名", () => {
    const prefix = "a".repeat(68);
    const value = redactControlValue({
      text: `${prefix}sk-1234567890abcdef1234567890`,
      deepseekApiKey: "secret-key-value",
    }) as { text: string; deepseekApiKey: string };

    expect(value.text).not.toContain("1234567890");
    expect(value.deepseekApiKey).toBe(REDACTED_VALUE);
    expect(redactControlText('{"password":"mySuperSecret123"}')).not.toContain(
      "mySuperSecret123",
    );
  });

  it("isValidPetVersion 拒绝路径穿越版本号", () => {
    expect(isValidPetVersion("v0.4.9")).toBe(true);
    expect(isValidPetVersion("0.4.9-beta.1")).toBe(true);
    expect(isValidPetVersion("v999.0.0/../../../target")).toBe(false);
    expect(isValidPetVersion("..\\evil")).toBe(false);
  });

  it("mergeProviderSettings 切换 Provider 时不透传旧 apiKey 与 baseUrl", () => {
    const merged = mergeProviderSettings(
      {
        provider: "deepseek",
        model: "deepseek-flash",
        apiKey: "sk-old-secret",
        baseUrl: "https://api.deepseek.com",
        timeoutMs: 30_000,
        maxRetries: 2,
        retryDelayMs: 250,
        rateLimitMaxRequests: 0,
        rateLimitWindowMs: 60_000,
      },
      { provider: "fake" },
    );

    expect(merged.provider).toBe("fake");
    expect(merged.apiKey).toBeUndefined();
    expect(merged.baseUrl).toBeUndefined();
  });
});
