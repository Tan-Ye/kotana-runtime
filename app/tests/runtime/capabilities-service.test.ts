import { describe, expect, it } from "vitest";
import { CapabilitiesService } from "../../src/runtime/capabilities-service.js";
import { detectExplicitTaskIntent } from "../../src/message/message-intent.js";
import type {
  AgentCardView,
  AgentsStatusView,
} from "../../src/runtime/agents-service.js";
import type { SoftwareScanItem, SoftwareScanResult } from "../../src/adapters/software/software-scanner.js";

/** 构造一张 agent 卡片；状态与 Agents 页共用同一套字段。 */
function card(
  id: string,
  status: AgentCardView["status"],
  overrides: Partial<AgentCardView> = {},
): AgentCardView {
  return {
    id,
    name: id,
    builtin: false,
    status,
    capabilities: [],
    loginHint: "按提示登录",
    invokable: true,
    ...overrides,
  };
}

/** 构造一份 agent 扫描结果。 */
function agentsStatus(items: readonly AgentCardView[]): AgentsStatusView {
  return {
    schemaVersion: 1,
    scannedAt: "2026-12-05T00:00:00.000Z",
    privateToolsDir: "D:/kotana/tools/agents",
    items,
  };
}

/** 构造一条软件扫描条目。 */
function softwareItem(
  overrides: Partial<SoftwareScanItem> & Pick<SoftwareScanItem, "id" | "name">,
): SoftwareScanItem {
  return {
    kind: "app",
    available: true,
    callable: true,
    capabilities: ["计算"],
    tasks: ["打开计算器"],
    methods: ["app.launch"],
    alternatives: [],
    ...overrides,
  };
}

/** 构造一份软件扫描结果。 */
function softwareResult(items: readonly SoftwareScanItem[]): SoftwareScanResult {
  return {
    schemaVersion: 1,
    scannedAt: "2026-12-05T00:00:00.000Z",
    platform: "win32",
    items,
  };
}

/** 计算器：可启动，带 launch 动作与路径。 */
const calculator = softwareItem({
  id: "calculator",
  name: "计算器",
  path: "C:/Windows/System32/calc.exe",
  actions: [{ id: "launch", executor: "windows-shell", risk: "low" }],
});

/** 一个带卡片的服务。 */
function service(options: {
  readonly items: readonly AgentCardView[];
  readonly software?: readonly SoftwareScanItem[] | Error;
}): CapabilitiesService {
  return new CapabilitiesService({
    agents: { list: async () => agentsStatus(options.items) },
    roles: {
      list: async () => ({
        dsh: { title: "执行工程师", updatedAt: "2026-12-05T00:00:00.000Z" },
      }),
    },
    software: {
      scan: async () => {
        if (options.software instanceof Error) {
          throw options.software;
        }
        return softwareResult(options.software ?? []);
      },
    },
    now: () => "2026-12-05T00:00:00.000Z",
  });
}

