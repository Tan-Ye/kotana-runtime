import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  startControlServer,
  type ControlServerHandlers,
  type ControlStatusPayload,
} from "../../src/runtime/control-server.js";
import type { CollectorStatus } from "../../src/ports/activity-collector.js";
import type { AgentActionView, AgentsStatusView } from "../../src/runtime/agents-service.js";
import { FileControlAudit } from "../../src/adapters/persistence/file-control-audit.js";
import { ControlPlaneService } from "../../src/control-plane/control-plane-service.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 构造固定的状态快照。 */
function createStatus(): ControlStatusPayload {
  return {
    schemaVersion: 1,
    running: true,
    pid: process.pid,
    startedAt: "2026-12-02T00:00:00.000Z",
    provider: { name: "fake", model: "test-model" },
    qq: { bound: false, state: "idle" },
    web: { running: false, exePath: "C:/Kotana/kotana-web-console.exe" },
    pet: { enabled: true, running: true, port: 1 },
  };
}

/** 构造采集器状态。 */
function createCollectorStatus(): CollectorStatus {
  return {
    running: true,
    paused: false,
    dataDir: "C:/Kotana/collector",
    dbPath: "C:/Kotana/collector/events.db",
    todayTotal: 3,
    totalEvents: 10,
  };
}

/** 构造 agent 状态。 */
function createAgentsStatus(): AgentsStatusView {
  return {
    schemaVersion: 1,
    scannedAt: "2026-12-02T00:00:00.000Z",
    privateToolsDir: "C:/Kotana/tools/agents",
    items: [],
  };
}

/** 构造 agent 操作结果。 */
function createAgentAction(): AgentActionView {
  return { status: createAgentsStatus(), message: "ok" };
}

