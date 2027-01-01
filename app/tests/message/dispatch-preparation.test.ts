import { describe, expect, it } from "vitest";
import { parseToolsOptions } from "../../src/cli/format.js";
import {
  prepareDispatch,
  type DispatchPreparationRuntime,
} from "../../src/message/dispatch-preparation.js";

function runtime(
  overrides: Partial<DispatchPreparationRuntime> = {},
): DispatchPreparationRuntime {
  return {
    taskAnalyzer: {
      analyze: async () => ({ suggestedRole: "执行工程师" }),
    },
    agentScanner: {
      scan: async () => ({
        items: [
          {
            id: "dsh",
            name: "dsh",
            kind: "cli",
            available: true,
            invokable: true,
          },
          {
            id: "claude",
            name: "Claude Code",
            kind: "cli",
            available: true,
            invokable: true,
          },
        ],
      }),
    },
    agentRoleStore: {
      list: async () => ({ claude: { title: "执行工程师" } }),
    },
    softwareScanner: {
      scan: async () => ({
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
            capabilities: ["转码"],
            tasks: ["转换视频"],
            methods: [],
            alternatives: ["安装 FFmpeg"],
          },
        ],
      }),
    },
    ...overrides,
  };
}

describe("parseToolsOptions", () => {
  it("无参数时只展示可调用软件", () => {
    expect(parseToolsOptions("/tools")).toEqual({
      includeUncallable: false,
      includeAll: false,
    });
  });

  it("解析逗号分隔的追加扫描盘", () => {
    expect(parseToolsOptions("/tools --drives C,D")).toEqual({
      includeUncallable: false,
      includeAll: false,
      drives: ["C", "D"],
    });
  });

  it("解析不可调用与全量开关", () => {
    expect(parseToolsOptions("/tools --include-uncallable")).toEqual({
      includeUncallable: true,
      includeAll: false,
    });
    expect(parseToolsOptions("/tools --all")).toEqual({
      includeUncallable: true,
      includeAll: true,
    });
    expect(parseToolsOptions("/tools --all --drives C,D")).toEqual({
      includeUncallable: true,
      includeAll: true,
      drives: ["C", "D"],
    });
  });

  it("用法错误时返回 null", () => {
    expect(parseToolsOptions("/tools --drives")).toBeNull();
    expect(parseToolsOptions("/tools foo")).toBeNull();
  });
});

