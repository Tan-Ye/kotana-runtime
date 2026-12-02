import { describe, expect, it } from "vitest";
import {
  createRunLogEvent,
  type RunLogEvent,
} from "../../src/domain/run-log.js";

describe("运行日志领域模型", () => {
  it("创建日志时使用默认级别并统一时间格式", () => {
    const event = createRunLogEvent({
      eventType: "run.started",
      runId: " run-001 ",
      sessionId: " session-001 ",
      occurredAt: "2026-11-20T12:00:00+08:00",
      payload: { source: "test" },
      eventId: " event-001 ",
    });

    expect(event).toEqual({
      schemaVersion: 1,
      eventId: "event-001",
      eventType: "run.started",
      level: "info",
      occurredAt: "2026-11-20T04:00:00.000Z",
      runId: "run-001",
      sessionId: "session-001",
      payload: { source: "test" },
    });
  });

  it("支持任务 ID 和显式日志级别", () => {
    const event = createRunLogEvent({
      eventType: "tool.failed",
      level: "error",
      runId: "run-001",
      taskId: "task-001",
      occurredAt: "2026-11-20T04:00:00.000Z",
    });

    expect(event.level).toBe("error");
    expect(event.taskId).toBe("task-001");
  });

  it("拒绝空的运行 ID", () => {
    expect(() =>
      createRunLogEvent({
        eventType: "run.started",
        runId: "   ",
      }),
    ).toThrow("运行日志的 runId 不能为空");
  });

  it("未传入事件时间时生成当前 UTC 时间", () => {
    const event: RunLogEvent = createRunLogEvent({
      eventType: "run.completed",
      runId: "run-001",
    });

    expect(event.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  });
});
