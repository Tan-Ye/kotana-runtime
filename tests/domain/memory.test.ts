import { describe, expect, it } from "vitest";
import {
  archiveMemory,
  createMemory,
  updateMemory,
} from "../../src/domain/memory.js";

describe("记忆领域模型", () => {
  it("创建 active 记忆并规范化内容和标签", () => {
    const memory = createMemory({
      id: "memory-001",
      type: "preference",
      content: "  用户喜欢喝茶  ",
      tags: ["饮食", " 饮食 ", ""],
      createdAt: "2026-11-20T04:00:00+08:00",
    });

    expect(memory).toEqual({
      id: "memory-001",
      type: "preference",
      content: "用户喜欢喝茶",
      status: "active",
      tags: ["饮食"],
      createdAt: "2026-11-19T20:00:00.000Z",
      updatedAt: "2026-11-19T20:00:00.000Z",
    });
  });

  it("更新记忆内容并保留未修改字段", () => {
    const memory = createMemory({
      id: "memory-002",
      type: "note",
      content: "原始内容",
      tags: ["旧标签"],
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    const updated = updateMemory(memory, {
      content: "  新内容  ",
      updatedAt: "2026-11-20T05:00:00+01:00",
    });

    expect(updated).toMatchObject({
      id: "memory-002",
      type: "note",
      content: "新内容",
      status: "active",
      tags: ["旧标签"],
      updatedAt: "2026-11-20T04:00:00.000Z",
    });
  });

  it("归档记忆但保留原始内容", () => {
    const memory = createMemory({
      id: "memory-003",
      content: "需要保留的事实",
      createdAt: "2026-11-20T04:00:00.000Z",
    });

    const archived = archiveMemory(memory, "2026-11-20T05:00:00+08:00");

    expect(archived).toMatchObject({
      id: "memory-003",
      content: "需要保留的事实",
      status: "archived",
      updatedAt: "2026-11-19T21:00:00.000Z",
    });
  });

  it("拒绝空记忆内容", () => {
    expect(() => createMemory({ content: "   " })).toThrow("记忆内容不能为空");
  });
});
