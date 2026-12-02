import { describe, expect, it } from "vitest";
import {
  buildToolCatalogSection,
  selectDispatchAgent,
} from "../../src/application/dispatch-planner.js";
import type { DispatchAgentCandidate } from "../../src/application/dispatch-planner.js";

function agent(
  id: string,
  overrides: Partial<DispatchAgentCandidate> = {},
): DispatchAgentCandidate {
  return {
    id,
    name: id,
    kind: "cli",
    available: true,
    invokable: true,
    ...overrides,
  };
}

describe("selectDispatchAgent", () => {
  it("优先选择岗位完全匹配的可调用 agent", () => {
    const selection = selectDispatchAgent(
      [agent("dsh"), agent("claude", { name: "Claude Code" })],
      { claude: { title: "执行工程师" } },
      "执行工程师",
    );

    expect(selection.reason).toBe("role-match");
    expect(selection.agent?.id).toBe("claude");
    expect(selection.role).toBe("执行工程师");
  });

  it("没有岗位匹配时回退 dsh", () => {
    const selection = selectDispatchAgent(
      [agent("claude"), agent("dsh")],
      { claude: { title: "文档写作" } },
      "执行工程师",
    );

    expect(selection.reason).toBe("fallback-dsh");
    expect(selection.agent?.id).toBe("dsh");
  });

  it("没有 dsh 时回退第一个可调用 agent", () => {
    const selection = selectDispatchAgent(
      [agent("claude"), agent("antigravity")],
      {},
      "执行工程师",
    );

    expect(selection.reason).toBe("fallback-first");
    expect(selection.agent?.id).toBe("claude");
  });

  it("排除未安装、非 CLI、不可真实调用与连接失败的条目", () => {
    const selection = selectDispatchAgent(
      [
        agent("claude", { available: false }),
        agent("gemini-desktop", { kind: "app" }),
        agent("trae-cn", { invokable: false }),
        agent("antigravity", {
          connection: { status: "failed" },
        }),
      ],
      {
        "trae-cn": { title: "执行工程师" },
        antigravity: { title: "执行工程师" },
      },
      "执行工程师",
    );

    expect(selection.reason).toBe("none");
    expect(selection.agent).toBeUndefined();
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
    expect(section).toContain("暂无替代方案");
  });
});
