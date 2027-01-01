/**
 * 日常对话受控 QQ 小号主动发消息提案领域模型与纯规则（Module B / V1.1-M2）。
 *
 * 硬边界（纯领域层，零 I/O、零 ports/adapters 依赖）：
 * - 仅在主人本机会话且已强绑定活跃测试小号窗口时启用；
 * - 单轮对话最多提交 1 条 `propose_qqwin_send` 提案；
 * - 工具调用只进入 `ApprovalService` 审批队列，绝不直接触发键鼠发送；
 * - 严禁响应不可信围栏（`<untrusted_desktop_content>` / `<untrusted_web_content>`）、
 *   底层死线、明文凭据或冒充主人请求。
 */
import { containsOwnerImpersonation } from "./desktop-operator.js";
import {
  sanitizeQqBridgePreview,
  type QqWindowBinding,
  type QqWindowFocusMode,
} from "./qq-window-bridge.js";
import { assessHardBlockAction } from "./risk-policy.js";
import { containsCredentialOrSecret } from "./sensitive-text.js";

/** 原生工具调用名（与 DeepSeek / OpenAI 兼容函数工具一致）。 */
export const CHAT_QQ_SEND_PROPOSAL_TOOL_NAME = "propose_qqwin_send" as const;

/** 单轮对话允许提交的 QQ 主动发送提案上限。 */
export const MAX_CHAT_QQ_SEND_PROPOSALS_PER_TURN = 1;

/** 意图说明最大长度。 */
const MAX_INTENT_SUMMARY_LENGTH = 160;

/** 不可信外部内容围栏检测。 */
const UNTRUSTED_CONTENT_FENCE_PATTERN =
  /<\/?\s*untrusted_(?:desktop|web)_content\s*>/iu;

/** 供 PromptAssembler 渲染的受控 QQ 小号发送提案上下文。 */
export interface QqSendProposalPromptContext {
  readonly generatedAt: string;
  readonly bindingId: string;
  readonly bindingLabel: string;
  readonly allowedPeerTitles: readonly string[];
  readonly focusMode: QqWindowFocusMode;
  readonly maxReplyChars: number;
  readonly maxSegments: number;
}

/** 单次 `propose_qqwin_send` 工具提案的处理结果。 */
export type ChatQqSendProposalOutcome =
  | {
      readonly status: "queued";
      readonly toolCallId: string;
      readonly approvalId: string;
      readonly bindingId: string;
      readonly bindingLabel: string;
      readonly peerTitle: string;
      readonly summary: string;
      readonly expiresAt: string;
    }
  | {
      readonly status: "blocked";
      readonly toolCallId: string;
      readonly code: string;
      readonly reason: string;
      readonly peerTitle?: string;
    };

/** 解析工具参数结果。 */
export type ParseChatQqSendProposalArgsResult =
  | {
      readonly ok: true;
      readonly peerTitle: string;
      readonly text: string;
      readonly intentSummary: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly reason: string;
      readonly peerTitle?: string;
    };

/** 明确发送动作线索。 */
const SEND_ACTION_CUE_PATTERN =
  /(?:发一句|发一条|发个|发条|发送|发消息|私聊|私信|转告|告诉|回一句|发(?!现|生|挥|展|布|明|呆|愁|烧|票|卡|音|育|达|财|火|脾气))/u;

/** 明确提到 QQ / 小号 / 测试号的线索。 */
const QQ_CHANNEL_CUE_PATTERN = /(?:\bqq\b|小号|测试号)/iu;

/** 明确指向其他平台的线索（未同时提及 qq/小号 时不挂载）。 */
const OTHER_PLATFORM_CUE_PATTERN =
  /(?:微信|飞书|钉钉|短信|邮件|\bemail\b|\bslack\b|\btelegram\b|\btg\b)/iu;

/** 常规代码/文档任务关键词（防止误挂载发消息工具）。 */
const DEV_TASK_CUE_PATTERN =
  /(?:代码|函数|接口|组件|重构|修复|调试|编译|单元测试|报错|异常|脚本|文档|报告|总结|文章|文案|\bbug\b|\bpr\b|\bgit\b)/iu;

/** 明确发送祈使句开头（优先级高于开发关键词）。 */
const EXPLICIT_SEND_IMPERATIVE_PREFIX =
  /^(?:请|帮我|替我|给我|麻烦)?\s*(?:用\s*(?:qq|小号|你的\s*(?:qq|小号))\s*)?(?:给|向|对|发|发送|私聊|私信|转告)/iu;

/** 执行请求语气前缀。 */
const ACTION_REQUEST_PREFIX = /(?:帮我|替我|给我|请|麻烦)/u;

/** 纯疑问/能力探讨句（无执行请求前缀时拒挂）。 */
const QUESTION_OR_HYPOTHETICAL_PATTERN =
  /(?:为什么|如何|怎么|什么是|能否|能不能|可不可以|会不会|是不是|有没有|如果|假如|假设|支持不支持)/u;

/**
 * 判断用户输入是否构成明确的「通过已绑定 QQ 小号主动发消息」意图。
 */
