import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AgentHealthItem,
  AgentHealthResult,
  AgentInvokeResult,
  AgentScanItem,
  AgentScanResult,
} from "../../src/adapters/agents/agent-scanner.js";
import {
  AgentsService,
  type AgentScanPort,
} from "../../src/runtime/agents-service.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建一个隔离的临时目录。 */
async function tempDir(label: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `kotana-agents-${label}-`));
  temporaryDirectories.push(directory);
  return directory;
}

/** 构造一条扫描结果。 */
function scanItem(overrides: Partial<AgentScanItem> & Pick<AgentScanItem, "id">): AgentScanItem {
  const base: AgentScanItem = {
    id: overrides.id,
    name: overrides.id,
    kind: "cli",
    available: false,
    connection: { status: "skipped", reason: "未安装" },
  };

  return { ...base, ...overrides };
}

/** 构造真实调用结果。 */
function invokeResult(id: string, ok: boolean, text = "ok"): AgentInvokeResult {
  return {
    schemaVersion: 1,
    invokedAt: "2026-12-02T00:00:00.000Z",
    id,
    name: id,
    ok,
    command: id,
    exitCode: ok ? 0 : 1,
    durationMs: 120,
    text,
    ...(ok ? {} : { error: "not logged in" }),
  };
}

/** 可变的假扫描器。 */
class FakeScanner implements AgentScanPort {
  items: AgentScanItem[] = [];
  readonly invoked: string[] = [];
  readonly scanOptions: (readonly string[] | undefined)[] = [];

  async scan(options: { pathPrepend?: readonly string[] } = {}): Promise<AgentScanResult> {
    this.scanOptions.push(options.pathPrepend);
    return {
      schemaVersion: 1,
      scannedAt: "2026-12-02T00:00:00.000Z",
      platform: "win32",
      items: this.items,
    };
  }

  async invoke(id: string): Promise<AgentInvokeResult> {
    this.invoked.push(id);
    return invokeResult(id, true);
  }
}

/** 在 PATH 目录里放一个 npm，满足包管理器探测。 */
async function fakePathWithNpm(): Promise<{ PATH: string }> {
  const directory = await tempDir("bin");
  await writeFile(join(directory, "npm.cmd"), "@echo off\r\n");
  return { PATH: directory };
}

