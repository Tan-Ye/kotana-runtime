import { describe, expect, it } from "vitest";
import {
  detectDesktopCapability,
  formatCapabilityTable,
  inferCapability,
  selectCapabilityExecutor,
  type CapabilityCandidate,
} from "../../src/message/capability-routing.js";

function candidate(
  id: string,
  overrides: Partial<CapabilityCandidate> = {},
): CapabilityCandidate {
  return {
    id,
    name: id,
    kind: "cli",
    available: true,
    invokable: true,
    ...overrides,
  };
}

describe("detectDesktopCapability", () => {
  it("识别在 QQ/微信里发消息", () => {
    expect(detectDesktopCapability("在QQ里给张三发送消息")).toBe("im.send");
    expect(detectDesktopCapability("给李四发一条微信")).toBe("im.send");
  });

  it("识别桌面客户端登录请求为 desktop.gui，但不误伤开发任务", () => {
    expect(detectDesktopCapability("登录 QQ 号 3908296207")).toBe("desktop.gui");
    expect(detectDesktopCapability("登录微信客户端")).toBe("desktop.gui");
    expect(detectDesktopCapability("QQ 客户端登录一下")).toBe("desktop.gui");
    expect(detectDesktopCapability("修复登录页")).toBeUndefined();
    expect(
      inferCapability("修复登录页", {
        taskType: { id: "coding", name: "编码实现" },
      }).capability,
    ).toBe("code.dev");
  });

  it("识别界面点击、输入与窗口操作", () => {
    expect(detectDesktopCapability("点击保存按钮")).toBe("desktop.gui");
    expect(detectDesktopCapability("在输入框里填入订单号")).toBe("desktop.gui");
    expect(detectDesktopCapability("看看当前窗口里的内容")).toBe("desktop.gui");
  });

  it("普通启动软件不算桌面操作", () => {
    expect(detectDesktopCapability("打开计算器")).toBeUndefined();
  });

  it("代码或文档任务里的界面词不误判为桌面操作", () => {
    expect(detectDesktopCapability("修复截图功能")).toBeUndefined();
    expect(detectDesktopCapability("写一个发送消息的接口")).toBeUndefined();
    expect(
      inferCapability("修复截图功能", {
        taskType: { id: "coding", name: "编码实现" },
      }).capability,
    ).toBe("code.dev");
  });
});

describe("inferCapability", () => {
  it("桌面能力优先于任务分析", () => {
    expect(
      inferCapability("在QQ里给张三发送消息", {
        taskType: { id: "coding", name: "编码实现" },
      }).capability,
    ).toBe("im.send");
  });

  it("按任务分析类型映射代码与文档能力", () => {
    expect(
      inferCapability("修复登录页", {
        taskType: { id: "coding", name: "编码实现" },
      }).capability,
    ).toBe("code.dev");
    expect(
      inferCapability("写一份产品报告", {
        taskType: { id: "writing", name: "文档写作" },
      }).capability,
    ).toBe("doc.process");
  });

  it("没有任务分析时按关键词兜底", () => {
    expect(inferCapability("修复登录页 bug").capability).toBe("code.dev");
    expect(inferCapability("写一份产品报告").capability).toBe("doc.process");
    expect(inferCapability("整理一下桌面").capability).toBe("general");
  });
});

