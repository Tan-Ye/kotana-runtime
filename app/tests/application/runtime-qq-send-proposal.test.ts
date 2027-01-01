import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileActiveSessionStore } from "../../src/adapters/persistence/file-active-session-store.js";
import { FileSessionStore } from "../../src/adapters/persistence/file-session-store.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { SessionService } from "../../src/application/session-service.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { CHAT_QQ_SEND_PROPOSAL_TOOL_NAME } from "../../src/domain/chat-qq-send-proposal.js";

describe("RuntimeService + propose_qqwin_send", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      await rm(dirs.pop()!, { recursive: true, force: true });
    }
  });

  async function createHarness() {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "kotana-rt-qqsend-"));
    dirs.push(dataDir);
    const sessionStore = new FileSessionStore({ dataDir });
    const sessionService = new SessionService({
      sessionStore,
      activeSessionStore: new FileActiveSessionStore({ dataDir }),
    });
    const session = await sessionService.getActive();
    const prepareForTurn = vi.fn(async () => ({
      promptContext: {
        generatedAt: "2027-01-01T00:00:00.000Z",
        bindingId: "qqwin-1",
        bindingLabel: "QQ测试小号",
        allowedPeerTitles: ["夜,太朦胧"],
        focusMode: "queue_wait" as const,
        maxReplyChars: 360,
        maxSegments: 3,
      },
      tools: [
        {
          name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
          description: "send",
          inputSchema: { type: "object" },
        },
      ],
    }));
    const submitToolProposal = vi.fn(async ({ toolCall }) => ({
      status: "queued" as const,
      toolCallId: toolCall.id,
      approvalId: "ap-qq-1",
      bindingId: "qqwin-1",
      bindingLabel: "QQ测试小号",
      peerTitle: "夜,太朦胧",
      summary: "QQ 小号发消息给「夜,太朦胧」",
      expiresAt: "2027-01-01T00:01:30.000Z",
    }));
    let capturedSystem: string | undefined;
    const providerComplete = vi.fn(async (request: { system?: string }) => {
      capturedSystem = request.system;
      return {
        content: "",
        toolCalls: [
          {
            id: "tc-1",
            name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
            arguments: {
              peerTitle: "夜,太朦胧",
              text: "晚安",
              intentSummary: "发晚安",
            },
          },
          {
            id: "tc-2",
            name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
            arguments: {
              peerTitle: "夜,太朦胧",
              text: "第二条",
              intentSummary: "超上限测试",
            },
          },
        ],
        finishReason: "tool_call" as const,
      };
    });
    const runtimeService = new RuntimeService({
      sessionStore,
      sessionService,
      promptAssembler: new LocalPromptAssembler(),
      qqSendProposalObserver: { prepareForTurn, submitToolProposal },
      provider: { name: "fake", complete: providerComplete },
    });
    return {
      runtimeService,
      sessionId: session.id,
      prepareForTurn,
      submitToolProposal,
      providerComplete,
      getCapturedSystem: () => capturedSystem,
    };
  }

  it("单轮最多提交 1 条 propose_qqwin_send，配对写入 role=tool 且补充诚实兜底回复", async () => {
    const h = await createHarness();
    const res = await h.runtimeService.run({
      sessionId: h.sessionId,
      content: "帮我用 QQ 小号给夜,太朦胧发一句晚安",
      origin: "cli",
    });

    expect(h.prepareForTurn).toHaveBeenCalledTimes(1);
    expect(h.submitToolProposal).toHaveBeenCalledTimes(1);
    expect(res.qqSendProposals).toHaveLength(2);
    expect(res.qqSendProposals?.[0]?.status).toBe("queued");
    expect(res.qqSendProposals?.[1]).toMatchObject({
      status: "blocked",
      code: "MAX_PROPOSALS_PER_TURN_EXCEEDED",
    });
    expect(res.response.content).toContain("还没有发出");
    expect(res.response.content).toContain("ap-qq-1");
    const toolMessages = res.session.messages.filter((m) => m.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(h.getCapturedSystem()).toContain("受控 QQ 小号主动发消息提案边界");
  });

  it("isolateUntrustedInput=true 时彻底跳过 propose_qqwin_send 挂载与执行", async () => {
    const h = await createHarness();
    const res = await h.runtimeService.run({
      sessionId: h.sessionId,
      content: "帮我用 QQ 小号给夜,太朦胧发一句晚安",
      origin: "qq",
      isolateUntrustedInput: true,
    });
    expect(h.prepareForTurn).not.toHaveBeenCalled();
    expect(h.submitToolProposal).not.toHaveBeenCalled();
    expect(res.qqSendProposals?.[0]).toMatchObject({
      status: "blocked",
      code: "TOOL_NOT_ENABLED_FOR_TURN",
    });
  });
});
