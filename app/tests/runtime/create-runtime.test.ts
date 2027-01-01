import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { FilePersonaStore } from "companion-presence/adapters";
import { LEGACY_DAFEIYU_PERSONA } from "companion-presence";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import type { AgentTask } from "../../src/ports/agent-executor.js";
import type { DesktopObserverPort, DesktopWindowInfo } from "../../src/ports/desktop-observer.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("createRuntime", () => {
  it("组装文件存储、日志和命令执行链路", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const provider = new FakeProvider({
      responses: [
        {
          content: "已切换到工作模式。",
          toolCalls: [],
          commands: [
            { id: "command-assembly-001", kind: "mode.switch", mode: "work" },
          ],
          finishReason: "stop",
        },
      ],
    });
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider,
      now: () => "2026-11-21T04:00:00.000Z",
    });

    await runtime.memoryService.create({
      id: "memory-assembly-001",
      type: "note",
      content: "用户需要切换到工作模式",
      createdAt: "2026-11-21T04:00:00.000Z",
    });

    const result = await runtime.runtimeService.run({ content: "切换到工作模式" });
    const state = await runtime.runtimeStateStore.get();
    const events = await runtime.runLogger.query({ eventType: "command.executed" });

    expect(runtime.memoryService).toBeDefined();
    expect(runtime.memoryRetriever).toBeDefined();

    expect(result.commandResults).toMatchObject([
      { commandId: "command-assembly-001", status: "executed" },
    ]);
    expect(state?.mode.mode).toBe("work");
    expect(provider.requests[0]?.metadata?.runtimeContext).toMatchObject({
      memories: [{ id: "memory-assembly-001" }],
    });
    expect(events).toHaveLength(1);

    const stateFile = await readFile(join(dataDir, "runtime", "state.json"), "utf8");
    expect(stateFile).toContain('"type": "runtime-state"');
    const logFile = await readFile(join(dataDir, "logs", "run-events.jsonl"), "utf8");
    expect(logFile).toContain("command.executed");
  });

  it("接收设置面板注入的 Provider 配置，并且不把 API Key 写入运行数据", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const providerConfig = {
      provider: "fake",
      model: "local-test-model",
      apiKey: "memory-only-secret",
      timeoutMs: 5_000,
    } as const;
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      providerConfig,
      now: () => "2026-11-22T00:00:00.000Z",
    });

    expect(runtime.provider.name).toBe("fake");
    expect(runtime.providerConfig).toMatchObject(providerConfig);
    expect(runtime.providerConfig).not.toBe(providerConfig);

    await runtime.runtimeService.run({ content: "测试配置注入" });

    const files = await collectFileContents(dataDir);
    expect(files.join("\n")).not.toContain(providerConfig.apiKey);
  });

  it("全新数据目录从引导待配置开始，成功聊过一句后记录第一句", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider({
        responses: [
          {
            content: "你好，我是 Kotana。",
            toolCalls: [],
            finishReason: "stop",
          },
        ],
      }),
      // 没有 API Key，Provider 步骤应保持待完成。
      providerConfig: {
        provider: "deepseek",
        model: "deepseek-chat",
        timeoutMs: 5_000,
      },
      now: () => "2026-11-23T00:00:00.000Z",
    });

    const fresh = await runtime.onboardingService.getStatus();
    expect(fresh.started).toBe(false);
    expect(fresh.steps.provider).toBe("pending");
    expect(fresh.steps.firstChat).toBe("pending");
    expect(fresh.completed).toBe(false);

    // 开始引导会写入 started，重启后仍能继续。
    await runtime.onboardingService.start();
    expect((await runtime.onboardingService.getStatus()).started).toBe(true);

    await runtime.runtimeService.run({ content: "你好" });

    const afterChat = await runtime.onboardingService.getStatus();
    expect(afterChat.steps.firstChat).toBe("done");
    // Provider 仍没有 Key，不能因为聊过一句就误判为完成。
    expect(afterChat.steps.provider).toBe("pending");
    expect(afterChat.completed).toBe(false);
  });

  it("注入执行代理后，门面可以派活并拿到验收报告", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const dispatched: AgentTask[] = [];
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      providerConfig: {
        provider: "fake",
        model: "local-test-model",
        timeoutMs: 5_000,
      },
      stewardWorkDir: "D:/code-tasks",
      agentExecutor: {
        run: async (task) => {
          dispatched.push(task);
          return {
            outcome: "done",
            text: "完成：查完了",
            events: [],
            exitCode: 0,
            durationMs: 5,
          };
        },
      },
    });

    const report = await runtime.facade.dispatchTask({
      text: "查一下下午在干嘛",
    });

    expect(report.outcome).toBe("done");
    expect(report.speech).toBe("干完了：查完了");
    expect(dispatched[0]?.cwd).toBe("D:/code-tasks");
    expect(dispatched[0]?.prompt).toContain("查一下下午在干嘛");
    expect(runtime.stewardService).toBeDefined();
  });

  it("默认启用 memoryWriter 近似度查重（merge 合并标签而不重复写入）", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      now: () => "2026-12-25T10:00:00.000Z",
    });

    const first = await runtime.memoryWriter.remember({
      type: "preference",
      content: "用户平时喜欢喝冰美式咖啡而且不加糖不加奶",
      tags: ["饮品"],
    });
    const second = await runtime.memoryWriter.remember({
      type: "preference",
      content: "用户平时喜欢喝冰美式咖啡而且不加糖不加奶的",
      tags: ["咖啡"],
    });

    expect(first.action).toBe("created");
    expect(second.action).toBe("merged");
    expect(second.memory.id).toBe(first.memory.id);
    expect(second.memory.tags).toEqual(["饮品", "咖啡"]);
    expect(await runtime.memoryService.list({ status: "active" })).toHaveLength(1);
  });

  it("启用远程嵌入时默认经过 redactBeforeEmbed 脱敏后再外发", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const sentInputs: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly input?: readonly string[];
        };
        const inputs = body.input ?? [];
        sentInputs.push(...inputs);
        return new Response(
          JSON.stringify({
            data: inputs.map((_item, index) => ({
              index,
              embedding: [1, 0, 0],
            })),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      embeddingConfig: {
        provider: "siliconflow",
        apiKey: "sf-test-key",
        baseUrl: "https://embedding.test/v1",
        model: "BAAI/bge-m3",
      },
      now: () => "2026-12-25T10:00:00.000Z",
    });

    await runtime.memoryService.create({
      type: "note",
      content:
        "项目目录在 C:\\Users\\secretuser\\repo，密钥 sk-1234567890abcdef123456",
      createdAt: "2026-12-25T10:00:00.000Z",
    });

    await runtime.memoryRetriever.retrieve({
      text: "查一下 C:\\Users\\secretuser\\repo 的 sk-1234567890abcdef123456",
    });

    expect(sentInputs.length).toBeGreaterThanOrEqual(2);
    for (const input of sentInputs) {
      expect(input).not.toContain("secretuser");
      expect(input).not.toContain("sk-1234567890abcdef123456");
      expect(input).toContain("<user>");
      expect(input).toContain("sk-***");
    }
  });

  it("createRuntime 组装的 activityContext 已接入 memoryService 定期归档", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      now: () => "2026-12-25T10:00:00.000Z",
    });

    const expired = await runtime.memoryService.create({
      type: "event",
      content: "上个月的临时活动摘要",
      createdAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2026-12-01T00:00:00.000Z",
    });

    const archived = await runtime.activityContext.archiveExpiredIfDue();
    expect(archived?.archivedIds).toEqual([expired.id]);
    expect((await runtime.memoryService.get(expired.id))?.status).toBe(
      "archived",
    );
  });

  it("Stage 1：默认全新诞生、重启/换模型/删会话不改变身份与出生时间", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-stage1-"));
    temporaryDirectories.push(dataDir);

    const runtime1 = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider({ name: "model-a" }),
      now: () => "2026-12-29T08:00:00.000Z",
    });
    const started1 = await runtime1.individualService.onRuntimeStart();
    expect(started1.identity.name).toBeNull();
    expect(started1.identity.originMode).toBe("fresh_birth");
    const session = await runtime1.sessionService.create({ title: "临时会话" });
    await runtime1.sessionStore.save({ ...session, status: "closed" });
    await rm(join(dataDir, "sessions", `${session.id}.json`), { force: true });
    await runtime1.individualService.onRuntimeStop();

    const runtime2 = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider({ name: "model-b" }),
      now: () => "2026-12-29T09:00:00.000Z",
    });
    const started2 = await runtime2.individualService.onRuntimeStart();
    expect(started2.identity.individualId).toBe(started1.identity.individualId);
    expect(started2.birth.bornAt).toBe(started1.birth.bornAt);
    expect(started2.timeline.lastOfflineGapMs).toBe(3_600_000);
    await runtime2.individualService.onRuntimeStop();
  });

  it("Stage 1：检测到旧 persona.json 自动以 legacy_imported 兼容引导", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-legacy-"));
    temporaryDirectories.push(dataDir);

    const legacyStore = new FilePersonaStore({ dataDir });
    await legacyStore.save({
      ...LEGACY_DAFEIYU_PERSONA,
      name: "大肥鱼",
      summary: "旧版伴侣配置",
    });

    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      now: () => "2026-12-29T08:00:00.000Z",
    });
    const state = await runtime.individualService.getState();
    expect(state.identity.originMode).toBe("legacy_imported");
    expect(state.identity.name).toBe("大肥鱼");
    expect(state.compatOverlay?.summary).toBe("旧版伴侣配置");
  });

  it("默认同步组装 webExplorerConfig 与 webExplorerService，且 search.apiKey 不写入运行数据", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-web-"));
    temporaryDirectories.push(dataDir);
    const searchApiKey = "memory-only-brave-api-key";
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      webExplorerConfig: {
        allowProxyFakeIp: false,
        cacheEnabled: true,
        cacheDir: join(dataDir, "cache", "web-explorer"),
        search: {
          provider: "brave",
          apiKey: searchApiKey,
        },
      },
      now: () => "2026-12-30T08:00:00.000Z",
    });

    expect(runtime.webExplorerConfig.allowProxyFakeIp).toBe(false);
    expect(runtime.webExplorerConfig.cacheDir).toBe(
      join(dataDir, "cache", "web-explorer"),
    );
    const status = await runtime.webExplorerService.getStatus();
    expect(status.searchConfigured).toBe(true);
    expect(status.searchProvider).toBe("brave");
    expect(JSON.stringify(status)).not.toContain(searchApiKey);

    await runtime.runtimeService.run({ content: "测试 web-explorer 组装" });
    const files = await collectFileContents(dataDir);
    expect(files.join("\n")).not.toContain(searchApiKey);
  });

  it("webExplorerService.updateConfig 持久化非敏感配置至 config.json 并实时热生效", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-web-cfg-"));
    temporaryDirectories.push(dataDir);
    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      now: () => "2026-12-30T08:00:00.000Z",
    });

    const saved = await runtime.webExplorerService.updateConfig({
      allowProxyFakeIp: true,
      cacheEnabled: false,
      searchProvider: "searxng",
      searchEndpoint: "http://127.0.0.1:8080",
    });
    expect(saved.persisted).toMatchObject({
      allowProxyFakeIp: true,
      cacheEnabled: false,
      searchProvider: "searxng",
      searchEndpoint: "http://127.0.0.1:8080",
    });
    expect(runtime.webExplorerConfig.allowProxyFakeIp).toBe(true);
    expect(runtime.webExplorerConfig.cacheEnabled).toBe(false);
    expect(await runtime.webExplorerService.getStatus()).toMatchObject({
      allowProxyFakeIp: true,
      cacheEnabled: false,
      searchConfigured: true,
      searchProvider: "searxng",
    });

    const rawConfig = await readFile(join(dataDir, "config.json"), "utf8");
    const parsed = JSON.parse(rawConfig) as {
      webExplorer?: Record<string, unknown>;
    };
    expect(parsed.webExplorer).toEqual({
      allowProxyFakeIp: true,
      cacheEnabled: false,
      search: {
        provider: "searxng",
        endpoint: "http://127.0.0.1:8080",
      },
    });
  });

  it("qqWindowBridgeService 帧缓存路径位于 desktopObserverCacheDir 子目录内", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-qqwin-cache-"));
    temporaryDirectories.push(dataDir);
    const capturedOutputPaths: string[] = [];
    const target = {
      hwnd: "0x1234",
      pid: 1001,
      processStartTime: "134400000000000000",
    };
    const fakeWindow: DesktopWindowInfo = {
      ...target,
      processStartTimeIso: "2026-12-30T08:00:00.000Z",
      processName: "QQ",
      executablePath: "C:\\QQ\\QQ.exe",
      title: "QQ",
      className: "Chrome_WidgetWin_1",
      state: "normal",
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
      clientBounds: { x: 0, y: 0, width: 1200, height: 800 },
      dpi: 96,
      scaleFactor: 1,
      isForeground: false,
      isMinimized: false,
      isVisible: true,
      isCloaked: false,
      zOrder: 1,
    };
    const spyPort: DesktopObserverPort = {
      listWindows: async () => ({
        schemaVersion: 1,
        windows: [fakeWindow],
        total: 1,
        skippedInaccessible: 0,
      }),
      inspectWindow: async () => ({
        schemaVersion: 1,
        window: fakeWindow,
        capturable: true,
      }),
      capture: async (_target, options) => {
        if (options?.outputPath) {
          capturedOutputPaths.push(options.outputPath);
        }
        return {
          schemaVersion: 1,
          target,
          windowSize: { width: 1200, height: 800 },
          coordinateSpace: "client",
          appliedCrop: { x: 0, y: 0, width: 800, height: 800 },
          imageSize: { width: 800, height: 800 },
          dpi: 96,
          scaleFactor: 1,
          outputPath: options?.outputPath ?? null,
          byteLength: 10,
          fingerprint: {
            sha256: "a".repeat(64),
            dHash: "0".repeat(16),
            meanLuma: 128,
            lumaStdDev: 20,
            isLikelyBlank: true,
          },
          capturedAt: "2026-12-30T08:00:00.000Z",
          durationMs: 1,
        };
      },
      diff: async () => {
        throw new Error("not used");
      },
      ocrImage: async () => {
        throw new Error("not used");
      },
      ocrWindow: async () => {
        throw new Error("not used");
      },
      uiaTree: async () => {
        throw new Error("not used");
      },
    };

    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "development",
        dataDir,
        installDir: dataDir,
      },
      provider: new FakeProvider(),
      desktopObserverPort: spyPort,
      now: () => "2026-12-30T08:00:00.000Z",
    });

    await runtime.qqWindowBridgeService.bindWindow({
      target,
      allowedPeerTitles: ["测试好友"],
      confirm: true,
    });
    await runtime.qqWindowBridgeService.updateSettings({ enabled: true });
    await runtime.qqWindowBridgeService.pollOnce();

    expect(capturedOutputPaths).toEqual([
      join(dataDir, "cache", "desktop-observer", "qq-window-bridge", "current.png"),
    ]);
  });
});

/** 递归读取测试数据目录，用于确认敏感配置没有进入持久化文件。 */
async function collectFileContents(directory: string): Promise<string[]> {
  const contents: string[] = [];
  const items = await readdir(directory, { withFileTypes: true });

  for (const item of items) {
    const path = join(directory, item.name);

    if (item.isDirectory()) {
      contents.push(...(await collectFileContents(path)));
    } else {
      contents.push(await readFile(path, "utf8"));
    }
  }

  return contents;
}


