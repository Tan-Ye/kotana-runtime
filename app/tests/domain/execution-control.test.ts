import { describe, expect, it } from "vitest";
import {
  ExecutionPausedError,
  assertExecutionAccepting,
  createExecutionControlState,
  isExecutionControlState,
  pauseExecution,
  resumeExecution,
} from "../../src/domain/execution-control.js";

describe("全局执行控制领域规则", () => {
  it("默认接受新任务", () => {
    const state = createExecutionControlState();

    expect(state).toEqual({ paused: false });
    expect(() => assertExecutionAccepting(state)).not.toThrow();
  });

  it("急停后拒绝新任务，并保留时间与原因", () => {
    const paused = pauseExecution(
      createExecutionControlState(),
      "2026-12-08T02:00:00.000Z",
      "用户急停",
    );

    expect(paused.paused).toBe(true);
    expect(paused.pausedAt).toBe("2026-12-08T02:00:00.000Z");
    expect(paused.reason).toBe("用户急停");
    expect(() => assertExecutionAccepting(paused)).toThrow(ExecutionPausedError);
  });

  it("恢复必须显式调用，并清空暂停信息", () => {
    const paused = pauseExecution(
      createExecutionControlState(),
      "2026-12-08T02:00:00.000Z",
      "用户急停",
    );
    const resumed = resumeExecution(paused, "2026-12-08T02:05:00.000Z");

    expect(resumed).toEqual({ paused: false });
    expect(() => assertExecutionAccepting(resumed)).not.toThrow();
  });

  it("时间格式非法时拒绝创建暂停状态", () => {
    expect(() =>
      pauseExecution(createExecutionControlState(), "not-a-date"),
    ).toThrow();
  });

  it("校验从文件恢复的结构", () => {
    expect(isExecutionControlState({ paused: true })).toBe(true);
    expect(
      isExecutionControlState({
        paused: true,
        pausedAt: "2026-12-08T02:00:00.000Z",
        reason: "用户急停",
      }),
    ).toBe(true);
    expect(isExecutionControlState({ paused: "yes" })).toBe(false);
    expect(isExecutionControlState({ paused: true, pausedAt: "bad" })).toBe(false);
  });
});