describe("selectCapabilityExecutor", () => {
  it("桌面 GUI 能力暂未内置，无外部执行者声明时明确拒绝", () => {
    const selection = selectCapabilityExecutor(
      { capability: "desktop.gui", reason: "test" },
      [candidate("dsh"), candidate("doubao")],
    );

    expect(selection.kind).toBe("refused");

    if (selection.kind === "refused") {
      expect(selection.reason).toContain("桌面界面操作");
      expect(selection.reason).toContain("不会强行改派给其它执行者");
    }
  });

  it("代码开发优先 dsh", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [candidate("claude"), candidate("dsh")],
    );

    expect(selection.kind).toBe("selected");

    if (selection.kind === "selected") {
      expect(selection.executor.id).toBe("dsh");
    }
  });

  it("dsh 不可用时选择其他声明了代码能力的 agent", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [candidate("dsh", { available: false }), candidate("claude")],
    );

    expect(selection.kind).toBe("selected");

    if (selection.kind === "selected") {
      expect(selection.executor.id).toBe("claude");
    }
  });

  it("文档处理交给豆包", () => {
    const selection = selectCapabilityExecutor(
      { capability: "doc.process", reason: "test" },
      [candidate("dsh"), candidate("doubao")],
    );

    expect(selection.kind).toBe("selected");

    if (selection.kind === "selected") {
      expect(selection.executor.id).toBe("doubao");
    }
  });

  it("豆包未检测到时明确拒绝", () => {
    const selection = selectCapabilityExecutor(
      { capability: "doc.process", reason: "test" },
      [candidate("dsh")],
    );

    expect(selection.kind).toBe("refused");

    if (selection.kind === "refused") {
      expect(selection.reason).toContain("文档处理");
      expect(selection.reason).toContain("豆包");
      expect(selection.reason).toContain("未检测到");
      expect(selection.reason).toContain("不会强行改派给其它执行者");
    }
  });

  it("向第三方发消息不再有执行者，明确拒绝且不回退", () => {
    const selection = selectCapabilityExecutor(
      { capability: "im.send", reason: "test" },
      [candidate("dsh"), candidate("doubao")],
    );

    expect(selection.kind).toBe("refused");

    if (selection.kind === "refused") {
      expect(selection.reason).toContain("发送即时消息");
      expect(selection.reason).toContain("不会强行改派给其它执行者");
    }
  });

  it("没有执行者声明能力时明确拒绝", () => {
    const selection = selectCapabilityExecutor(
      { capability: "research", reason: "test" },
      [candidate("dsh")],
    );

    expect(selection.kind).toBe("refused");

    if (selection.kind === "refused") {
      expect(selection.reason).toContain("研究分析");
      expect(selection.reason).toContain("不会强行改派给其它执行者");
    }
  });

  it("连 dsh 都不可用时也不回退硬试", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [candidate("dsh", { connection: { status: "failed" } })],
    );

    expect(selection.kind).toBe("refused");
  });

  it("首选未登录时切到同类可用执行者并记录原因", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [
        candidate("dsh", { health: { state: "needs-login", healthy: false } }),
        candidate("claude"),
      ],
    );

    expect(selection.kind).toBe("selected");

    if (selection.kind === "selected") {
      expect(selection.executor.id).toBe("claude");
      expect(selection.preferred?.id).toBe("dsh");
      expect(selection.fallbackReason).toContain("dsh");
      expect(selection.fallbackReason).toContain("已安装未登录");
      expect(selection.fallbackReason).toContain("Claude Code");
    }
  });

  it("首选版本不兼容时降级，而不是当成未安装", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [
        candidate("dsh", {
          health: { state: "version-incompatible", healthy: false },
        }),
        candidate("claude"),
      ],
    );

    expect(selection.kind).toBe("selected");

    if (selection.kind === "selected") {
      expect(selection.executor.id).toBe("claude");
      expect(selection.fallbackReason).toContain("版本不兼容");
    }
  });

  it("全部执行者不健康时拒绝，并说明具体状态", () => {
    const selection = selectCapabilityExecutor(
      { capability: "code.dev", reason: "test" },
      [
        candidate("dsh", { health: { state: "needs-login", healthy: false } }),
        candidate("claude", {
          health: { state: "version-incompatible", healthy: false },
        }),
      ],
    );

    expect(selection.kind).toBe("refused");

    if (selection.kind === "refused") {
      expect(selection.reason).toContain("已安装未登录");
      expect(selection.reason).toContain("版本不兼容");
      expect(selection.reason).toContain("执行者页");
    }
  });
});

describe("formatCapabilityTable", () => {
  it("展示每个执行者的专职能力与当前状态", () => {
    const table = formatCapabilityTable([
      candidate("dsh"),
      candidate("claude", { invokable: false }),
    ]);

    expect(table).toContain("## 能力分工");
    expect(table).toContain("Kotana 自己做");
    expect(table).toContain("dsh");
    expect(table).toContain("代码开发");
    expect(table).toContain("豆包");
    expect(table).toContain("未检测到");
    expect(table).toContain("不会强行改派");
  });
});
