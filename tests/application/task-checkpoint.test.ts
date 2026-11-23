import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileRuntimeStateStore } from "../../src/adapters/persistence/file-runtime-state-store.js";
import { ModeTaskService } from "../../src/application/mode-task-service.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { attachCheckpoint, createTask } from "../../src/domain/task.js";

describe("任务恢复检查点", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "kotana-task-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("暂停时写入检查点并落到运行时状态文件", async () => {
    const service = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const task = await service.createTask({ title: "整理本周开发日志" });
    await service.startTask(task.id);

    const paused = await service.pauseTask(task.id, "写完周一到周三，剩周四和周五");

    expect(paused.status).toBe("paused");
    expect(paused.checkpoint?.summary).toBe("写完周一到周三，剩周四和周五");

    const raw = await readFile(join(dataDir, "runtime", "state.json"), "utf8");
    expect(raw).toContain("写完周一到周三");
    expect(raw).toContain("recordedAt");
  });

  it("重启后仍能读到暂停任务和检查点", async () => {
    const first = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const task = await first.createTask({ title: "补架构文档" });
    await first.startTask(task.id);
    await first.pauseTask(task.id, "写完 0002 的前两节");

    const restarted = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const reloaded = await restarted.getTask(task.id);

    expect(reloaded.status).toBe("paused");
    expect(reloaded.checkpoint?.summary).toBe("写完 0002 的前两节");
  });

  it("恢复为 running 时保留检查点", async () => {
    const service = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const task = await service.createTask({ title: "重构存储层" });
    await service.startTask(task.id);
    await service.pauseTask(task.id, "改完 session store");
    const resumed = await service.resumeTask(task.id);

    expect(resumed.status).toBe("running");
    expect(resumed.checkpoint?.summary).toBe("改完 session store");
  });

  it("空白检查点不会覆盖已有内容", async () => {
    const service = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const task = await service.createTask({ title: "写测试" });
    await service.startTask(task.id);
    await service.pauseTask(task.id, "写了三个用例");
    await service.resumeTask(task.id);

    const paused = await service.pauseTask(task.id, "   ");

    expect(paused.checkpoint?.summary).toBe("写了三个用例");
  });

  it("pending 任务不能直接暂停", async () => {
    const service = new ModeTaskService({
      stateStore: new FileRuntimeStateStore({ dataDir }),
    });
    const task = await service.createTask({ title: "还没开始" });

    await expect(service.pauseTask(task.id, "硬写")).rejects.toThrow(
      /不允许将任务从 pending/,
    );
  });

  it("装配器把检查点写进提示", () => {
    const paused = attachCheckpoint(
      {
        ...createTask({ title: "整理开发日志", status: "running" }),
        status: "paused",
      },
      "差最后一段总结",
    );
    const prompt = new LocalPromptAssembler().assemble({
      mode: "work",
      tasks: [paused],
    });

    expect(prompt).toContain("上次停在这里：差最后一段总结");
  });

  it("只有 running 与 paused 任务允许记录检查点", () => {
    const completed = {
      ...createTask({ title: "已结束" }),
      status: "completed" as const,
    };

    expect(() => attachCheckpoint(completed, "再记一笔")).toThrow(
      /只有在进行中或已暂停/,
    );
  });
});