describe("本机控制接口", () => {
  it("写入 control.json，校验令牌并转发请求", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-"));
    temporaryDirectories.push(dataDir);
    let shutdownReason: string | undefined;

    const handlers: ControlServerHandlers = {
      status: async () => createStatus(),
      webStart: async () => ({
        running: true,
        pid: 1234,
        exePath: "C:/Kotana/kotana-web-console.exe",
      }),
      webStop: async () => ({
        running: false,
        exePath: "C:/Kotana/kotana-web-console.exe",
      }),
      qqStatus: async () => ({ bound: false, state: "idle" }),
      startQqBind: async () => ({ state: "waiting" }),
      qqBindStatus: async () => ({ state: "qr", qrSvg: "<svg />" }),
      petStatus: async () => ({ enabled: true, running: true, port: 1 }),
      petStart: async () => ({ enabled: true, running: true, port: 1 }),
      petStop: async () => ({ enabled: true, running: false }),
      collectorStatus: async () => createCollectorStatus(),
      collectorStart: async () => createCollectorStatus(),
      collectorStop: async () => ({
        ...createCollectorStatus(),
        running: false,
        paused: false,
      }),
      collectorPause: async () => ({
        ...createCollectorStatus(),
        paused: true,
      }),
      collectorResume: async () => createCollectorStatus(),
      agentsStatus: async () => createAgentsStatus(),
      agentsTest: async () => createAgentAction(),
      agentsInstall: async () => createAgentAction(),
      agentsSetPath: async () => createAgentAction(),
      shutdown: (reason) => {
        shutdownReason = reason;
      },
    };

    const server = await startControlServer({
      dataDir,
      startedAt: "2026-12-02T00:00:00.000Z",
      handlers,
      log: () => undefined,
    });

    try {
      const control = JSON.parse(
        await readFile(join(dataDir, "control.json"), "utf8"),
      ) as { port: number; token: string; pid: number };

      expect(control.pid).toBe(process.pid);

      const base = `http://127.0.0.1:${control.port}`;
      const unauthorized = await fetch(`${base}/status`);
      expect(unauthorized.status).toBe(401);

      const headers = { authorization: `Bearer ${control.token}` };
      const status = await fetch(`${base}/status`, { headers });
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({
        ok: true,
        data: { running: true, pid: process.pid },
      });

      const bindStart = await fetch(`${base}/qq/bind`, {
        method: "POST",
        headers,
      });
      expect(bindStart.status).toBe(202);
      expect(await bindStart.json()).toMatchObject({
        ok: true,
        data: { state: "waiting" },
      });

      const bindStatus = await fetch(`${base}/qq/bind`, { headers });
      expect(await bindStatus.json()).toMatchObject({
        ok: true,
        data: { state: "qr", qrSvg: "<svg />" },
      });

      const webStart = await fetch(`${base}/web/start`, {
        method: "POST",
        headers,
      });
      expect(await webStart.json()).toMatchObject({
        ok: true,
        data: { running: true, pid: 1234 },
      });

      const agentsStatus = await fetch(`${base}/agents/status`, { headers });
      expect(await agentsStatus.json()).toMatchObject({
        ok: true,
        data: { privateToolsDir: "C:/Kotana/tools/agents" },
      });

      const jsonHeaders = { ...headers, "content-type": "application/json" };
      const agentsTest = await fetch(`${base}/agents/test`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ id: "dsh" }),
      });
      expect(await agentsTest.json()).toMatchObject({
        ok: true,
        data: { message: "ok" },
      });

      const badScope = await fetch(`${base}/agents/install`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ id: "dsh", scope: "system" }),
      });
      expect(badScope.status).toBe(400);

      const petStatus = await fetch(`${base}/pet/status`, { headers });
      expect(await petStatus.json()).toMatchObject({
        ok: true,
        data: { enabled: true, running: true, port: 1 },
      });

      const collectorPause = await fetch(`${base}/collector/pause`, {
        method: "POST",
        headers,
      });
      expect(await collectorPause.json()).toMatchObject({
        ok: true,
        data: { running: true, paused: true },
      });

      const shutdown = await fetch(`${base}/shutdown`, {
        method: "POST",
        headers,
      });
      expect(shutdown.status).toBe(202);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
      expect(shutdownReason).toBe("control");
    } finally {
      await server.stop();
    }

    expect(existsSync(join(dataDir, "control.json"))).toBe(false);
  });

  it("限制异常请求体并对同一来源限流", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-"));
    temporaryDirectories.push(dataDir);
    const handlers: ControlServerHandlers = {
      status: async () => createStatus(),
      webStart: async () => createStatus().web,
      webStop: async () => createStatus().web,
      qqStatus: async () => createStatus().qq,
      startQqBind: async () => ({ state: "idle" }),
      qqBindStatus: async () => ({ state: "idle" }),
      petStatus: async () => createStatus().pet,
      petStart: async () => createStatus().pet,
      petStop: async () => ({ enabled: true, running: false }),
      collectorStatus: async () => createCollectorStatus(),
      collectorStart: async () => createCollectorStatus(),
      collectorStop: async () => createCollectorStatus(),
      collectorPause: async () => createCollectorStatus(),
      collectorResume: async () => createCollectorStatus(),
      agentsStatus: async () => createAgentsStatus(),
      agentsTest: async () => createAgentAction(),
      agentsInstall: async () => createAgentAction(),
      agentsSetPath: async () => createAgentAction(),
      shutdown: () => undefined,
    };
    const server = await startControlServer({
      dataDir,
      handlers,
      maxBodyBytes: 16,
      rateLimitMaxRequests: 2,
      rateLimitWindowMs: 60_000,
      log: () => undefined,
    });

    try {
      const headers = { authorization: "Bearer " + server.token };
      const base = "http://127.0.0.1:" + server.port;
      const oversized = await fetch(base + "/agents/test", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "content-length": "100" },
        body: "x".repeat(100),
      });
      expect(oversized.status).toBe(413);

      const first = await fetch(base + "/status", { headers });
      expect(first.status).toBe(200);
      const second = await fetch(base + "/status", { headers });
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toBeTruthy();
    } finally {
      await server.stop();
    }
  });

  it("写路由、限流与超限都写入控制面审计", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-"));
    temporaryDirectories.push(dataDir);
    const audit = new FileControlAudit({ dataDir });
    const controlPlane = new ControlPlaneService({ audit });
    const handlers: ControlServerHandlers = {
      status: async () => createStatus(),
      webStart: async () => createStatus().web,
      webStop: async () => createStatus().web,
      qqStatus: async () => createStatus().qq,
      startQqBind: async () => ({ state: "idle" }),
      qqBindStatus: async () => ({ state: "idle" }),
      petStatus: async () => createStatus().pet,
      petStart: async () => createStatus().pet,
      petStop: async () => ({ enabled: true, running: false }),
      collectorStatus: async () => createCollectorStatus(),
      collectorStart: async () => createCollectorStatus(),
      collectorStop: async () => createCollectorStatus(),
      collectorPause: async () => createCollectorStatus(),
      collectorResume: async () => createCollectorStatus(),
      agentsStatus: async () => createAgentsStatus(),
      agentsTest: async () => createAgentAction(),
      agentsInstall: async () => createAgentAction(),
      agentsSetPath: async () => createAgentAction(),
      shutdown: () => undefined,
    };
    const server = await startControlServer({
      dataDir,
      handlers,
      controlPlane,
      maxBodyBytes: 16,
      rateLimitMaxRequests: 2,
      rateLimitWindowMs: 60_000,
      log: () => undefined,
    });

    try {
      const headers = { authorization: "Bearer " + server.token };
      const base = "http://127.0.0.1:" + server.port;

      const started = await fetch(base + "/web/start", {
        method: "POST",
        headers,
      });
      expect(started.status).toBe(200);

      const oversized = await fetch(base + "/agents/test", {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          "content-length": "100",
        },
        body: "x".repeat(100),
      });
      expect(oversized.status).toBe(413);

      const limited = await fetch(base + "/status", { headers });
      expect(limited.status).toBe(429);

      const entries = await audit.readAll();
      expect(entries.map((entry) => [entry.method, entry.outcome])).toEqual([
        ["POST /web/start", "ok"],
        ["POST /agents/test", "too-large"],
        ["GET /status", "rate-limited"],
      ]);
    } finally {
      await server.stop();
    }
  });

  it("未知接口返回 404", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-"));
    temporaryDirectories.push(dataDir);
    const server = await startControlServer({
      dataDir,
      handlers: {
        status: async () => createStatus(),
        webStart: async () => createStatus().web,
        webStop: async () => createStatus().web,
        qqStatus: async () => createStatus().qq,
        startQqBind: async () => ({ state: "idle" }),
        qqBindStatus: async () => ({ state: "idle" }),
        petStatus: async () => createStatus().pet,
        petStart: async () => createStatus().pet,
        petStop: async () => ({ enabled: true, running: false }),
        collectorStatus: async () => createCollectorStatus(),
        collectorStart: async () => createCollectorStatus(),
        collectorStop: async () => createCollectorStatus(),
        collectorPause: async () => createCollectorStatus(),
        collectorResume: async () => createCollectorStatus(),
        agentsStatus: async () => createAgentsStatus(),
        agentsTest: async () => createAgentAction(),
        agentsInstall: async () => createAgentAction(),
        agentsSetPath: async () => createAgentAction(),
        shutdown: () => undefined,
      },
      log: () => undefined,
    });

    try {
      const control = JSON.parse(
        await readFile(join(dataDir, "control.json"), "utf8"),
      ) as { port: number; token: string };
      const response = await fetch(
        `http://127.0.0.1:${control.port}/unknown`,
        { headers: { authorization: `Bearer ${control.token}` } },
      );
      expect(response.status).toBe(404);
    } finally {
      await server.stop();
    }
  });
});
