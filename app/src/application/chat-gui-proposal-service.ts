/**
 * 日常对话受控 GUI 操作提案应用服务（Module 5）。
 *
 * 负责：
 * 1. 按双开关（enabled + allowChatProposals）、急停态、会话来源（禁 QQ / 禁外部联系人）与
 *    明确界面操作意图按条件挂载原生 `propose_gui_action` 工具定义；
 * 2. 校验模型发起的工具调用参数，硬拒 T3（submit_key / submit_click），并调用
 *    `DesktopOperatorService.queueChatProposal` 非阻塞提交至统一审批流。
 */
import {
  CHAT_GUI_ALLOWED_ACTION_KINDS,
  CHAT_GUI_PROPOSAL_TOOL_NAME,
  filterChatProposableGrants,
  isChatGuiProposalIntent,
  parseChatGuiProposalToolArgs,
  toGuiProposalGrantSummary,
  type ChatGuiProposalOutcome,
  type GuiProposalPromptContext,
} from "../domain/chat-gui-proposal.js";
import { GUI_ALLOWED_KEYS, type GuiWriteGrant } from "../domain/desktop-operator.js";
import type { MessageOrigin, MessageToolCall } from "../domain/message.js";
import type { ProviderToolDefinition } from "../ports/provider.js";
import type { DesktopOperatorService } from "./desktop-operator-service.js";

/** 单轮对话提案准备结果。 */
export interface PreparedChatGuiProposal {
  readonly promptContext: GuiProposalPromptContext;
  readonly tools: readonly ProviderToolDefinition[];
}

export interface PrepareChatGuiProposalInput {
  readonly userText: string;
  readonly origin?: MessageOrigin;
  readonly isExternalContact?: boolean;
}

export interface SubmitChatGuiProposalInput {
  readonly toolCall: MessageToolCall;
  readonly userText: string;
  readonly origin?: MessageOrigin;
  readonly sessionId: string;
  readonly runId: string;
}

export interface ChatGuiProposalServiceOptions {
  /** 惰性读取 DesktopOperatorService，便于适配运行时组装顺序。 */
  readonly getDesktopOperatorService: () => DesktopOperatorService | undefined;
  readonly now?: () => string;
}

export class ChatGuiProposalService {
  private readonly getDesktopOperatorService: () =>
    | DesktopOperatorService
    | undefined;
  private readonly now: () => string;

  constructor(options: ChatGuiProposalServiceOptions) {
    this.getDesktopOperatorService = options.getDesktopOperatorService;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * 为本轮对话按条件准备提案提示上下文与原生工具定义。
   *
   * 只有主人本机会话（cli/web）+ 双开关开启 + 非急停 + 存在活跃许可 +
   * 本轮用户明确提出桌面写操作意图时，才同时返回上下文与 `tools`。
   */
  async prepareForTurn(
    input: PrepareChatGuiProposalInput,
  ): Promise<PreparedChatGuiProposal | undefined> {
    if (
      input.isExternalContact === true ||
      (input.origin !== undefined &&
        input.origin !== "cli" &&
        input.origin !== "web")
    ) {
      return undefined;
    }
    const service = this.getDesktopOperatorService();
    if (!service) return undefined;

    let snapshot: Awaited<ReturnType<DesktopOperatorService["getSnapshot"]>>;
    try {
      snapshot = await service.getSnapshot();
    } catch {
      return undefined;
    }

    if (
      snapshot.paused ||
      !snapshot.settings.enabled ||
      !snapshot.settings.allowChatProposals
    ) {
      return undefined;
    }

    const proposableGrants = filterChatProposableGrants(snapshot.grants);
    if (proposableGrants.length === 0) {
      return undefined;
    }

    if (!isChatGuiProposalIntent(input.userText, proposableGrants)) {
      return undefined;
    }

    const promptContext: GuiProposalPromptContext = {
      generatedAt: this.now(),
      maxTextLength: snapshot.settings.maxTextLength,
      grants: proposableGrants.map(toGuiProposalGrantSummary),
    };
    const tool = buildProposeGuiActionProviderTool(
      proposableGrants,
      snapshot.settings.maxTextLength,
    );

    return {
      promptContext,
      tools: [tool],
    };
  }

  /** 校验模型发起的 `propose_gui_action` 工具调用，并提交至统一审批队列（非阻塞）。 */
  async submitToolProposal(
    input: SubmitChatGuiProposalInput,
  ): Promise<ChatGuiProposalOutcome> {
    const { toolCall } = input;
    const service = this.getDesktopOperatorService();

    if (toolCall.name !== CHAT_GUI_PROPOSAL_TOOL_NAME) {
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
      await service
        ?.recordChatProposalBlocked(
          `拒绝来自非本机入口（${input.origin}）的对话 GUI 提案`,
        )
        .catch(() => undefined);
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "REMOTE_ORIGIN_FORBIDDEN",
        reason: "日常对话 GUI 提案仅支持本机 cli/web 入口，不允许从外部或系统后台发起。",
      };
    }

    if (!service) {
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "SERVICE_UNAVAILABLE",
        reason: "当前环境未接入受控桌面操作服务。",
      };
    }