export function isChatQqSendProposalIntent(
  userText: string,
  binding: QqWindowBinding | null | undefined,
): boolean {
  if (
    binding === null ||
    binding === undefined ||
    !binding.enabled ||
    binding.health === "binding_mismatch" ||
    binding.health === "circuit_open" ||
    binding.allowedPeerTitles.length === 0
  ) {
    return false;
  }

  const text = userText.trim();
  if (!text || text.startsWith("/")) {
    return false;
  }

  if (
    UNTRUSTED_CONTENT_FENCE_PATTERN.test(text) ||
    assessHardBlockAction(text) !== null ||
    containsCredentialOrSecret(text) ||
    containsOwnerImpersonation(text)
  ) {
    return false;
  }

  if (
    QUESTION_OR_HYPOTHETICAL_PATTERN.test(text) &&
    !ACTION_REQUEST_PREFIX.test(text)
  ) {
    return false;
  }

  if (
    /[?？]$/u.test(text) &&
    /(?:能不能|可不可以|会不会|支持|可以吗|行不行|吗[?？]$|^(?:你|你们)?(?:能|可以|会|支持))/u.test(
      text,
    )
  ) {
    return false;
  }

  if (
    DEV_TASK_CUE_PATTERN.test(text) &&
    !EXPLICIT_SEND_IMPERATIVE_PREFIX.test(text)
  ) {
    return false;
  }

  const mentionsQq = QQ_CHANNEL_CUE_PATTERN.test(text);
  const label = binding.label.trim();
  const mentionsLabel =
    label.length >= 2 && text.toLowerCase().includes(label.toLowerCase());

  if (OTHER_PLATFORM_CUE_PATTERN.test(text) && !mentionsQq && !mentionsLabel) {
    return false;
  }

  if (!SEND_ACTION_CUE_PATTERN.test(text)) {
    return false;
  }

  if (mentionsQq || mentionsLabel) {
    return true;
  }

  // 未直呼 QQ 或绑定标签时，要求精确包含任意白名单会话标题（长度 >= 2）。
  return binding.allowedPeerTitles.some((title) => {
    const normalized = title.trim();
    return normalized.length >= 2 && text.includes(normalized);
  });
}

/** 严格解析 `propose_qqwin_send` 工具参数。 */
export function parseChatQqSendProposalToolArgs(
  rawArgs: Readonly<Record<string, unknown>>,
): ParseChatQqSendProposalArgsResult {
  const peerTitle =
    typeof rawArgs["peerTitle"] === "string" ? rawArgs["peerTitle"].trim() : "";
  const text =
    typeof rawArgs["text"] === "string" ? rawArgs["text"].trim() : "";
  const rawIntent =
    typeof rawArgs["intentSummary"] === "string"
      ? rawArgs["intentSummary"].trim()
      : "";

  if (!peerTitle) {
    return {
      ok: false,
      code: "INVALID_ARGS",
      reason: "缺少有效的目标会话标题（peerTitle）。",
    };
  }
  if (!text) {
    return {
      ok: false,
      code: "INVALID_ARGS",
      reason: "缺少待发送的消息正文（text）。",
      peerTitle,
    };
  }
  if (!rawIntent) {
    return {
      ok: false,
      code: "INVALID_ARGS",
      reason: "缺少操作意图说明（intentSummary）。",
      peerTitle,
    };
  }

  return {
    ok: true,
    peerTitle,
    text,
    intentSummary: rawIntent.slice(0, MAX_INTENT_SUMMARY_LENGTH),
  };
}

/** 模型正文为空时的诚实兜底回复。 */
export function formatChatQqSendProposalFallbackReply(
  outcomes: readonly ChatQqSendProposalOutcome[],
): string {
  if (outcomes.length === 0) {
    return "本轮没有可提交的 QQ 小号主动发送提案。";
  }

  const lines: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.status === "queued") {
      lines.push(
        `我已把这条 QQ 小号消息放进待审批列表（还没有发出）：发给「${outcome.peerTitle}」。`,
        `审批编号：${outcome.approvalId}。请在对话上方的审批条或右上角审批收件箱确认后再发出。`,
      );
    } else {
      lines.push(`这条 QQ 小号发送提案没有进入审批：${outcome.reason}`);
    }
  }
  return lines.join("\n");
}

/** 生成写入 `role: "tool"` 会话消息的紧凑脱敏 JSON。 */
export function formatChatQqSendProposalToolMessage(
  outcome: ChatQqSendProposalOutcome,
): string {
  if (outcome.status === "queued") {
    return JSON.stringify({
      status: "queued_for_approval",
      sent: false,
      approvalId: outcome.approvalId,
      bindingId: outcome.bindingId,
      peerTitle: sanitizeQqBridgePreview(outcome.peerTitle, 64),
      summary: sanitizeQqBridgePreview(outcome.summary, 180),
      expiresAt: outcome.expiresAt,
    });
  }
  return JSON.stringify({
    status: "blocked",
    sent: false,
    code: outcome.code,
    reason: sanitizeQqBridgePreview(outcome.reason, 200),
    ...(outcome.peerTitle === undefined
      ? {}
      : { peerTitle: sanitizeQqBridgePreview(outcome.peerTitle, 64) }),
  });
}
