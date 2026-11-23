import { describe, expect, it } from "vitest";
import {
  createRuntimeCommand,
  type RuntimeCommand,
} from "../../src/domain/runtime-command.js";

describe("运行命令提案领域模型", () => {
  it("创建模式切换命令", () => {
    const command = createRuntimeCommand({
      id: "command-001",
      kind: "mode.switch",
      mode: "work",
    });

    expect(command).toEqual({
      id: "command-001",
      kind: "mode.switch",
      mode: "work",
    });
  });

  it("规范化创建任务命令的标题和说明", () => {
    const command = createRuntimeCommand({
      kind: "task.create",
      title: "  整理运行日志  ",
      description: "  检查今天的日志  ",
    });

    expect(command).toMatchObject({
      kind: "task.create",
      title: "整理运行日志",
      description: "检查今天的日志",
    });
    expect(command.id).toBeTruthy();
  });

  it("规范化任务操作命令的任务 ID", () => {
    const command: RuntimeCommand = createRuntimeCommand({
      id: "command-002",
      kind: "task.pause",
      taskId: " task-001 ",
    });

    expect(command).toEqual({
      id: "command-002",
      kind: "task.pause",
      taskId: "task-001",
    });
  });

  it("创建、更新和归档记忆命令", () => {
    const createCommand = createRuntimeCommand({
      id: "command-memory-001",
      kind: "memory.create",
      type: "preference",
      content: "  用户喜欢喝茶  ",
      tags: [" 饮食 ", "饮食", ""],
      metadata: { source: "user" },
    });
    const updateCommand = createRuntimeCommand({
      id: "command-memory-002",
      kind: "memory.update",
      memoryId: " memory-001 ",
      content: "  用户喜欢绿茶  ",
    });
    const archiveCommand = createRuntimeCommand({
      id: "command-memory-003",
      kind: "memory.archive",
      memoryId: " memory-001 ",
    });

    expect(createCommand).toEqual({
      id: "command-memory-001",
      kind: "memory.create",
      type: "preference",
      content: "用户喜欢喝茶",
      tags: ["饮食"],
      metadata: { source: "user" },
    });
    expect(updateCommand).toEqual({
      id: "command-memory-002",
      kind: "memory.update",
      memoryId: "memory-001",
      content: "用户喜欢绿茶",
    });
    expect(archiveCommand).toEqual({
      id: "command-memory-003",
      kind: "memory.archive",
      memoryId: "memory-001",
    });
  });

  it("拒绝空标题、空任务 ID 和无效记忆命令", () => {
    expect(() =>
      createRuntimeCommand({ kind: "task.create", title: "   " }),
    ).toThrow("创建任务命令的标题不能为空");
    expect(() =>
      createRuntimeCommand({ kind: "task.resume", taskId: "   " }),
    ).toThrow("task.resume 命令的 taskId 不能为空");
    expect(() =>
      createRuntimeCommand({ kind: "memory.create", content: "   " }),
    ).toThrow("创建记忆命令的 content 不能为空");
    expect(() =>
      createRuntimeCommand({ kind: "memory.update", memoryId: "memory-001" }),
    ).toThrow("memory.update 命令至少需要一个更新字段");
    expect(() =>
      createRuntimeCommand({
        kind: "memory.archive",
        memoryId: "   ",
      }),
    ).toThrow("memory.archive 命令的 memoryId 不能为空");
  });
});
