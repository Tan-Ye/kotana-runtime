import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileRunLogger } from "../../../src/adapters/logging/file-run-logger.js";
import { createRunLogEvent } from "../../../src/domain/run-log.js";

// 记录测试创建的临时目录，确保测试结束后不残留日志文件。
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建一个独立的临时数据目录。 */
async function createTemporaryDataDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-run-logger-"));
  temporaryDirectories.push(directory);
  return directory;
}

/** 创建测试用的运行日志事件。 */
function createEvent(
  eventType: "run.started" | "message.appended" | "tool.completed",
  runId: string,
  options: { sessionId?: string; taskId?: string } = {},
) {
  return createRunLogEvent({
    eventType,
    runId,
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...(options.taskId ? { taskId: options.taskId } : {}),
    occurredAt: "2026-11-20T04:00:00.000Z",
  });
}

describe("FileRunLogger", () => {
  it("追加 JSONL 日志并按条件查询", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logger = new FileRunLogger({ dataDir });
    const first = createEvent("run.started", "run-001", {
      sessionId: "session-001",
    });
    const second = createEvent("message.appended", "run-001", {
      sessionId: "session-001",
    });
    const third = createEvent("tool.completed", "run-002", {
      sessionId: "session-002",
      taskId: "task-001",
    });

    await logger.append(first);
    await logger.append(second);
    await logger.append(third);

    await expect(logger.query()).resolves.toEqual([first, second, third]);
    await expect(logger.query({ runId: "run-001" })).resolves.toEqual([
      first,
      second,
    ]);
    await expect(logger.query({ sessionId: "session-002" })).resolves.toEqual([
      third,
    ]);
    await expect(logger.query({ taskId: "task-001" })).resolves.toEqual([
      third,
    ]);
    await expect(
      logger.query({ eventType: "message.appended" }),
    ).resolves.toEqual([second]);
  });

  it("同一实例的并发追加不会交错，并保持调用顺序", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logger = new FileRunLogger({ dataDir });
    const events = Array.from({ length: 20 }, (_, index) =>
      createEvent("message.appended", `run-${index}`),
    );

    await Promise.all(events.map((event) => logger.append(event)));

    await expect(logger.query()).resolves.toEqual(events);
  });

  it("日志文件不存在时查询返回空数组", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logger = new FileRunLogger({ dataDir });

    await expect(logger.query()).resolves.toEqual([]);
  });

  it("保存为 JSON Lines 文件", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logger = new FileRunLogger({ dataDir });
    const event = createEvent("run.started", "run-001");

    await logger.append(event);

    const content = await readFile(
      join(dataDir, "logs", "run-events.jsonl"),
      "utf8",
    );
    expect(content).toBe(`${JSON.stringify(event)}\n`);
  });

  it("发现损坏的 JSON 行时抛出错误", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logsDir = join(dataDir, "logs");
    await mkdir(logsDir, { recursive: true });
    await new FileRunLogger({ dataDir }).query();
    await writeFile(join(logsDir, "run-events.jsonl"), "不是 JSON\n", "utf8");

    await expect(new FileRunLogger({ dataDir }).query()).rejects.toThrow(
      "运行日志文件不是有效 JSON",
    );
  });

  it("发现结构无效的 JSON 行时抛出错误", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logsDir = join(dataDir, "logs");
    await mkdir(logsDir, { recursive: true });
    await new FileRunLogger({ dataDir }).query();
    await writeFile(
      join(logsDir, "run-events.jsonl"),
      `${JSON.stringify({ schemaVersion: 1 })}\n`,
      "utf8",
    );

    await expect(new FileRunLogger({ dataDir }).query()).rejects.toThrow(
      "运行日志事件格式无效",
    );
  });

  it("超过单文件上限时轮转，并把历史文件数量控制在给定范围", async () => {
    const dataDir = await createTemporaryDataDirectory();
    const logger = new FileRunLogger({
      dataDir,
      maxBytesPerFile: 200,
      maxRotatedFiles: 2,
    });

    const event = createEvent("run.started", "run-rotation");
    for (let index = 0; index < 12; index += 1) {
      await logger.append({ ...event, eventId: `event-${index}` });
    }

    const entries = await readdir(join(dataDir, "logs"));
    const rotated = entries.filter(
      (name) =>
        name !== "run-events.jsonl" &&
        name.startsWith("run-events.") &&
        name.endsWith(".jsonl"),
    );

    expect(rotated.length).toBeLessThanOrEqual(2);
    expect(entries).toContain("run-events.jsonl");

    // 轮转之后当前文件里仍然只放得下少量事件。
    const current = await new FileRunLogger({ dataDir, maxBytesPerFile: 200 }).query();
    expect(current.length).toBeGreaterThan(0);
    expect(current.length).toBeLessThan(12);
  });
});



