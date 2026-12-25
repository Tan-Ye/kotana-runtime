import { describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import {
  DiagnosticsService,
  MAX_RANGE_DAYS,
  type DiagnosticsEnvironment,
  type DiagnosticsIo,
  type DiagnosticsReadResult,
} from "../src/index.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");

const ENVIRONMENT: DiagnosticsEnvironment = {
  os: { platform: "win32", release: "10.0.0", arch: "x64" },
  nodeVersion: "v22.0.0",
  appVersion: "0.1.0",
  shellVersion: "0.1.0",
  environment: "development",
  dataDir: "D:/data",
  installDir: "D:/install",
  provider: { provider: "deepseek", model: "deepseek-chat", configured: true },
  agents: [{ id: "dsh", name: "dsh", status: "available", version: "0.2.2" }],
};

/** 内存文件系统。 */
class MemoryIo implements DiagnosticsIo {
  readonly files = new Map<string, Buffer>();

  put(path: string, content: string): void {
    this.files.set(path, Buffer.from(content, "utf8"));
  }

  async read(relativePath: string): Promise<DiagnosticsReadResult> {
    const content = this.files.get(relativePath);
    return content === undefined
      ? { content: null, mtimeMs: 0 }
      : { content, mtimeMs: 0 };
  }

  async list(relativeDir: string): Promise<readonly string[]> {
    const prefix = `${relativeDir}/`;
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix))
      .map((path) => path.slice(prefix.length))
      .filter((name) => !name.includes("/"));
  }

  async write(relativePath: string, content: Uint8Array): Promise<void> {
    this.files.set(relativePath, Buffer.from(content));
  }

  resolve(relativePath: string): string {
    return `D:/data/${relativePath}`;
  }
}

function service(
  io: MemoryIo,
  patch: { maxSourceBytes?: number; maxBundleBytes?: number } = {},
): DiagnosticsService {
  return new DiagnosticsService({
    io,
    environment: () => ENVIRONMENT,
    health: () => ({ overall: "pass" }),
    now: () => NOW,
    ...patch,
  });
}

/** 读取 zip 内全部条目；用于验证内容与脱敏。 */
function readZip(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 4 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const dataStart = nameStart + nameLength + extraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    const raw = method === 8 ? inflateRawSync(data) : data;
    entries.set(name, raw.toString("utf8"));
    offset = dataStart + compressedSize;
  }

  return entries;
}

describe("DiagnosticsService", () => {
  it("预览列出固定来源、排除项与范围", async () => {
    const io = new MemoryIo();
    io.put("logs/run-events.jsonl", "");
    const preview = await service(io).preview({ days: 1 });

    expect(preview.range.days).toBe(1);
    expect(preview.entries.map((entry) => entry.path)).toEqual([
      "logs/run-events.jsonl",
      "logs/kotana.log",
      "audit/control-audit.jsonl",
      "errors/recent-errors.jsonl",
    ]);
    expect(preview.excluded.some((item) => item.path.includes("credentials"))).toBe(
      true,
    );
    expect(preview.maxBytes).toBeGreaterThan(0);
  });

  it("导出 zip 并包含 manifest、环境、健康快照与 README", async () => {
    const io = new MemoryIo();
    io.put(
      "logs/run-events.jsonl",
      `${JSON.stringify({
        occurredAt: NOW.toISOString(),
        level: "error",
        eventType: "run.failed",
        payload: { apiKey: "sk-abcdefghijklmnopqrstuvwxyz", text: "正文" },
      })}\n`,
    );
    io.put(
      "logs/kotana.log",
      `[${NOW.toISOString()}] [error] token=1234567890 启动失败\n`,
    );
    io.put(
      "control/audit.jsonl",
      `${JSON.stringify({
        at: NOW.toISOString(),
        method: "chat.send",
        params: '{"text":"正文"}',
      })}\n`,
    );

    const result = await service(io).export({ days: 3 });
    const written = io.files.get("doctor/diagnostics-2026-12-09T10-00-00-000Z.zip");
    expect(written).toBeDefined();

    const zip = readZip(written!);
    expect(zip.has("manifest.json")).toBe(true);
    expect(zip.has("environment.json")).toBe(true);
    expect(zip.has("health/self-check.json")).toBe(true);
    expect(zip.has("README.txt")).toBe(true);
    expect(zip.has("logs/run-events.jsonl")).toBe(true);
    expect(zip.has("errors/recent-errors.jsonl")).toBe(true);

    expect(result.manifest.entries.length).toBe(4);
    expect(result.bytes).toBeGreaterThan(0);
    expect(zip.get("manifest.json")).not.toContain(
      "sk-abcdefghijklmnopqrstuvwxyz",
    );
    expect(zip.get("logs/run-events.jsonl")).not.toContain(
      "sk-abcdefghijklmnopqrstuvwxyz",
    );
    expect(zip.get("logs/run-events.jsonl")).not.toContain("正文");
    expect(zip.get("logs/kotana.log")).toContain("token=***");
  });

  it("损坏日志行被跳过，导出不中断", async () => {
    const io = new MemoryIo();
    io.put(
      "logs/run-events.jsonl",
      `{"occurredAt":"${NOW.toISOString()}","level":"info"}\nnot-json\n`,
    );
    io.put("logs/kotana.log", "没有时间戳的坏行\n");

    const result = await service(io).export({ days: 1 });
    const runEvents = result.entries.find(
      (entry) => entry.path === "logs/run-events.jsonl",
    );

    expect(result.bytes).toBeGreaterThan(0);
    expect(runEvents?.notes?.join(" ")).toContain("跳过");
  });

  it("按时间范围过滤旧日志", async () => {
    const io = new MemoryIo();
    io.put(
      "logs/run-events.jsonl",
      [
        JSON.stringify({
          occurredAt: "2026-01-01T00:00:00.000Z",
          level: "info",
        }),
        JSON.stringify({
          occurredAt: NOW.toISOString(),
          level: "info",
        }),
      ].join("\n"),
    );

    const result = await service(io).export({ days: 1 });
    const zip = readZip(
      io.files.get("doctor/diagnostics-2026-12-09T10-00-00-000Z.zip")!,
    );
    const lines = (zip.get("logs/run-events.jsonl") ?? "")
      .split("\n")
      .filter(Boolean);

    expect(lines.length).toBe(1);
    expect(lines[0]).toContain(NOW.toISOString());
  });

  it("超过单来源上限时保留最新内容并标记截断", async () => {
    const io = new MemoryIo();
    const lines = Array.from({ length: 50 }, (_, index) =>
      JSON.stringify({
        occurredAt: NOW.toISOString(),
        level: "info",
        index,
        note: "x".repeat(40),
      }),
    );
    io.put("logs/run-events.jsonl", lines.join("\n"));

    const result = await service(io, { maxSourceBytes: 300 }).export({ days: 1 });
    const entry = result.entries.find(
      (item) => item.path === "logs/run-events.jsonl",
    );

    expect(entry?.truncated).toBe(true);
    expect(entry?.bytes).toBeLessThanOrEqual(300);
  });

  it("拒绝超过最大天数的范围", async () => {
    const io = new MemoryIo();
    await expect(service(io).preview({ days: MAX_RANGE_DAYS + 1 })).rejects.toThrow(
      /1-14/,
    );
  });

  it("体积上限传达到预览与结果", async () => {
    const io = new MemoryIo();
    const preview = await service(io, { maxBundleBytes: 1234 }).preview({
      days: 1,
    });
    expect(preview.maxBytes).toBe(1234);
  });
});
