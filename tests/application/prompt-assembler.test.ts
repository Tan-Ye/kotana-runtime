import { describe, expect, it } from "vitest";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { createMemory } from "../../src/domain/memory.js";
import { createTask } from "../../src/domain/task.js";
import type { Skill } from "../../src/domain/skill.js";

/** 固定时间，避免提示文本随运行时刻变化。 */
const NOW = "2026-11-23T00:00:00.000Z";

/** 构造一个最小技能。 */
function skill(input: Partial<Skill> & Pick<Skill, "name">): Skill {
  return {
    name: input.name,
    version: input.version ?? "1.0.0",
    tools: input.tools ?? [],
    ...(input.description ? { description: input.description } : {}),
    ...(input.modes ? { modes: input.modes } : {}),
    ...(input.instructions ? { instructions: input.instructions } : {}),
  };
}

describe("LocalPromptAssembler", () => {
  it("长期聊天不注入工作任务", () => {
    const task = createTask({ id: "t-chat", title: "不应打扰聊天", createdAt: NOW });
    const prompt = new LocalPromptAssembler().assemble({
      mode: "work",
      sessionKind: "companion",
      tasks: [task],
    });

    expect(prompt).toContain("长期保留的一对一聊天");
    expect(prompt).not.toContain("不应打扰聊天");
    expect(prompt).not.toContain("当前模式：工作");
  });

  it("总是写入人格与休闲模式说明", () => {
    const prompt = new LocalPromptAssembler().assemble({ mode: "leisure" });

    expect(prompt).toContain("大肥鱼");
    expect(prompt).toContain("当前模式：休闲");
    expect(prompt).not.toContain("当前模式：工作");
  });

  it("工作模式切换到任务优先的措辞", () => {
    const prompt = new LocalPromptAssembler().assemble({ mode: "work" });

    expect(prompt).toContain("当前模式：工作");
    expect(prompt).toContain("任务优先");
  });

  it("渲染记忆正文与类型标签", () => {
    const memory = createMemory({
      id: "mem-1",
      type: "preference",
      content: "用户喜欢在晚上写代码",
      tags: ["习惯"],
      createdAt: NOW,
    });

    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      memories: [memory],
    });

    expect(prompt).toContain("用户喜欢在晚上写代码");
    expect(prompt).toContain("[preference]");
    expect(prompt).toContain("习惯");
  });

  it("只列出进行中和暂停的任务", () => {
    const running = createTask({ id: "t-1", title: "整理开发日志", createdAt: NOW });
    const paused = createTask({ id: "t-2", title: "写周报", createdAt: NOW });
    const completed = createTask({ id: "t-3", title: "买咖啡", createdAt: NOW });

    const pausedTask = { ...paused, status: "paused" as const };
    const runningTask = { ...running, status: "running" as const };
    const completedTask = { ...completed, status: "completed" as const };

    const prompt = new LocalPromptAssembler().assemble({
      mode: "work",
      tasks: [runningTask, pausedTask, completedTask],
    });

    expect(prompt).toContain("整理开发日志");
    expect(prompt).toContain("写周报（已暂停）");
    expect(prompt).not.toContain("买咖啡");
  });

  it("按模式过滤技能，并跳过没有指令的技能", () => {
    const leisureSkill = skill({
      name: "闲聊",
      instructions: "用轻松的口气回应。",
    });
    const workSkill = skill({
      name: "项目复盘",
      modes: ["work"],
      instructions: "先列事实再下结论。",
    });
    const silentSkill = skill({ name: "空技能" });

    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      skills: [leisureSkill, workSkill, silentSkill],
    });

    expect(prompt).toContain("闲聊");
    expect(prompt).toContain("用轻松的口气回应。");
    expect(prompt).not.toContain("项目复盘");
    expect(prompt).not.toContain("空技能");
  });

  it("声明空模式数组的技能永不生效", () => {
    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      skills: [skill({ name: "停用技能", modes: [], instructions: "不该出现。" })],
    });

    expect(prompt).not.toContain("停用技能");
  });
});
