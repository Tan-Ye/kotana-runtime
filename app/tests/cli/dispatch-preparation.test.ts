import { describe, expect, it } from "vitest";
import { parseToolsOptions, prepareDispatch } from "../../src/cli/main.js";
import type { DispatchPreparationRuntime } from "../../src/cli/main.js";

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
  it("按建议岗位选择 agent，并生成本机工具清单", async () => {
    const preparation = await prepareDispatch(runtime(), "修复登录页 bug");

    expect(preparation.agentId).toBe("claude");
    expect(preparation.agentName).toBe("Claude Code");
    expect(preparation.agentRole).toBe("执行工程师");
    expect(preparation.toolCatalog).toContain(
      "Git；软件功能：版本控制；可执行任务：查看改动；调用：git status",
    );
    expect(preparation.toolCatalog).toContain(
      "FFmpeg（软件功能：转码）；可执行任务：转换视频：安装 FFmpeg",
    );
  });

  it("没有岗位匹配时回退 dsh，且不冒用不匹配的岗位", async () => {
    const preparation = await prepareDispatch(
      runtime({
        agentRoleStore: { list: async () => ({ dsh: { title: "文档写作" } }) },
      }),
      "修复登录页 bug",
    );

    expect(preparation.agentId).toBe("dsh");
    expect(preparation.agentRole).toBeUndefined();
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

    expect(preparation.agentId).toBe("claude");
    expect(preparation.toolCatalog).toContain("工具检测失败");
    expect(preparation.toolCatalog).toContain("软件工具入口不可用");
  });

  it("没有可真实调用的 agent 时明确报错", async () => {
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
    ).rejects.toThrow("没有可真实调用的 agent");
  });
});
