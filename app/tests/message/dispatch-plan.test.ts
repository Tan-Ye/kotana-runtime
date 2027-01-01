import { describe, expect, it } from "vitest";
import { planDispatch } from "../../src/message/dispatch-planner.js";

describe("planDispatch", () => {
  it("把「打开谷歌浏览器」识别为直接动作", () => {
    const plan = planDispatch("打开谷歌浏览器");

    expect(plan.kind).toBe("direct-action");

    if (plan.kind === "direct-action") {
      expect(plan.action).toEqual({
        action: "browser.open",
        target: "chrome",
        risk: "low",
      });
      expect(plan.target).toBe("chrome");
    }
  });

  it("把「打开 Edge」识别为直接动作", () => {
    const plan = planDispatch("打开 Edge");

    expect(plan.kind).toBe("direct-action");

    if (plan.kind === "direct-action") {
      expect(plan.action).toEqual({
        action: "browser.open",
        target: "edge",
        risk: "low",
      });
    }
  });

  it("把「打开 URL」识别为默认浏览器动作", () => {
    const plan = planDispatch("打开 https://example.com");

    expect(plan.kind).toBe("direct-action");

    if (plan.kind === "direct-action") {
      expect(plan.action).toEqual({
        action: "browser.open",
        target: "default",
        url: "https://example.com",
        risk: "low",
      });
    }
  });

  it("裸域名补上 https 协议", () => {
    const plan = planDispatch("打开 example.com/docs");

    expect(plan.kind).toBe("direct-action");

    if (plan.kind === "direct-action") {
      expect(plan.action).toMatchObject({
        action: "browser.open",
        url: "https://example.com/docs",
      });
    }
  });

  it("带界面操作的打开指令落入 agent-job 交由能力路由判定", () => {
    const plan = planDispatch("打开 Chrome 并截图保存");

    expect(plan.kind).toBe("agent-job");
  });

  it("裸的「打开红果」识别为具名软件启动，而不是 agent 工单", () => {
    const plan = planDispatch("打开红果");

    expect(plan.kind).toBe("app-launch");

    if (plan.kind === "app-launch") {
      expect(plan.target).toBe("红果");
    }
  });

  it("文件、目录与终端类目标不按软件启动处理", () => {
    expect(planDispatch("打开项目目录").kind).toBe("agent-job");
    expect(planDispatch("打开配置文件").kind).toBe("agent-job");
    expect(planDispatch("打开终端").kind).toBe("agent-job");
  });

  it("普通任务按风险分级", () => {
    expect(planDispatch("修复登录页").kind).toBe("agent-job");
  });

  it("删除类动作默认拦截，传入 approvedRiskCategories 后放行", () => {
    const plan = planDispatch("删除临时目录");

    expect(plan.kind).toBe("blocked");

    if (plan.kind === "blocked") {
      expect(plan.decision.category).toBe("delete");
      expect(plan.decision.action).toBe("require_approval");
    }

    const approved = planDispatch("删除临时目录", {
      approvedRiskCategories: ["delete"],
    });
    expect(approved.kind).toBe("agent-job");
  });
});