describe("prepareDispatch", () => {
  it("代码开发按能力交给 dsh，并生成本机工具清单", async () => {
    const preparation = await prepareDispatch(runtime(), "修复登录页 bug");

    expect(preparation.kind).toBe("agent");

    if (preparation.kind !== "agent") {
      return;
    }

    expect(preparation.capability).toBe("code.dev");
    expect(preparation.capabilityLabel).toBe("代码开发");
    expect(preparation.agentId).toBe("dsh");
    expect(preparation.agentName).toBe("dsh");
    expect(preparation.agentRole).toBeUndefined();
    expect(preparation.toolCatalog).toContain(
      "Git；软件功能：版本控制；可执行任务：查看改动；调用：git status",
    );
    expect(preparation.toolCatalog).toContain(
      "FFmpeg（软件功能：转码）；可执行任务：转换视频：安装 FFmpeg",
    );
  });

  it("桌面 GUI 任务在没有具备该能力的执行者时明确拒绝", async () => {
    await expect(
      prepareDispatch(runtime(), "点击保存按钮"),
    ).rejects.toThrow(/桌面界面操作.*不会强行改派/u);
  });

  it("发消息任务未审批时拦截并提示审批；已审批仍按真实能力检查", async () => {
    await expect(
      prepareDispatch(runtime(), "在QQ里给张三发送消息"),
    ).rejects.toThrow(/需要你审批后才会执行：对外发送消息/u);

    await expect(
      prepareDispatch(runtime(), "在QQ里给张三发送消息", () => undefined, {
        approvedRiskCategories: ["third-party-message"],
      }),
    ).rejects.toThrow(/发送即时消息.*不会强行改派/u);

    await expect(
      prepareDispatch(
        runtime(),
        "删除 C:\\Windows\\System32\\cmd.exe",
        () => undefined,
        { approvedRiskCategories: ["system-files", "delete"] },
      ),
    ).rejects.toThrow(/这个操作我不会代做：删除或修改系统文件与系统目录/u);
  });

  it("文档任务没有可调用执行者时明确拒绝并说明豆包未检测到", async () => {
    await expect(
      prepareDispatch(runtime(), "写一份产品报告"),
    ).rejects.toThrow(/文档处理.*豆包.*未检测到.*不会强行改派/u);
  });

  it("文档任务交给豆包", async () => {
    const preparation = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
              },
              {
                id: "doubao",
                name: "豆包",
                kind: "cli",
                available: true,
                invokable: true,
                connection: { status: "ok" },
              },
            ],
          }),
        },
      }),
      "写一份产品报告",
    );

    expect(preparation.kind).toBe("agent");

    if (preparation.kind !== "agent") {
      return;
    }

    expect(preparation.capability).toBe("doc.process");
    expect(preparation.agentId).toBe("doubao");
    expect(preparation.agentName).toBe("豆包");
  });

  it("软件检测失败不阻断派活，并把失败写进工单", async () => {
    const preparation = await prepareDispatch(
      runtime({
        softwareScanner: {
          scan: async () => {
            throw new Error("软件工具入口不可用");
          },
        },
      }),
      "修复登录页 bug",
    );

    expect(preparation.kind).toBe("agent");

    if (preparation.kind !== "agent") {
      return;
    }

    expect(preparation.agentId).toBe("dsh");
    expect(preparation.toolCatalog).toContain("工具检测失败");
    expect(preparation.toolCatalog).toContain("软件工具入口不可用");
  });

  it("没有可真实调用的代码执行者时明确报错", async () => {
    await expect(
      prepareDispatch(
        runtime({
          agentScanner: {
            scan: async () => ({
              items: [
                {
                  id: "trae-cn",
                  name: "TRAE CN",
                  kind: "cli",
                  available: true,
                  invokable: false,
                },
              ],
            }),
          },
        }),
        "修复登录页 bug",
      ),
    ).rejects.toThrow(/代码开发.*不会强行改派/u);
  });

  it("健康巡检显示首选未登录时自动切到同类执行者并记录原因", async () => {
    const preparation = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({ items: [] }),
          health: async () => ({
            checkedAt: "2026-12-08T08:00:00.000Z",
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
                health: { state: "needs-login", healthy: false },
              },
              {
                id: "claude",
                name: "Claude Code",
                kind: "cli",
                available: true,
                invokable: true,
                health: { state: "healthy", healthy: true },
              },
            ],
          }),
        },
      }),
      "修复登录页 bug",
    );

    expect(preparation.kind).toBe("agent");

    if (preparation.kind !== "agent") {
      return;
    }

    expect(preparation.agentId).toBe("claude");
    expect(preparation.preferredAgentId).toBe("dsh");
    expect(preparation.fallbackReason).toBe(
      "首选 dsh (DeepSeek Harness) 已安装未登录，已切换到 Claude Code。",
    );
  });

  it("健康巡检失败时回退扫描，不把失败当成能力不存在", async () => {
    const notes: string[] = [];
    const preparation = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
              },
            ],
          }),
          health: async () => {
            throw new Error("巡检进程超时");
          },
        },
      }),
      "修复登录页 bug",
      (text) => notes.push(text),
    );

    expect(preparation.kind).toBe("agent");

    if (preparation.kind === "agent") {
      expect(preparation.agentId).toBe("dsh");
    }

    expect(notes.join("")).toContain("健康巡检失败");
  });

  it("全部执行者不健康时拒绝，并给出可行动作", async () => {
    const error = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({ items: [] }),
          health: async () => ({
            checkedAt: "2026-12-08T08:00:00.000Z",
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
                health: { state: "needs-login", healthy: false },
              },
              {
                id: "claude",
                name: "Claude Code",
                kind: "cli",
                available: true,
                invokable: true,
                version: "0.9.0",
                health: { state: "version-incompatible", healthy: false },
              },
            ],
          }),
        },
      }),
      "修复登录页 bug",
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("已安装未登录");
    expect((error as Error).message).toContain("版本不兼容");
    expect((error as { actionable?: { code?: string } }).actionable?.code).toBe(
      "AGENT_NEEDS_LOGIN",
    );
  });

  it("已安装但探测失败时不误报成未安装", async () => {
    const error = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({ items: [] }),
          health: async () => ({
            checkedAt: "2026-12-08T08:00:00.000Z",
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
                health: { state: "error", healthy: false },
              },
            ],
          }),
        },
      }),
      "修复登录页 bug",
    ).catch((cause: unknown) => cause);

    expect((error as Error).message).toContain("探测失败");
    expect((error as { actionable?: { code?: string } }).actionable?.code).toBe(
      "NO_CAPABLE_EXECUTOR",
    );
  });

  it("版本不兼容时给出升级动作", async () => {
    const error = await prepareDispatch(
      runtime({
        agentScanner: {
          scan: async () => ({ items: [] }),
          health: async () => ({
            checkedAt: "2026-12-08T08:00:00.000Z",
            items: [
              {
                id: "dsh",
                name: "dsh",
                kind: "cli",
                available: true,
                invokable: true,
                version: "0.0.9",
                health: { state: "version-incompatible", healthy: false },
              },
            ],
          }),
        },
      }),
      "修复登录页 bug",
    ).catch((cause: unknown) => cause);

    expect((error as { actionable?: { code?: string } }).actionable?.code).toBe(
      "AGENT_VERSION_INCOMPATIBLE",
    );
  });
});
