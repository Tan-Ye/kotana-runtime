import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  WebConsoleProcess,
  type WebConsoleRun,
  type WebConsoleSpawn,
} from "../src/adapters/web-console/web-console-process.js";

/** 假的主界面子进程：用 PassThrough 模拟 stdin/stdout/stderr。 */
class FakeChild extends EventEmitter {
  readonly pid = 4321;
  exitCode: number | null = null;
  killed = false;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();

  /** 结束进程。 */
  finish(code: number | null): void {
    if (this.exitCode !== null) {
      return;
    }
    this.exitCode = code;
    this.emit("exit", code, null);
  }

  /** 模拟强杀。 */
  kill(): boolean {
    this.killed = true;
    this.finish(0);
    return true;
  }
}

/** 收集流里的完整行。 */
function collectLines(stream: PassThrough): string[] {
  const lines: string[] = [];
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    lines.push(...parts.filter((line) => line.trim() !== ""));
  });
  return lines;
}

/** 测试夹具。 */
function createHarness(
  handler: (method: string, payload: unknown) => Promise<unknown> = async () => ({
    ok: true,
  }),
) {
  const child = new FakeChild();
  const spawn = vi.fn((..._args: unknown[]) => {
    queueMicrotask(() => child.emit("spawn"));
    return child as unknown as ChildProcess;
  });
  const run = vi.fn(async () => ({
    stdout: JSON.stringify({
      schemaVersion: 1,
      running: false,
      exePath: process.execPath,
    }),
    stderr: "",
  }));
  const lines = collectLines(child.stdin);

  const instance = new WebConsoleProcess({
    dataDir: process.cwd(),
    exePath: process.execPath,
    handler,
    spawn: spawn as unknown as WebConsoleSpawn,
    run: run as unknown as WebConsoleRun,
  });

  return { child, spawn, run, lines, instance, handler };
}

