import { describe, expect, it } from "vitest";
import {
  formatActionableError,
  isAuthErrorText,
  toActionableError,
} from "../../src/application/error-catalog.js";

describe("error-catalog", () => {
  it("优先复用错误对象上现成的可操作错误", () => {
    const actionable = {
      code: "AGENT_NEEDS_LOGIN" as const,
      title: "豆包 需要登录",
      message: "这项任务需要 豆包，但它当前没有完成登录。",
      retryable: false,
      actions: [{ kind: "copy-command" as const, command: "doubao login" }],
    };

    expect(toActionableError({ actionable })).toBe(actionable);
  });

  it("把缺 Key、鉴权和超时映射成稳定错误码", () => {
    expect(toActionableError(new Error("缺少 API Key")).code).toBe(
      "PROVIDER_NOT_CONFIGURED",
    );
    expect(toActionableError(new Error("401 Unauthorized")).code).toBe(
      "PROVIDER_AUTH_FAILED",
    );
    expect(
      toActionableError(new Error("执行超时"), { dispatchId: "dispatch-1" }).code,
    ).toBe("EXECUTION_TIMEOUT");
  });

  it("超时错误带可重试动作，没有派活 ID 时不给重试", () => {
    const withId = toActionableError(new Error("timed out"), {
      dispatchId: "dispatch-1",
    });
    expect(withId.retryable).toBe(true);
    expect(withId.actions.some((action) => action.kind === "retry-dispatch")).toBe(
      true,
    );

    const withoutId = toActionableError(new Error("timed out"));
    expect(withoutId.retryable).toBe(false);
    expect(
      withoutId.actions.some((action) => action.kind === "retry-dispatch"),
    ).toBe(false);
  });

  it("纯文本渲染包含错误码、原因与下一步", () => {
    const text = formatActionableError(
      toActionableError(new Error("缺少 API Key")),
    );

    expect(text).toContain("PROVIDER_NOT_CONFIGURED");
    expect(text).toContain("下一步");
    expect(text).toContain("设置中心");
  });

  it("识别登录类文本", () => {
    expect(isAuthErrorText("doubao login required")).toBe(true);
    expect(isAuthErrorText("请先登录")).toBe(true);
    expect(isAuthErrorText("command not found")).toBe(false);
  });
});
