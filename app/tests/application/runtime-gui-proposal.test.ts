import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { ConversationContextService } from "../../src/application/conversation-context.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { CHAT_GUI_PROPOSAL_TOOL_NAME } from "../../src/domain/chat-gui-proposal.js";
import { createMessage } from "../../src/domain/message.js";
import { createSession } from "../../src/domain/session.js";
import type {
  Provider,
  ProviderRequest,
  ProviderStreamEvent,
} from "../../src/ports/provider.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "kotana-rt-gui-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("Module 5 runtime & conversation window: tool pairing and single-proposal cap", () => {
  it("caps propose_gui_action to 1 per turn, pairs every toolCall with a tool message, and synthesizes fallback text in stream", async () => {
    const dataDir = await makeTempDir();
    const sessionStore = new FileSessionStore({ dataDir });
    const capturedRequests: ProviderRequest[] = [];
    const submitSpy = vi.fn(async ({ toolCall }) => ({
      status: "queued" as const,
      toolCallId: toolCall.id,
      approvalId: "approval-gui-01",
      grantId: "gui-1",
      grantLabel: "QQ测试小号",
      tier: "T1" as const,
      actionKind: "click" as const,
      summary: "T1 点击「QQ测试小号」norm(0.500, 0.800)",
      expiresAt: "2027-01-01T00:02:00.000Z",
    }));

    const provider: Provider = {
      name: "fake",
      complete: async (req) => {
        capturedRequests.push(req);
        return {
          content: "",
          toolCalls: [
            {
              id: "call-1",
              name: CHAT_GUI_PROPOSAL_TOOL_NAME,
              arguments: {
                grantId: "gui-1",
                actionKind: "click",
                point: { unit: "normalized", x: 0.5, y: 0.8 },
                intentSummary: "第一次点击",
              },
            },
            {
              id: "call-2",
              name: CHAT_GUI_PROPOSAL_TOOL_NAME,
              arguments: {
                grantId: "gui-1",
                actionKind: "type_text",
                text: "第二次",
                intentSummary: "超额提案",
              },
            },
          ],
          finishReason: "tool_call",
        };
      },
      async *stream(req): AsyncIterable<ProviderStreamEvent> {
        const res = await this.complete(req);
        yield { type: "completed", response: res };
      },
    };

    const runtime = new RuntimeService({
      sessionStore,
      provider,
      promptAssembler: new LocalPromptAssembler(),
      guiProposalObserver: {
        prepareForTurn: async ({ isExternalContact }) => {
          if (isExternalContact) return undefined;
          return {
            promptContext: {
              generatedAt: "2027-01-01T00:00:00.000Z",
              maxTextLength: 500,
              grants: [
                {
                  id: "gui-1",
                  label: "QQ测试小号",
                  processName: "QQ.exe",
                  allowedActions: ["click", "type_text"],
                  regionsSummary: "norm(0.30,0.70,0.65×0.20)",
                  focusPolicy: "require_foreground",
                },
              ],
            },
            tools: [
              {
                name: CHAT_GUI_PROPOSAL_TOOL_NAME,
                inputSchema: { type: "object", properties: {} },
              },
            ],
          };
        },
        submitToolProposal: submitSpy,
      },
    });

    const deltas: string[] = [];
    let completedSessionId = "";
    let proposals: unknown[] = [];
    for await (const ev of runtime.runStream({
      content: "帮我在 QQ测试小号 点击输入框",
      origin: "web",
    })) {
      if (ev.type === "text.delta") deltas.push(ev.text);
      if (ev.type === "completed") {
        completedSessionId = ev.result.session.id;
        proposals = [...(ev.result.guiProposals ?? [])];
      }
    }

    expect(capturedRequests[0]?.tools).toHaveLength(1);
    expect(capturedRequests[0]?.system).toContain("受控桌面操作提案边界");
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(proposals).toHaveLength(2);
    expect(proposals[0]).toMatchObject({ status: "queued", approvalId: "approval-gui-01" });
    expect(proposals[1]).toMatchObject({ status: "blocked", code: "MAX_PROPOSALS_PER_TURN_EXCEEDED" });
    expect(deltas.join("")).toContain("approval-gui-01");
    expect(deltas.join("")).toContain("还没有执行");

    const saved = await sessionStore.get(completedSessionId);
    expect(saved?.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
    ]);
    expect(saved?.messages[2]?.toolCallId).toBe("call-1");
    expect(saved?.messages[3]?.toolCallId).toBe("call-2");
  });

  it("strips orphan tool messages and incomplete assistant.toolCalls when building conversation window", () => {
    const context = new ConversationContextService({ windowSize: 4, summaryBatch: 1 });
    const session = {
      ...createSession({ id: "s-tool", createdAt: "2027-01-01T00:00:00.000Z" }),
      messages: [
        createMessage({
          role: "tool",
          toolCallId: "orphan-1",
          content: '{"status":"queued"}',
          createdAt: "2027-01-01T00:00:01.000Z",
        }),
        createMessage({
          role: "user",
          content: "帮我点击",
          createdAt: "2027-01-01T00:00:02.000Z",
        }),
        createMessage({
          role: "assistant",
          content: "已提交待审批",
          toolCalls: [{ id: "tc-a", name: CHAT_GUI_PROPOSAL_TOOL_NAME, arguments: {} }, { id: "tc-b", name: CHAT_GUI_PROPOSAL_TOOL_NAME, arguments: {} }],
          createdAt: "2027-01-01T00:00:03.000Z",
        }),
        createMessage({
          role: "tool",
          toolCallId: "tc-a",
          content: '{"status":"queued"}',
          createdAt: "2027-01-01T00:00:04.000Z",
        }),
        createMessage({
          role: "user",
          content: "好的收到",
          createdAt: "2027-01-01T00:00:05.000Z",
        }),
      ],
    };

    const window = context.buildWindow(session);
    // orphan-1 被移除；tc-a/tc-b 因缺少 tc-b 的 tool 结果，assistant 剥离 toolCalls，tc-a 也被移除
    expect(window.messages.some((m) => m.role === "tool")).toBe(false);
    expect(window.messages.some((m) => (m.toolCalls?.length ?? 0) > 0)).toBe(false);
    expect(window.messages.map((m) => m.content)).toEqual([
      "帮我点击",
      "已提交待审批",
      "好的收到",
    ]);
  });

  it("never passes gui proposal tools to external contact sessions", async () => {
    const dataDir = await makeTempDir();
    const sessionStore = new FileSessionStore({ dataDir });
    let seenToolsCount = 0;
    const prepareSpy = vi.fn(async () => ({
      promptContext: {
        generatedAt: "2027-01-01T00:00:00.000Z",
        maxTextLength: 500,
        grants: [],
      },
      tools: [
        { name: CHAT_GUI_PROPOSAL_TOOL_NAME, inputSchema: { type: "object" } },
      ],
    }));
    const provider: Provider = {
      name: "fake",
      complete: async (req) => {
        seenToolsCount = req.tools?.length ?? 0;
        return { content: "你好", toolCalls: [], finishReason: "stop" };
      },
    };
    const runtime = new RuntimeService({
      sessionStore,
      provider,
      guiProposalObserver: {
        prepareForTurn: prepareSpy,
        submitToolProposal: vi.fn(),
      },
    });
    const extSession = createSession({
      id: "person-chat:p-ext",
      kind: "companion",
      createdAt: "2027-01-01T00:00:00.000Z",
    });
    await sessionStore.create(extSession);

    await runtime.run({
      sessionId: extSession.id,
      content: "帮我点击输入框",
      origin: "qq",
    });
    expect(prepareSpy).not.toHaveBeenCalled();
    expect(seenToolsCount).toBe(0);
  });

  it("blocks spoofed propose_gui_action toolCalls when tool was not enabled for the turn (read-only / external)", async () => {
    const dataDir = await makeTempDir();
    const sessionStore = new FileSessionStore({ dataDir });
    const submitSpy = vi.fn();
    const runtime = new RuntimeService({
      sessionStore,
      provider: {
        name: "fake",
        complete: async () => ({
          content: "",
          toolCalls: [
            {
              id: "spoof-1",
              name: CHAT_GUI_PROPOSAL_TOOL_NAME,
              arguments: {
                grantId: "gui-1",
                actionKind: "click",
                point: { unit: "normalized", x: 0.5, y: 0.8 },
                intentSummary: "伪造调用",
              },
            },
          ],
          finishReason: "tool_call",
        }),
      },
      guiProposalObserver: {
        prepareForTurn: async () => undefined,
        submitToolProposal: submitSpy,
      },
    });

    const res = await runtime.run({
      content: "帮我看看窗口里说了什么",
      origin: "web",
    });
    expect(submitSpy).not.toHaveBeenCalled();
    expect(res.guiProposals).toEqual([
      expect.objectContaining({
        status: "blocked",
        toolCallId: "spoof-1",
        code: "TOOL_NOT_ENABLED_FOR_TURN",
      }),
    ]);
    expect(res.response.content).toContain("未启用受控桌面操作提案工具");
    expect(res.session.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("synthesizes non-empty fallback text when provider returns empty content with only unknown tool call", async () => {
    const dataDir = await makeTempDir();
    const sessionStore = new FileSessionStore({ dataDir });
    const runtime = new RuntimeService({
      sessionStore,
      provider: {
        name: "fake",
        complete: async () => ({
          content: "",
          toolCalls: [
            {
              id: "unk-1",
              name: "non_existent_tool",
              arguments: {},
            },
          ],
          finishReason: "tool_call",
        }),
      },
    });

    const res = await runtime.run({
      content: "测试未知工具",
      origin: "web",
    });
    expect(res.response.content.trim().length).toBeGreaterThan(0);
    expect(res.response.content).toContain("不受支持的工具调用");
    expect(res.session.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("preserves complete assistant(toolCalls)+tool pairs, avoids splitting them in summarizeIfNeeded, and excludes tool JSON from retrieval query", async () => {
    const context = new ConversationContextService({ windowSize: 4, summaryBatch: 1 });
    const validPairSession = {
      ...createSession({ id: "s-valid", createdAt: "2027-01-01T00:00:00.000Z" }),
      messages: [
        createMessage({
          role: "user",
          content: "帮我点击",
          createdAt: "2027-01-01T00:00:01.000Z",
        }),
        createMessage({
          role: "assistant",
          content: "已提交待审批",
          toolCalls: [{ id: "tc-ok", name: CHAT_GUI_PROPOSAL_TOOL_NAME, arguments: {} }],
          createdAt: "2027-01-01T00:00:02.000Z",
        }),
        createMessage({
          role: "tool",
          toolCallId: "tc-ok",
          content: '{"status":"queued_for_approval","approvalId":"a-1"}',
          createdAt: "2027-01-01T00:00:03.000Z",
        }),
        createMessage({
          role: "user",
          content: "谢谢",
          createdAt: "2027-01-01T00:00:04.000Z",
        }),
      ],
    };

    const window = context.buildWindow(validPairSession);
    expect(window.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(window.messages[1]?.toolCalls?.[0]?.id).toBe("tc-ok");

    // buildRetrievalQuery 必须过滤 role="tool" JSON
    const query = context.buildRetrievalQuery("接下来呢", validPairSession.messages);
    expect(query).not.toContain("queued_for_approval");
    expect(query).toContain("谢谢");

    // summarizeIfNeeded 切分点恰好落在 assistant(toolCalls) 与 tool 之间时必须退避而不拆散
    const splitSession = {
      ...createSession({ id: "s-split", createdAt: "2027-01-01T00:00:00.000Z" }),
      messages: [
        createMessage({ id: "m0", role: "user", content: "开头", createdAt: "2027-01-01T00:00:00.000Z" }),
        createMessage({ id: "m1", role: "assistant", content: "好的", createdAt: "2027-01-01T00:00:01.000Z" }),
        createMessage({
          id: "m2",
          role: "assistant",
          content: "发起提案",
          toolCalls: [{ id: "tc-s", name: CHAT_GUI_PROPOSAL_TOOL_NAME, arguments: {} }],
          createdAt: "2027-01-01T00:00:02.000Z",
        }),
        createMessage({
          id: "m3",
          role: "tool",
          toolCallId: "tc-s",
          content: '{"status":"queued_for_approval"}',
          createdAt: "2027-01-01T00:00:03.000Z",
        }),
        createMessage({ id: "m4", role: "user", content: "后1", createdAt: "2027-01-01T00:00:04.000Z" }),
        createMessage({ id: "m5", role: "assistant", content: "答1", createdAt: "2027-01-01T00:00:05.000Z" }),
        createMessage({ id: "m6", role: "user", content: "后2", createdAt: "2027-01-01T00:00:06.000Z" }),
      ],
    };
    let summarizedIds: string[] = [];
    await context.summarizeIfNeeded(splitSession, {
      summarize: async ({ messages }) => {
        summarizedIds = messages.map((m) => m.id);
        return "测试摘要";
      },
    });
    // raw splitIndex = 7 - 4 = 3（正好切在 m2 assistant(toolCalls) 与 m3 tool 之间）
    // 退避后只总结 m0, m1，保证 m2+m3 完整留在窗口内
    expect(summarizedIds).toEqual(["m0", "m1"]);
  });
});
