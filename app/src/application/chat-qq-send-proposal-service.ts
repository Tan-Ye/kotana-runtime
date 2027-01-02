/**
 * 日常对话受控 QQ 小号主动发消息提案应用服务（Module B / V1.1-M2）。
 *
 * 负责：
 * 1. 在主人本机会话（cli/web）+ 非急停 + QQ 窗口桥接已开启且活跃绑定 + 明确发送意图时，
 *    按条件挂载严格约束的原生工具 `propose_qqwin_send`（`peerTitle` 枚举限定在精确白名单）；
 * 2. 校验模型工具调用参数并调用 `QqWindowBridgeService.queueChatSendProposal` 非阻塞提交至审批队列。
 */
import {
  CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
  isChatQqSendProposalIntent,
  parseChatQqSendProposalToolArgs,
  type ChatQqSendProposalOutcome,
  type QqSendProposalPromptContext,
} from "../domain/chat-qq-send-proposal.js";
import type { QqWindowBinding } from "../domain/qq-window-bridge.js";
import type { MessageOrigin, MessageToolCall } from "../domain/message.js";
import type { ProviderToolDefinition } from "../ports/provider.js";
import type { QqWindowBridgeService } from "./qq-window-bridge-service.js";

/** 单轮对话 QQ 主动发送提案准备结果。 */
export interface PreparedChatQqSendProposal {
  readonly promptContext: QqSendProposalPromptContext;
  readonly tools: readonly ProviderToolDefinition[];
}

export interface PrepareChatQqSendProposalInput {
  readonly userText: string;
  readonly origin?: MessageOrigin;
  readonly isExternalContact?: boolean;
}

export interface SubmitChatQqSendProposalInput {
  readonly toolCall: MessageToolCall;
  readonly userText: string;
  readonly origin?: MessageOrigin;
  readonly sessionId: string;
  readonly runId: string;
}

export interface ChatQqSendProposalServiceOptions {
  /** 惰性读取 QqWindowBridgeService，便于适配运行时组装顺序。 */
  readonly getQqWindowBridgeService: () => QqWindowBridgeService | undefined;
  readonly now?: () => string;
}

export class ChatQqSendProposalService {
  private readonly getQqWindowBridgeService: () =>
    | QqWindowBridgeService
    | undefined;
  private readonly now: () => string;

  constructor(options: ChatQqSendProposalServiceOptions) {
    this.getQqWindowBridgeService = options.getQqWindowBridgeService;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 按条件为本轮对话准备 `propose_qqwin_send` 工具与边界提示上下文。 */
  async prepareForTurn(
    input: PrepareChatQqSendProposalInput,
  ): Promise<PreparedChatQqSendProposal | undefined> {
    if (
      input.isExternalContact === true ||
      (input.origin !== undefined &&
        input.origin !== "cli" &&
        input.origin !== "web")
    ) {
      return undefined;
    }
    const service = this.getQqWindowBridgeService();
    if (!service) return undefined;

    let snapshot: Awaited<ReturnType<QqWindowBridgeService["getSnapshot"]>>;
    try {
      snapshot = await service.getSnapshot();
    } catch {
      return undefined;
    }

    const binding = snapshot.binding;
    if (
      snapshot.paused ||
      !snapshot.settings.enabled ||
      binding === null ||
      !binding.enabled ||
      binding.health === "binding_mismatch" ||
      binding.health === "circuit_open" ||
      binding.allowedPeerTitles.length === 0
    ) {
      return undefined;
    }

    if (!isChatQqSendProposalIntent(input.userText, binding)) {
      return undefined;
    }

    const promptContext: QqSendProposalPromptContext = {
      generatedAt: this.now(),
      bindingId: binding.id,
      bindingLabel: binding.label,
      allowedPeerTitles: binding.allowedPeerTitles,
      focusMode: snapshot.settings.focusMode,
      maxReplyChars: snapshot.settings.maxReplyChars,
      maxSegments: snapshot.settings.maxSegments,
    };

    const tool = buildProposeQqWinSendProviderTool(
      binding,
      snapshot.settings.maxReplyChars,
      snapshot.settings.maxSegments,
    );

    return {
      promptContext,
      tools: [tool],
    };
  }

  /** 校验模型发起的 `propose_qqwin_send` 工具调用，并提交至统一审批队列（非阻塞）。 */
  async submitToolProposal(
    input: SubmitChatQqSendProposalInput,
  ): Promise<ChatQqSendProposalOutcome> {
    const { toolCall } = input;
    if (toolCall.name !== CHAT_QQ_SEND_PROPOSAL_TOOL_NAME) {
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "UNKNOWN_TOOL",
        reason: `不支持的工具调用：${toolCall.name}`,
      };
    }

    if (
      input.origin !== undefined &&
      input.origin !== "cli" &&
      input.origin !== "web"
    ) {
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "REMOTE_ORIGIN_FORBIDDEN",
        reason: "QQ 小号主动发送提案仅支持本机 cli/web 入口，不允许从外部或系统后台发起。",
      };
    }