describe("WebConsoleProcess", () => {
  it("启动后写入握手", async () => {
    const harness = createHarness();

    const status = await harness.instance.start();
    expect(status.running).toBe(true);
    expect(harness.spawn).toHaveBeenCalledOnce();

    await vi.waitFor(() => {
      expect(harness.lines).toHaveLength(1);
    });
    expect(JSON.parse(harness.lines[0] ?? "")).toEqual({
      kind: "hello",
      schemaVersion: 1,
    });
  });

  it("KOTANA_WEB_CONSOLE_NO_TRAY=1 时追加 --no-tray", async () => {
    const previous = process.env.KOTANA_WEB_CONSOLE_NO_TRAY;
    process.env.KOTANA_WEB_CONSOLE_NO_TRAY = "1";

    try {
      const harness = createHarness();
      await harness.instance.start();

      const args = harness.spawn.mock.calls[0]?.[1] as string[] | undefined;
      expect(args).toEqual(["--data-dir", process.cwd(), "--no-tray"]);
    } finally {
      if (previous === undefined) {
        delete process.env.KOTANA_WEB_CONSOLE_NO_TRAY;
      } else {
        process.env.KOTANA_WEB_CONSOLE_NO_TRAY = previous;
      }
    }
  });

  it("把请求转给接口层并写回响应", async () => {
    const handler = vi.fn(async (method: string) => ({ method }));
    const harness = createHarness(handler);
    await harness.instance.start();

    harness.child.stdout.write(
      `${JSON.stringify({
        kind: "request",
        id: "web-1",
        method: "task.list",
        payload: null,
      })}\n`,
    );

    await vi.waitFor(() => {
      expect(harness.lines).toHaveLength(2);
    });
    expect(JSON.parse(harness.lines[1] ?? "")).toEqual({
      kind: "response",
      id: "web-1",
      ok: true,
      result: { method: "task.list" },
    });
    expect(handler).toHaveBeenCalledWith("task.list", null, "web-console");
  });

  it("chat.send 挂起等待审批时，approval.list 仍能独立处理", async () => {
    let releaseChat: (() => void) | undefined;
    const handler = vi.fn(async (method: string) => {
      if (method === "chat.send") {
        await new Promise<void>((resolve) => {
          releaseChat = resolve;
        });
        return { output: "审批通过" };
      }

      if (method === "approval.list") {
        return [{ id: "approval-1", status: "pending" }];
      }

      return null;
    });
    const harness = createHarness(handler);
    await harness.instance.start();

    harness.child.stdout.write(
      `${JSON.stringify({
        kind: "request",
        id: "web-chat",
        method: "chat.send",
        payload: { text: "点击保存" },
      })}\n`,
    );
    harness.child.stdout.write(
      `${JSON.stringify({
        kind: "request",
        id: "web-approval",
        method: "approval.list",
        payload: null,
      })}\n`,
    );

    await vi.waitFor(() => {
      expect(harness.lines.some((line) => line.includes("web-approval"))).toBe(
        true,
      );
    });
    // chat.send 仍在等待，说明两个请求没有被串行阻塞。
    expect(harness.lines.some((line) => line.includes("web-chat"))).toBe(false);

    releaseChat?.();

    await vi.waitFor(() => {
      expect(harness.lines.some((line) => line.includes("web-chat"))).toBe(true);
    });
  });

  it("接口层报错时写回错误响应", async () => {
    const harness = createHarness(async () => {
      throw new Error("任务不存在");
    });
    await harness.instance.start();

    harness.child.stdout.write(
      `${JSON.stringify({
        kind: "request",
        id: "web-2",
        method: "task.get",
        payload: { taskId: "missing" },
      })}\n`,
    );

    await vi.waitFor(() => {
      expect(harness.lines).toHaveLength(2);
    });
    expect(JSON.parse(harness.lines[1] ?? "")).toEqual({
      kind: "response",
      id: "web-2",
      ok: false,
      error: "任务不存在",
    });
  });

  it("已在运行时拒绝重复启动", async () => {
    const run = vi.fn(async () => ({
      stdout: JSON.stringify({
        schemaVersion: 1,
        running: true,
        dataDir: process.cwd(),
        pid: 99,
        exePath: process.execPath,
      }),
      stderr: "",
    }));
    const instance = new WebConsoleProcess({
      dataDir: process.cwd(),
      exePath: process.execPath,
      handler: async () => null,
      run: run as unknown as WebConsoleRun,
    });

    await expect(instance.start()).rejects.toThrow("主界面已在运行");
    expect(run).toHaveBeenCalledOnce();
  });

  it("stop 关闭子进程 stdin 并等待退出", async () => {
    const harness = createHarness();
    await harness.instance.start();

    const stopping = harness.instance.stop();
    harness.child.finish(0);
    await stopping;

    expect(harness.child.stdin.writableEnded).toBe(true);
  });

  it("dispose 只处理自己拉起的实例且可重复调用", async () => {
    const harness = createHarness();
    await harness.instance.start();

    const disposing = harness.instance.dispose();
    harness.child.finish(0);
    await disposing;
    await expect(harness.instance.dispose()).resolves.toBeUndefined();
    // 只调用过启动前的 `--status`，dispose 不会再发 `--quit`。
    expect(harness.run).toHaveBeenCalledOnce();
  });

  it("publishEvent 向子进程写入递增序号的推送帧，未连接时安全返回 false", async () => {
    const harness = createHarness();
    expect(harness.instance.publishEvent("approvals.changed", { items: [] })).toBe(
      false,
    );

    await harness.instance.start();
    expect(harness.instance.publishEvent("approvals.changed", { items: [{ id: "a1" }] })).toBe(
      true,
    );
    expect(harness.instance.publishEvent("execution-control.changed", { status: { paused: true } })).toBe(
      true,
    );

    await vi.waitFor(() => {
      expect(harness.lines).toHaveLength(3);
    });
    const first = JSON.parse(harness.lines[1] ?? "") as Record<string, unknown>;
    const second = JSON.parse(harness.lines[2] ?? "") as Record<string, unknown>;
    expect(first["kind"]).toBe("event");
    expect(first["schemaVersion"]).toBe(1);
    expect(first["topic"]).toBe("approvals.changed");
    expect(first["seq"]).toBe(1);
    expect(second["seq"]).toBe(2);

    expect(harness.instance.publishEvent("dispatches.changed", { blob: "x".repeat(300 * 1024) })).toBe(
      false,
    );
  });
});
