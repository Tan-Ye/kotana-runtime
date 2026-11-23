import { describe, expect, it } from "vitest";
import { InMemorySkillRegistry } from "../../../src/adapters/skills/in-memory-skill-registry.js";
import type { Skill } from "../../../src/domain/skill.js";

const timeSkill: Skill = {
  name: "time",
  version: "1.0.0",
  description: "时间相关能力",
  tools: [
    {
      name: "get_time",
      description: "获取当前时间",
      inputSchema: {
        type: "object",
        properties: { timezone: { type: "string" } },
      },
    },
  ],
};

describe("InMemorySkillRegistry", () => {
  it("支持注册、读取和列出技能", () => {
    const registry = new InMemorySkillRegistry();

    registry.register(timeSkill);

    expect(registry.get("time")).toEqual(timeSkill);
    expect(registry.list()).toEqual([timeSkill]);
  });

  it("可以按工具名称找到所属技能", () => {
    const registry = new InMemorySkillRegistry();
    registry.register(timeSkill);

    expect(registry.findTool("get_time")).toEqual({
      skillName: "time",
      tool: timeSkill.tools[0],
    });
    expect(registry.findTool("missing_tool")).toBeNull();
  });

  it("注销技能时同时移除其工具", () => {
    const registry = new InMemorySkillRegistry();
    registry.register(timeSkill);

    expect(registry.unregister("time")).toBe(true);
    expect(registry.get("time")).toBeNull();
    expect(registry.findTool("get_time")).toBeNull();
    expect(registry.unregister("time")).toBe(false);
  });

  it("拒绝重复技能名称", () => {
    const registry = new InMemorySkillRegistry();
    registry.register(timeSkill);

    expect(() => registry.register(timeSkill)).toThrow("技能已注册：time");
  });

  it("拒绝全局重复工具名称", () => {
    const registry = new InMemorySkillRegistry();
    registry.register(timeSkill);

    expect(() =>
      registry.register({
        name: "calendar",
        version: "1.0.0",
        tools: [{ name: "get_time", inputSchema: { type: "object" } }],
      }),
    ).toThrow("工具已注册：get_time");
  });

  it("拒绝同一技能内的重复工具名称", () => {
    const registry = new InMemorySkillRegistry();

    expect(() =>
      registry.register({
        name: "bad-skill",
        version: "1.0.0",
        tools: [
          { name: "duplicate", inputSchema: {} },
          { name: "duplicate", inputSchema: {} },
        ],
      }),
    ).toThrow("技能内工具名称重复：duplicate");
  });

  it("拒绝空的技能名称、版本和工具名称", () => {
    const registry = new InMemorySkillRegistry();

    expect(() =>
      registry.register({ name: " ", version: "1.0.0", tools: [] }),
    ).toThrow("技能名称不能为空");
    expect(() =>
      registry.register({ name: "no-version", version: " ", tools: [] }),
    ).toThrow("技能版本不能为空：no-version");
    expect(() =>
      registry.register({
        name: "no-tool-name",
        version: "1.0.0",
        tools: [{ name: " ", inputSchema: {} }],
      }),
    ).toThrow("工具名称不能为空");
  });

  it("在注册时拒绝无效的工具参数 Schema", () => {
    const registry = new InMemorySkillRegistry();

    expect(() =>
      registry.register({
        name: "bad-top-level-type",
        version: "1.0.0",
        tools: [{ name: "tool", inputSchema: { type: "string" } }],
      }),
    ).toThrow("工具参数 Schema 无效：tool：工具参数 Schema 的顶层 type 必须是 object");

    expect(() =>
      registry.register({
        name: "bad-required",
        version: "1.0.0",
        tools: [{ name: "tool", inputSchema: { required: "value" } }],
      }),
    ).toThrow("工具参数 Schema 无效：tool：工具参数 Schema 的 required 必须是字符串数组");

    expect(() =>
      registry.register({
        name: "bad-property",
        version: "1.0.0",
        tools: [
          {
            name: "tool",
            inputSchema: { properties: { value: { type: "date" } } },
          },
        ],
      }),
    ).toThrow("工具参数 Schema 无效：tool：参数 Schema 类型无效：value");
  });

  it("在注册时拒绝无效的超时和权限声明", () => {
    const registry = new InMemorySkillRegistry();

    expect(() =>
      registry.register({
        name: "bad-timeout",
        version: "1.0.0",
        tools: [{ name: "tool", timeoutMs: 0, inputSchema: {} }],
      }),
    ).toThrow("工具超时时间必须是正整数毫秒：tool");

    expect(() =>
      registry.register({
        name: "bad-permission",
        version: "1.0.0",
        tools: [
          {
            name: "tool",
            permissions: ["filesystem.delete" as never],
            inputSchema: {},
          },
        ],
      }),
    ).toThrow("工具权限无效：tool：filesystem.delete");
  });});