describe("CapabilitiesService", () => {
  it("执行者能力与能力表一致，状态来自 agent 扫描", async () => {
    const capabilities = await service({
      items: [
        card("dsh", "available"),
        card("claude", "missing"),
        card("antigravity", "error"),
        card("doubao", "needs_login"),
      ],
      software: [calculator],
    }).get();

    expect(capabilities.self.name).toBe("Kotana 自己做");
    expect(capabilities.self.capabilities.map((item) => item.capability)).toEqual([
      "app.launch",
      "browser.open",
      "desktop.gui",
    ]);
    expect(capabilities.executors.map((item) => item.id)).toEqual([
      "dsh",
      "claude",
      "antigravity",
      "doubao",
    ]);
    expect(
      capabilities.executors.find((item) => item.id === "dsh")?.capabilities.map(
        (item) => item.label,
      ),
    ).toEqual(["代码开发", "运维部署", "通用执行"]);
    expect(
      capabilities.executors.find((item) => item.id === "doubao")?.statusLabel,
    ).toBe("已安装未登录");
    expect(
      capabilities.executors.find((item) => item.id === "claude")?.statusLabel,
    ).toBe("未安装");
    expect(
      capabilities.executors.find((item) => item.id === "antigravity")?.statusLabel,
    ).toBe("异常");
  });

  it("桌面能力依赖 agent-desktop，未安装时逐项标注而不是说成可用", async () => {
    const missing = await service({
      items: [card("dsh", "available")],
      software: [calculator],
    }).get();
    const installed = await service({
      items: [card("dsh", "available"), card("agent-desktop", "available")],
      software: [calculator],
    }).get();

    expect(
      missing.self.capabilities.find((item) => item.capability === "desktop.gui"),
    ).toMatchObject({ available: false, fix: { agentId: "agent-desktop" } });
    expect(
      missing.self.capabilities.find((item) => item.capability === "app.launch"),
    ).toMatchObject({ available: true });
    expect(
      installed.self.capabilities.find((item) => item.capability === "desktop.gui"),
    ).toMatchObject({ available: true });
  });

  it("规则从能力表生成代码交给 dsh、文档交给豆包", async () => {
    const capabilities = await service({
      items: [card("dsh", "available"), card("doubao", "available")],
      software: [calculator],
    }).get();

    expect(
      capabilities.rules.find((rule) => rule.capability === "code.dev"),
    ).toMatchObject({ executorId: "dsh", executorName: "dsh (DeepSeek Harness)" });
    expect(
      capabilities.rules.find((rule) => rule.capability === "doc.process"),
    ).toMatchObject({ executorId: "doubao" });
    expect(capabilities.rules[0]?.text).toContain("Kotana 自己做");
  });

  it("只把当前可启动的软件放进可用示例", async () => {
    const capabilities = await service({
      items: [card("dsh", "available"), card("doubao", "available")],
      software: [calculator],
    }).get();

    const appExample = capabilities.examples.find(
      (item) => item.capability === "app.launch",
    );

    expect(appExample).toMatchObject({
      text: "打开计算器",
      available: true,
      executorId: "kotana",
    });
    expect(capabilities.software).toEqual({ scanned: true, callableCount: 1 });
  });

  it("默认场景只保留真实可用的能力，并给出推荐与预计耗时", async () => {
    const capabilities = await service({
      items: [
        card("dsh", "available"),
        card("doubao", "needs_login"),
        card("claude", "missing"),
      ],
      software: [calculator],
    }).get();

    expect(capabilities.scenarios[0]).toMatchObject({
      capability: "app.launch",
      prompt: "打开计算器",
      executorId: "kotana",
      recommended: true,
      etaLabel: "通常几秒内",
    });
    expect(
      capabilities.scenarios.some((item) => item.capability === "code.dev"),
    ).toBe(true);
    // 豆包未登录：文档能力不能出现在第一次成功场景里。
    expect(
      capabilities.scenarios.some((item) => item.capability === "doc.process"),
    ).toBe(false);
    // 聊天兜底始终可用，但不能抢占推荐位。
    expect(capabilities.scenarios[capabilities.scenarios.length - 1]).toMatchObject({
      id: "chat.intro",
      recommended: false,
    });
  });

  it("没有可派活能力时保留 Kotana 自己做与聊天兜底", async () => {
    const capabilities = await service({
      items: [card("dsh", "missing"), card("doubao", "needs_login")],
      software: [],
    }).get();

    expect(capabilities.scenarios).toEqual([
      expect.objectContaining({
        capability: "browser.open",
        executorId: "kotana",
        recommended: true,
      }),
      expect.objectContaining({
        id: "chat.intro",
        recommended: false,
        executorId: "kotana",
      }),
    ]);
  });

  it("示例使用普通话术，不再要求带 /task，且会被判为任务", async () => {
    const capabilities = await service({
      items: [card("dsh", "available"), card("doubao", "available")],
      software: [calculator],
    }).get();

    expect(capabilities.examples.length).toBeGreaterThan(0);

    for (const example of capabilities.examples) {
      expect(example.text.startsWith("/task")).toBe(false);
      expect(detectExplicitTaskIntent(example.text)?.kind).toBe("task");
    }
  });

  it("没有可启动软件时不提供打开软件示例", async () => {
    const capabilities = await service({
      items: [card("dsh", "available")],
      software: [
        softwareItem({
          id: "calculator",
          name: "计算器",
          callable: false,
          actions: [{ id: "launch", executor: "windows-shell", risk: "low" }],
        }),
      ],
    }).get();

    expect(
      capabilities.examples.some((item) => item.capability === "app.launch"),
    ).toBe(false);
  });

  it("软件扫描失败仍返回 agent 能力，并标记软件未扫描", async () => {
    const capabilities = await service({
      items: [card("dsh", "available")],
      software: new Error("software-scanner 不可用"),
    }).get();

    expect(capabilities.software.scanned).toBe(false);
    expect(capabilities.software.error).toContain("software-scanner");
    expect(
      capabilities.examples.some((item) => item.capability === "code.dev"),
    ).toBe(true);
    expect(
      capabilities.examples.some((item) => item.capability === "app.launch"),
    ).toBe(false);
  });

  it("豆包未登录时文档示例不可用，并指向 Agents 页修复", async () => {
    const capabilities = await service({
      items: [card("dsh", "available"), card("doubao", "needs_login")],
      software: [calculator],
    }).get();

    const docExample = capabilities.examples.find(
      (item) => item.capability === "doc.process",
    );

    expect(docExample).toMatchObject({
      available: false,
      statusLabel: "已安装未登录",
      fix: { view: "agents", agentId: "doubao" },
    });
    expect(docExample?.fix?.label).toContain("登录");
  });

  it("优先执行者不可用时改由可真实调用的 agent 接单", async () => {
    const capabilities = await service({
      items: [
        card("dsh", "missing"),
        card("claude", "available", { invokable: true }),
      ],
      software: [calculator],
    }).get();

    const codeExample = capabilities.examples.find(
      (item) => item.capability === "code.dev",
    );

    expect(codeExample).toMatchObject({ available: true, executorId: "claude" });
    expect(codeExample?.reason).toContain("当前由 Claude Code 接单");
  });

  it("已安装但不可真实调用的 agent 不被描述成可用", async () => {
    const capabilities = await service({
      items: [card("dsh", "available", { invokable: false })],
      software: [calculator],
    }).get();

    expect(
      capabilities.executors.find((item) => item.id === "dsh")?.status,
    ).toBe("not_invokable");
    expect(
      capabilities.examples.find((item) => item.capability === "code.dev")
        ?.available,
    ).toBe(false);
  });

  it("可用示例只指向当前真实可用的执行者", async () => {
    const capabilities = await service({
      items: [
        card("dsh", "available"),
        card("claude", "missing"),
        card("doubao", "needs_login"),
      ],
      software: [calculator],
    }).get();

    for (const example of capabilities.examples.filter((item) => item.available)) {
      if (example.executorId === "kotana") continue;

      expect(
        capabilities.executors.find((item) => item.id === example.executorId)
          ?.status,
      ).toBe("available");
    }
  });
});