describe("AgentsService", () => {
  it("复用扫描结果并映射卡片状态", async () => {
    const dataDir = await tempDir("data");
    const installDir = await tempDir("install");
    const desktopDir = await tempDir("desktop");
    const desktopExe = join(desktopDir, "agent-desktop-win32-x64.exe");
    await writeFile(desktopExe, "");
    await writeFile(
      join(desktopDir, "version.json"),
      JSON.stringify({ version: "1.2.3" }),
    );

    const scanner = new FakeScanner();
    scanner.items = [
      scanItem({
        id: "dsh",
        available: true,
        path: "C:/bin/dsh.exe",
        version: "0.2.1",
        invokable: true,
        connection: { status: "ok" },
      }),
      scanItem({
        id: "doubao",
        available: true,
        path: "C:/bin/doubao.exe",
        invokable: true,
        connection: { status: "failed", error: "unauthorized: please login" },
      }),
    ];

    const service = new AgentsService({
      dataDir,
      installDir,
      scanner,
      agentDesktopExe: desktopExe,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
    });

    const status = await service.list();
    const byId = new Map(status.items.map((item) => [item.id, item]));

    expect(status.privateToolsDir).toBe(join(installDir, "tools", "agents"));
    expect(byId.get("dsh")?.status).toBe("available");
    expect(byId.get("dsh")?.version).toBe("0.2.1");
    expect(byId.get("doubao")?.status).toBe("needs_login");
    expect(byId.get("claude")?.status).toBe("missing");
    expect(byId.get("antigravity")?.status).toBe("missing");
    expect(byId.get("agent-desktop")?.status).toBe("available");
    expect(byId.get("agent-desktop")?.version).toBe("1.2.3");

    // 安装计划来自目录声明，不接受自由输入。
    expect(byId.get("claude")?.install?.packageName).toBe(
      "@anthropic-ai/claude-code",
    );
    expect(byId.get("claude")?.install?.privateCommand).toContain(
      "install --prefix",
    );
    expect(byId.get("antigravity")?.install?.kind).toBe("installer");
  });

  it("真实测试把结果写入状态文件并保留在卡片上", async () => {
    const scanner = new FakeScanner();
    scanner.items = [
      scanItem({
        id: "dsh",
        available: true,
        path: "C:/bin/dsh.exe",
        invokable: true,
        connection: { status: "ok" },
      }),
    ];
    const dataDir = await tempDir("data");
    const service = new AgentsService({
      dataDir,
      installDir: await tempDir("install"),
      scanner,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
    });

    const action = await service.test("dsh");
    const card = action.status.items.find((item) => item.id === "dsh");

    expect(scanner.invoked).toEqual(["dsh"]);
    expect(card?.lastTest?.ok).toBe(true);
    expect(action.result?.ok).toBe(true);

    const saved = JSON.parse(
      (await readFile(join(dataDir, "agents", "ui-state.json"), "utf8")) as string,
    ) as { lastTests: Record<string, { ok: boolean }> };
    expect(saved.lastTests["dsh"]?.ok).toBe(true);
  });

  it("私有安装执行固定 npm 命令，装完后自动测试", async () => {
    const installDir = await tempDir("install");
    const scanner = new FakeScanner();
    const commands: { command: string; args: readonly string[] }[] = [];

    const service = new AgentsService({
      dataDir: await tempDir("data"),
      installDir,
      scanner,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
      runCommand: async (command, args) => {
        commands.push({ command, args });
        // 安装命令执行后，扫描器开始“检测到” claude。
        scanner.items = [
          scanItem({
            id: "claude",
            available: true,
            path: join(installDir, "tools", "agents", "node_modules", ".bin", "claude.cmd"),
            invokable: true,
            connection: { status: "ok" },
          }),
        ];
        return { stdout: "", stderr: "" };
      },
    });

    const action = await service.install("claude", "private");

    expect(commands).toHaveLength(1);
    expect(commands[0]?.args).toEqual([
      "install",
      "--prefix",
      join(installDir, "tools", "agents"),
      "@anthropic-ai/claude-code",
      "--no-fund",
      "--no-audit",
    ]);
    expect(scanner.invoked).toEqual(["claude"]);
    expect(action.result?.ok).toBe(true);
    expect(action.status.items.find((item) => item.id === "claude")?.status).toBe(
      "available",
    );
  });

  it("指定已有安装路径时校验命令名并重新扫描", async () => {
    const exeDir = await tempDir("existing");
    const exePath = join(exeDir, "dsh.exe");
    await writeFile(exePath, "");

    const scanner = new FakeScanner();
    scanner.items = [];

    const service = new AgentsService({
      dataDir: await tempDir("data"),
      installDir: await tempDir("install"),
      scanner,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
    });

    // 扫描器看到追加的目录后才返回 dsh。
    scanner.scan = async (options = {}) => {
      const found = (options.pathPrepend ?? []).includes(exeDir);
      return {
        schemaVersion: 1,
        scannedAt: "2026-12-02T00:00:00.000Z",
        platform: "win32",
        items: found
          ? [
              scanItem({
                id: "dsh",
                available: true,
                path: exePath,
                invokable: true,
                connection: { status: "ok" },
              }),
            ]
          : [],
      };
    };

    const saved = await service.setPath("dsh", exePath);
    expect(saved.status.items.find((item) => item.id === "dsh")?.path).toBe(exePath);

    const wrongExe = join(exeDir, "not-dsh.exe");
    await writeFile(wrongExe, "");
    await expect(service.setPath("dsh", wrongExe)).rejects.toThrow("可执行文件");
  });

  it("优先使用健康巡检，并在卡片上展示状态与最近检查时间", async () => {
    const scanner = new HealthScanner();
    scanner.healthItems = [
      healthItem({
        id: "dsh",
        available: true,
        invokable: true,
        version: "0.2.1",
        state: "healthy",
        healthy: true,
        detail: "命令可调用。",
        checkedAt: "2026-12-08T08:00:00.000Z",
      }),
      healthItem({
        id: "doubao",
        available: true,
        invokable: true,
        version: "0.1.0",
        state: "needs-login",
        healthy: false,
        detail: "请先登录。",
        checkedAt: "2026-12-08T08:00:00.000Z",
        hints: ["在终端完成一次登录"],
      }),
    ];

    const service = new AgentsService({
      dataDir: await tempDir("data"),
      installDir: await tempDir("install"),
      scanner,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
    });

    const status = await service.list();
    const byId = new Map(status.items.map((item) => [item.id, item]));

    expect(scanner.healthCalls).toBe(1);
    expect(status.scannedAt).toBe("2026-12-08T08:00:00.000Z");
    expect(byId.get("dsh")?.status).toBe("available");
    expect(byId.get("dsh")?.health?.label).toBe("可用");
    expect(byId.get("dsh")?.lastCheckedAt).toBe("2026-12-08T08:00:00.000Z");
    expect(byId.get("doubao")?.status).toBe("needs_login");
    expect(byId.get("doubao")?.health?.state).toBe("needs-login");
    expect(byId.get("doubao")?.health?.hints).toEqual([
      "在终端完成一次登录",
    ]);
  });

  it("巡检失败时保留上一次巡检快照，不把 agent 标成未安装", async () => {
    const scanner = new HealthScanner();
    scanner.healthItems = [
      healthItem({
        id: "dsh",
        available: true,
        invokable: true,
        version: "0.2.1",
        state: "healthy",
        healthy: true,
        detail: "命令可调用。",
        checkedAt: "2026-12-08T08:00:00.000Z",
      }),
    ];
    const dataDir = await tempDir("data");
    const service = new AgentsService({
      dataDir,
      installDir: await tempDir("install"),
      scanner,
      pathEnv: await fakePathWithNpm(),
      platform: "win32",
    });

    await service.list();
    scanner.healthError = new Error("巡检进程崩溃");

    const status = await service.list();
    const dsh = status.items.find((item) => item.id === "dsh");

    expect(dsh?.status).toBe("available");
    expect(dsh?.health?.state).toBe("healthy");
    expect(dsh?.lastCheckedAt).toBe("2026-12-08T08:00:00.000Z");
  });
});

/** 构造一条健康巡检条目。 */
function healthItem(
  overrides: Partial<AgentHealthItem> & Pick<AgentHealthItem, "id">,
): AgentHealthItem {
  return {
    name: overrides.id,
    kind: "cli",
    available: false,
    state: "not-installed",
    healthy: false,
    detail: "",
    checkedAt: "2026-12-08T08:00:00.000Z",
    ...overrides,
  };
}

/** 带健康巡检的假扫描器；扫描结果故意为空，验证 list 优先走巡检。 */
class HealthScanner extends FakeScanner {
  healthItems: AgentHealthItem[] = [];
  healthError: Error | undefined;
  healthCalls = 0;

  async health(): Promise<AgentHealthResult> {
    this.healthCalls += 1;

    if (this.healthError !== undefined) {
      throw this.healthError;
    }

    return {
      schemaVersion: 1,
      checkedAt: "2026-12-08T08:00:00.000Z",
      items: this.healthItems,
    };
  }
}
