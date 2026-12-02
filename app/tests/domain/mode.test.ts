import { describe, expect, it } from "vitest";
import {
  createModeState,
  switchMode,
} from "../../src/domain/mode.js";

describe("模式领域模型", () => {
  it("默认从休闲模式开始", () => {
    const state = createModeState({
      id: "mode-001",
      changedAt: "2026-11-19T04:00:00.000Z",
    });

    expect(state).toEqual({
      id: "mode-001",
      mode: "leisure",
      changedAt: "2026-11-19T04:00:00.000Z",
    });
  });

  it("可以从休闲模式切换到工作模式", () => {
    const state = createModeState({
      id: "mode-001",
      mode: "leisure",
      changedAt: "2026-11-19T04:00:00.000Z",
    });

    const switched = switchMode(
      state,
      "work",
      "2026-11-19T04:01:00+08:00",
    );

    expect(switched).toEqual({
      id: "mode-001",
      mode: "work",
      changedAt: "2026-11-18T20:01:00.000Z",
    });
    expect(state.mode).toBe("leisure");
  });

  it("可以从工作模式切换回休闲模式", () => {
    const state = createModeState({
      mode: "work",
      changedAt: "2026-11-19T04:00:00.000Z",
    });

    expect(
      switchMode(state, "leisure", "2026-11-19T04:02:00.000Z").mode,
    ).toBe("leisure");
  });

  it("切换到当前模式时保持幂等", () => {
    const state = createModeState({
      mode: "work",
      changedAt: "2026-11-19T04:00:00.000Z",
    });

    expect(switchMode(state, "work", "2026-11-19T05:00:00.000Z")).toBe(
      state,
    );
  });

  it("拒绝无效的模式变更时间", () => {
    expect(() =>
      createModeState({ changedAt: "不是时间" }),
    ).toThrow("模式变更时间无效");
  });
});
