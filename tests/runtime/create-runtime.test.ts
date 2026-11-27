import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import type { AgentTask } from "../../src/ports/agent-executor.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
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
        dataDir,
        commandApprovalMode: "approve-all",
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
        dataDir,
        commandApprovalMode: "reject-all",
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

  it("注入执行代理后，门面可以派活并拿到验收报告", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(dataDir);
    const dispatched: AgentTask[] = [];
    const runtime = createRuntime({
      config: {
        environment: "development",
        dataDir,
        commandApprovalMode: "reject-all",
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


