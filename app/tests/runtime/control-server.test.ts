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
  };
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
