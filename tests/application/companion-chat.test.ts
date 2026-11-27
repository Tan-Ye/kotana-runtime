import { describe, expect, it } from "vitest";
import { FakeProvider } from "../../src/adapters/providers/fake-provider.js";
import { InMemorySkillRegistry } from "../../src/adapters/skills/in-memory-skill-registry.js";
import { InMemoryToolDispatcher } from "../../src/adapters/skills/in-memory-tool-dispatcher.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { createCompanionSession } from "../../src/domain/session.js";
import { createModeState } from "../../src/domain/mode.js";
import { createRuntimeState } from "../../src/domain/runtime-state.js";
import { createTask } from "../../src/domain/task.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

const NOW = "2026-11-24T00:00:00.000Z";

describe("长期聊天会话", () => {
  it("不把工作模式和工作任务带入 Provider 上下文", async () => {
    const provider = new FakeProvider({
      responses: [{ content: "我在这里。", toolCalls: [], finishReason: "stop" }],
    });
    const sessionStore = new InMemorySessionStore();
    const companion = createCompanionSession({ createdAt: NOW });
    await sessionStore.create(companion);
    const task = createTask({ id: "task-work", title: "正在进行的工作", createdAt: NOW });
    const state = createRuntimeState({
      mode: createModeState({ mode: "work", changedAt: NOW }),
      tasks: [{ ...task, status: "running" }],
      updatedAt: NOW,
    });
    const service = new RuntimeService({
      sessionStore,
      provider,
      skillRegistry: new InMemorySkillRegistry(),
      toolDispatcher: new InMemoryToolDispatcher(new InMemorySkillRegistry()),
      runtimeStateReader: { getState: async () => state },
      promptAssembler: new LocalPromptAssembler(),
      now: () => NOW,
    });

    await service.run({ sessionId: companion.id, content: "今天感觉不错" });

    const request = provider.requests[0];
    expect(request?.system).toContain("长期保留的一对一聊天");
    expect(request?.system).not.toContain("正在进行的工作");
    expect(request?.metadata?.runtimeContext).toBeUndefined();
  });
});
