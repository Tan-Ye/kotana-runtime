import { describe, expect, it } from "vitest";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { createMemory } from "persistent-memory";
import { createTask } from "../../src/domain/task.js";

/** 固定时间，避免提示文本随运行时刻变化。 */
const NOW = "2026-11-23T00:00:00.000Z";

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

  it("渲染记忆短 ID、类型、日期与标签", () => {
    const memory = createMemory({
      id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      type: "preference",
      content: "用户喜欢在晚上写代码",
      tags: ["习惯"],
      createdAt: NOW,
    });

    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      memories: [memory],
    });

    expect(prompt).toContain("[a1b2c3d4]");
    expect(prompt).toContain("偏好");
    expect(prompt).toContain("2026-11-23");
    expect(prompt).toContain("用户喜欢在晚上写代码");
    expect(prompt).toContain("习惯");
    expect(prompt).not.toContain("a1b2c3d4-e5f6");
  });

  it("记忆注入按 token 预算动态分配，而不是写死条数", () => {
    const memories = Array.from({ length: 12 }, (_, index) =>
      createMemory({
        id: `memory-${String(index).padStart(2, "0")}-abcdef`,
        type: "note",
        content: `第 ${index} 条记忆，内容长度差不多，用来观察预算边界`,
        createdAt: NOW,
      }),
    );

    const tight = new LocalPromptAssembler({ memoryTokenBudget: 220 }).assemble({
      mode: "leisure",
      memories,
    });
    const loose = new LocalPromptAssembler({ memoryTokenBudget: 1_200 }).assemble({
      mode: "leisure",
      memories,
    });

    const countMemories = (prompt: string) =>
      prompt.split("\n").filter((line) => line.startsWith("- [")).length;

    expect(countMemories(tight)).toBeGreaterThan(0);
    expect(countMemories(tight)).toBeLessThan(countMemories(loose));
    expect(countMemories(loose)).toBe(12);
  });

  it("记忆预算不足时整段不出现，避免塞入半条记忆", () => {
    const memory = createMemory({
      id: "mem-budget",
      type: "fact",
      content: "用户住在杭州",
      createdAt: NOW,
    });
    const assembler = new LocalPromptAssembler({ memoryTokenBudget: 40 });

    const prompt = assembler.assemble({ mode: "leisure", memories: [memory] });

    expect(prompt).not.toContain("用户长期记忆");
    expect(prompt).not.toContain("用户住在杭州");
  });

  it("单条长记忆按预算截断，不挤占其他条目", () => {
    const long = createMemory({
      id: "mem-long-0001",
      type: "event",
      content: "很长的记忆".repeat(200),
      createdAt: NOW,
    });
    const short = createMemory({
      id: "mem-short-0002",
      type: "fact",
      content: "用户养了一只猫",
      createdAt: NOW,
    });

    const prompt = new LocalPromptAssembler({
      memoryTokenBudget: 400,
      maxMemoryTokens: 60,
    }).assemble({ mode: "leisure", memories: [long, short] });

    expect(prompt).toContain("…");
    expect(prompt).toContain("用户养了一只猫");
    expect(prompt.length).toBeLessThan(2_000);
  });

  it("摘要段注明生成时间与「以最近消息为准」", () => {
    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      conversationSummary: "用户决定周末去看海。",
      conversationSummaryAt: "2026-12-01T08:00:00.000Z",
    });

    expect(prompt).toContain("生成于 2026-12-01");
    expect(prompt).toContain("只覆盖更早的对话");
    expect(prompt).toContain("以最近消息为准");
  });

  it("固定输入生成稳定的系统提示快照", () => {
    const memory = createMemory({
      id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
      type: "preference",
      content: "用户喜欢在晚上写代码",
      tags: ["习惯"],
      createdAt: NOW,
    });
    const prompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      sessionKind: "companion",
      memories: [memory],
      conversationSummary: "用户提到最近睡不好。",
      conversationSummaryAt: "2026-12-01T08:00:00.000Z",
    });

    expect(prompt).toMatchSnapshot();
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
});
