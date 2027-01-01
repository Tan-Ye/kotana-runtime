import { describe, expect, it } from "vitest";
import {
  buildToolCatalogSection,
  planDispatch,
} from "../../src/message/dispatch-planner.js";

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

  it("向第三方发消息直接阻断", () => {
    const plan = planDispatch("在QQ里给张三发送消息");

    expect(plan.kind).toBe("blocked");

    if (plan.kind === "blocked") {
      expect(plan.decision.category).toBe("third-party-message");
    }
  });

  it("点击、输入等界面操作落入 agent-job 交由能力路由判定", () => {
    const plan = planDispatch("点击窗口里的保存按钮");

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

  it("删除类动作默认拦截；传入 approvedRiskCategories 后放行并标高风险", () => {
    const plan = planDispatch("删除临时目录");

    expect(plan.kind).toBe("blocked");

    if (plan.kind === "blocked") {
      expect(plan.decision.category).toBe("delete");
      expect(plan.decision.action).toBe("require_approval");
    }

    const approved = planDispatch("删除临时目录", {
      approvedRiskCategories: ["delete"],
    });
    expect(approved).toEqual({
      kind: "agent-job",
      prompt: "删除临时目录",
      risk: "high",
    });
  });

  it("系统文件与系统核心设置即使传入 approvedRiskCategories 也绝不放行", () => {
    const sysFile = planDispatch("删除 C:\\Windows\\System32\\cmd.exe", {
      approvedRiskCategories: ["system-files", "delete"],
    });
    expect(sysFile.kind).toBe("blocked");
    if (sysFile.kind === "blocked") {
      expect(sysFile.decision.category).toBe("system-files");
      expect(sysFile.decision.action).toBe("hard_block");
    }

    const sysSetting = planDispatch("修改系统注册表", {
      approvedRiskCategories: ["system-settings"],
    });
    expect(sysSetting.kind).toBe("blocked");
    if (sysSetting.kind === "blocked") {
      expect(sysSetting.decision.category).toBe("system-settings");
      expect(sysSetting.decision.action).toBe("hard_block");
    }
  });

  it("已审批 third-party-message 时放行 im.send 兜底拦截", () => {
    const approved = planDispatch("在QQ里给张三发送消息", {
      approvedRiskCategories: ["third-party-message"],
    });
    expect(approved).toEqual({
      kind: "agent-job",
      prompt: "在QQ里给张三发送消息",
      risk: "high",
    });
  });
});

describe("buildToolCatalogSection", () => {
  it("列出可用工具、调用方式与未安装工具的替代方案", () => {
    const section = buildToolCatalogSection({
      items: [
        {
          name: "Git",
          available: true,
          callable: true,
          capabilities: ["版本控制"],
          tasks: ["查看改动"],
          methods: ["git status"],
          alternatives: [],
        },
        {
          name: "FFmpeg",
          available: false,
          callable: false,
          capabilities: ["音视频转码"],
          tasks: ["批量转码"],
          methods: ["ffmpeg -i in.mp4 out.mp4"],
          alternatives: ["安装 FFmpeg 并加入 PATH"],
        },
        {
          name: "Steam",
          available: true,
          callable: false,
          capabilities: ["启动游戏"],
          tasks: ["启动指定游戏"],
          methods: ["start steam://open/library"],
          alternatives: ["PowerShell + UIAutomation"],
        },
      ],
    });

    expect(section).toContain("## 可调用工具");
    expect(section).toContain(
      "- Git；软件功能：版本控制；可执行任务：查看改动；调用：git status",
    );
    expect(section).toContain("## 不可调用：已安装但仅 GUI");
    expect(section).toContain(
      "- Steam；软件功能：启动游戏；可执行任务：启动指定游戏；启动：start steam://open/library",
    );
    expect(section).toContain("## 不可调用：未安装工具与替代方案");
    expect(section).toContain(
      "- FFmpeg（软件功能：音视频转码）；可执行任务：批量转码：安装 FFmpeg 并加入 PATH",
    );
    expect(section).not.toContain("ffmpeg -i in.mp4 out.mp4");
  });

  it("没有可用工具时也给出明确说明", () => {
    const section = buildToolCatalogSection({
      items: [
        {
          name: "FFmpeg",
          available: false,
          callable: false,
          capabilities: ["转码"],
          tasks: ["转换视频"],
          methods: [],
          alternatives: [],
        },
      ],
    });

    expect(section).toContain("暂未检测到可调用软件");
    expect(section).toContain("没有更合适的替代方案");
  });
});