    const parsed = parseChatGuiProposalToolArgs(toolCall.arguments);
    if (!parsed.ok) {
      await service
        .recordChatProposalBlocked(
          `${parsed.code}：${parsed.reason}`,
          parsed.grantId,
        )
        .catch(() => undefined);
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: parsed.code,
        reason: parsed.reason,
        ...(parsed.grantId === undefined ? {} : { grantId: parsed.grantId }),
        ...(parsed.actionKind === undefined
          ? {}
          : { actionKind: parsed.actionKind }),
      };
    }

    try {
      const result = await service.queueChatProposal({
        grantId: parsed.grantId,
        action: parsed.action,
        origin: input.origin === "web" ? "web" : "cli",
        taskText: input.userText,
        taskId: `chat:${input.sessionId}:${input.runId}`,
      });

      if (result.status === "queued") {
        return {
          status: "queued",
          toolCallId: toolCall.id,
          approvalId: result.approvalRequest.id,
          grantId: result.grantId,
          grantLabel: result.grantLabel,
          tier: result.tier,
          actionKind: result.actionKind,
          summary: result.summary,
          expiresAt: result.approvalRequest.expiresAt,
        };
      }

      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: result.code,
        reason: result.reason,
        ...(result.grantId === undefined ? {} : { grantId: result.grantId }),
        ...(result.actionKind === undefined
          ? {}
          : { actionKind: result.actionKind }),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await service
        .recordChatProposalBlocked(message, parsed.grantId)
        .catch(() => undefined);
      return {
        status: "blocked",
        toolCallId: toolCall.id,
        code: "PROPOSAL_QUEUE_FAILED",
        reason: `提交待审批提案失败：${message}`,
        grantId: parsed.grantId,
        actionKind: parsed.action.kind,
      };
    }
  }
}

/** 构造严格约束的 `propose_gui_action` 原生函数工具定义。 */
export function buildProposeGuiActionProviderTool(
  proposableGrants: readonly GuiWriteGrant[],
  maxTextLength: number,
): ProviderToolDefinition {
  const grantIds = proposableGrants.map((grant) => grant.id);
  const availableKinds = new Set<string>();
  for (const grant of proposableGrants) {
    for (const action of grant.allowedActions) {
      if ((CHAT_GUI_ALLOWED_ACTION_KINDS as readonly string[]).includes(action)) {
        availableKinds.add(action);
      }
    }
  }
  const actionEnum =
    availableKinds.size > 0
      ? [...availableKinds]
      : [...CHAT_GUI_ALLOWED_ACTION_KINDS];

  return {
    name: CHAT_GUI_PROPOSAL_TOOL_NAME,
    description:
      "向主人提交一条待审批的受控桌面 GUI 原子操作提案（支持 T1 click/scroll、T2 type_text/hotkey 与许可明确放行的 T3 submit_key/submit_click）。调用此工具不会立即执行操作，只会进入审批队列等待主人批准；每轮对话最多调用 1 次。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["grantId", "actionKind", "intentSummary"],
      properties: {
        grantId: {
          type: "string",
          enum: grantIds,
          description: "已登记且处于活跃状态的目标操作许可 ID。",
        },
        actionKind: {
          type: "string",
          enum: actionEnum,
          description:
            "允许提案的动作类型（仅限许可明确包含的动作；提交键必须使用 submit_key，提交点击必须使用 submit_click）。",
        },
        intentSummary: {
          type: "string",
          description: "面向主人的简短操作意图说明（不含明文密码/密钥）。",
        },
        point: {
          type: "object",
          additionalProperties: false,
          required: ["unit", "x", "y"],
          description: "click / submit_click / scroll 的目标点坐标。",
          properties: {
            unit: { type: "string", enum: ["normalized", "pixels"] },
            x: { type: "number" },
            y: { type: "number" },
          },
        },
        button: {
          type: "string",
          enum: ["left", "right"],
          description: "click / submit_click 的鼠标按键（默认 left）。",
        },
        clickCount: {
          type: "integer",
          enum: [1, 2],
          description: "click / submit_click 的点击次数（默认 1）。",
        },
        deltaY: {
          type: "integer",
          description: "scroll 的垂直滚动量（正数向上，负数向下）。",
        },
        deltaX: {
          type: "integer",
          description: "scroll 的水平滚动量（默认 0）。",
        },
        text: {
          type: "string",
          maxLength: maxTextLength,
          description: "type_text 要键入的单行文本（不含换行、控制字符或敏感凭据）。",
        },
        key: {
          type: "string",
          enum: [...GUI_ALLOWED_KEYS],
          description:
            "hotkey 仅允许编辑/导航快捷键（不含 enter / ctrl+enter）；submit_key 仅允许 enter 或 ctrl+enter。",
        },
      },
    },
  };
}
