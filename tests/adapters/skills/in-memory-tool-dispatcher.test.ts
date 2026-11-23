import { describe, expect, it } from "vitest";
import { InMemorySkillRegistry } from "../../../src/adapters/skills/in-memory-skill-registry.js";
import { InMemoryToolDispatcher } from "../../../src/adapters/skills/in-memory-tool-dispatcher.js";
import type { Skill } from "../../../src/domain/skill.js";

/** 创建最小工具调用。 */
function createCall(name: string) {
  return { id: `call-${name}`, name, arguments: {} };
}

describe("InMemoryToolDispatcher", () => {
  it("成功查找、校验并执行工具", async () => {
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "time",
      version: "1.0.0",
      tools: [
        {
          name: "get_time",
          inputSchema: {
            type: "object",
            required: ["timezone"],
            properties: { timezone: { type: "string" } },
            additionalProperties: false,
          },
          handler: (input) => `当前时区：${input.timezone}`,
        },
      ],
    });
    const dispatcher = new InMemoryToolDispatcher(registry);

    await expect(
      dispatcher.dispatch({
        id: "call-001",
        name: "get_time",
        arguments: { timezone: "Asia/Shanghai" },
      }),
    ).resolves.toEqual({
      callId: "call-001",
      toolName: "get_time",
      ok: true,
      output: "当前时区：Asia/Shanghai",
    });
  });

  it("工具不存在时返回结构化错误", async () => {
    const dispatcher = new InMemoryToolDispatcher(
      new InMemorySkillRegistry(),
    );

    await expect(
      dispatcher.dispatch({
        id: "call-001",
        name: "missing_tool",
        arguments: {},
      }),
    ).resolves.toEqual({
      callId: "call-001",
      toolName: "missing_tool",
      ok: false,
      error: {
        code: "TOOL_NOT_FOUND",
        message: "工具未注册：missing_tool",
      },
    });
  });

  it("缺少必填参数时不执行工具", async () => {
    let called = false;
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "test",
      version: "1.0.0",
      tools: [
        {
          name: "required_tool",
          inputSchema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "string" } },
          },
          handler: () => {
            called = true;
            return "不应执行";
          },
        },
      ],
    });

    const result = await new InMemoryToolDispatcher(registry).dispatch({
      id: "call-002",
      name: "required_tool",
      arguments: {},
    });

    expect(result.error?.code).toBe("INVALID_ARGUMENTS");
    expect(called).toBe(false);
  });

  it("参数类型错误时返回错误", async () => {
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "test",
      version: "1.0.0",
      tools: [
        {
          name: "typed_tool",
          inputSchema: {
            type: "object",
            properties: { count: { type: "integer" } },
          },
          handler: () => "ok",
        },
      ],
    });

    const result = await new InMemoryToolDispatcher(registry).dispatch({
      id: "call-003",
      name: "typed_tool",
      arguments: { count: 1.5 },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_ARGUMENTS" },
    });
  });

  it("没有执行函数时返回错误", async () => {
    const registry = new InMemorySkillRegistry();
    const skill: Skill = {
      name: "metadata-only",
      version: "1.0.0",
      tools: [{ name: "describe", inputSchema: { type: "object" } }],
    };
    registry.register(skill);

    await expect(
      new InMemoryToolDispatcher(registry).dispatch({
        id: "call-004",
        name: "describe",
        arguments: {},
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "HANDLER_NOT_FOUND" },
    });
  });

  it("执行函数抛异常时返回包装后的错误", async () => {
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "failing",
      version: "1.0.0",
      tools: [
        {
          name: "fail",
          inputSchema: { type: "object" },
          handler: () => {
            throw new Error("底层错误");
          },
        },
      ],
    });

    await expect(
      new InMemoryToolDispatcher(registry).dispatch({
        id: "call-005",
        name: "fail",
        arguments: {},
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: "EXECUTION_FAILED",
        message: "工具执行失败：底层错误",
      },
    });
  });

  it("工具超时后返回 TIMEOUT，并向工具发出取消信号", async () => {
    let aborted = false;
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "slow",
      version: "1.0.0",
      tools: [
        {
          name: "wait_forever",
          inputSchema: { type: "object" },
          handler: (_input, context) =>
            new Promise((resolve) => {
              context.signal.addEventListener("abort", () => {
                aborted = true;
                resolve("已取消");
              });
            }),
        },
      ],
    });

    const result = await new InMemoryToolDispatcher(registry, {
      timeoutMs: 10,
    }).dispatch(createCall("wait_forever"));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "TIMEOUT" },
    });
    expect(aborted).toBe(true);
  });

  it("收到外部取消信号后不再继续等待工具", async () => {
    let aborted = false;
    const controller = new AbortController();
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "cancel",
      version: "1.0.0",
      tools: [
        {
          name: "wait_cancel",
          inputSchema: { type: "object" },
          handler: (_input, context) =>
            new Promise((resolve) => {
              context.signal.addEventListener("abort", () => {
                aborted = true;
                resolve("已取消");
              });
            }),
        },
      ],
    });

    const pending = new InMemoryToolDispatcher(registry, {
      timeoutMs: 1_000,
    }).dispatch(createCall("wait_cancel"), { signal: controller.signal });
    controller.abort();

    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "CANCELLED" },
    });
    expect(aborted).toBe(true);
  });

  it("调用开始前已取消时不执行工具", async () => {
    let called = false;
    const controller = new AbortController();
    controller.abort();
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "cancelled-before-start",
      version: "1.0.0",
      tools: [
        {
          name: "never_run",
          inputSchema: { type: "object" },
          handler: () => {
            called = true;
            return "不应执行";
          },
        },
      ],
    });

    await expect(
      new InMemoryToolDispatcher(registry).dispatch(createCall("never_run"), {
        signal: controller.signal,
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "CANCELLED" },
    });
    expect(called).toBe(false);
  });

  it("未获允许的工具权限在执行前被拒绝", async () => {
    let called = false;
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "filesystem",
      version: "1.0.0",
      tools: [
        {
          name: "write_file",
          permissions: ["filesystem.write"],
          inputSchema: { type: "object" },
          handler: () => {
            called = true;
            return "不应执行";
          },
        },
      ],
    });

    await expect(
      new InMemoryToolDispatcher(registry).dispatch(createCall("write_file")),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(called).toBe(false);
  });

  it("显式授予权限后才允许副作用工具执行", async () => {
    const registry = new InMemorySkillRegistry();
    registry.register({
      name: "filesystem",
      version: "1.0.0",
      tools: [
        {
          name: "read_file",
          permissions: ["filesystem.read"],
          inputSchema: { type: "object" },
          handler: (_input, context) => context.permissions.join(","),
        },
      ],
    });

    await expect(
      new InMemoryToolDispatcher(registry, {
        allowedPermissions: ["filesystem.read"],
      }).dispatch(createCall("read_file")),
    ).resolves.toMatchObject({
      ok: true,
      output: "filesystem.read",
    });
  });
});