    const service = this.getQqWindowBridgeService();
    if (!service) {
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "SERVICE_UNAVAILABLE",
        reason: "当前环境未接入 QQ 窗口私聊桥接服务。",
      };
    }

    const parsed = parseChatQqSendProposalToolArgs(toolCall.arguments);
    if (!parsed.ok) {
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: parsed.code,
        reason: parsed.reason,
        ...(parsed.peerTitle === undefined
          ? {}
          : { peerTitle: parsed.peerTitle }),
      };
    }

    try {
      const result = await service.queueChatSendProposal({
        peerTitle: parsed.peerTitle,
        text: parsed.text,
        intentSummary: parsed.intentSummary,
        origin: input.origin === "web" ? "web" : "cli",
        taskText: input.userText,
        taskId: `chat:${input.sessionId}:${input.runId}`,
      });

      if (result.status === "queued") {
        return {
          status: "queued",
          toolCallId: toolCall.id,
          approvalId: result.approvalRequest.id,
          bindingId: result.bindingId,
          bindingLabel: result.bindingLabel,
          peerTitle: result.peerTitle,
          summary: result.summary,
          expiresAt: result.approvalRequest.expiresAt,
        };
      }

      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: result.code,
        reason: result.reason,
        ...(result.peerTitle === undefined
          ? {}
          : { peerTitle: result.peerTitle }),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "PROPOSAL_QUEUE_FAILED",
        reason: `提交 QQ 小号主动发送提案失败：${message}`,
        peerTitle: parsed.peerTitle,
      };
    }
  }
}

/** 构造严格约束的 `propose_qqwin_send` 原生函数工具定义。 */
export function buildProposeQqWinSendProviderTool(
  binding: QqWindowBinding,
  maxReplyChars: number,
  maxSegments: number,
): ProviderToolDefinition {
  const maxTotalChars = Math.max(40, maxReplyChars * maxSegments);
  return {
    name: CHAT_QQ_SEND_PROPOSAL_TOOL_NAME,
    description:
      "向主人提交一条通过已强绑定 QQ 测试小号窗口主动发送消息的待审批提案。调用此工具不会立即发出消息，只会进入审批队列等待主人批准；每轮对话最多调用 1 次。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["peerTitle", "text", "intentSummary"],
      properties: {
        peerTitle: {
          type: "string",
          enum: [...binding.allowedPeerTitles],
          description: "允许主动发送的精确会话标题（必须与白名单完全一致）。",
        },
        text: {
          type: "string",
          maxLength: maxTotalChars,
          description:
            "要发送的纯文本消息正文（不含明文密码/密钥/令牌，不含冒充主人表述）。",
        },
        intentSummary: {
          type: "string",
          description: "面向主人的简短发送意图说明。",
        },
      },
    },
  };
}
