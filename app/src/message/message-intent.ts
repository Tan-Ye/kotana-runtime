import { createMessage } from "../domain/message.js";
import {
  containsCredentialOrSecret,
  redactSensitiveCredentials,
} from "../domain/sensitive-text.js";
import type { MemoryType } from "persistent-memory";
import type { Provider } from "../ports/provider.js";

/** 一条输入的用途：普通聊天或派给下属的任务。 */
export type MessageIntentKind = "chat" | "task";

/** 模型对一条输入的判断结果。 */
export interface MessageIntent {
  /** 输入用途。 */
  readonly kind: MessageIntentKind;
  /** task 模式下用于执行的任务文字；聊天模式为空字符串。 */
  readonly task: string;
  /** 值得长期保留的关键词；没有时为空数组。 */
  readonly keywords: readonly string[];
  /** 值得写入长期记忆的一句话；空字符串表示不记。 */
  readonly memory: string;
  /** 记忆分类；模型未给出时按 note 处理。 */
  readonly memoryType: MemoryType;
}

/** 分类时的调用上下文；包含用量记录维度与最近几轮对话历史。 */
export interface MessageIntentContext {
  readonly channel?: import("../domain/message.js").MessageOrigin | "system";
  readonly sessionId?: string;
  /** 最近几轮对话历史（不含当前输入），用于理解承接上文的回复。 */
  readonly recentMessages?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
}

/** 输入意图分类端口。 */
export interface MessageIntentClassifier {
  /** 判断一条输入是聊天还是任务，并提取关键词与记忆内容。 */
  classify(text: string, context?: MessageIntentContext): Promise<MessageIntent>;
}

/** 模型分类器的依赖。 */
export interface ModelMessageIntentClassifierOptions {
  /** 用于判断的模型 Provider。 */
  readonly provider: Provider;
  /** 当前时间函数，测试时可以注入固定时间。 */
  readonly now?: () => string;
}

/** 明确的动手请求开头；命中后不必再依赖模型判断。 */
const EXPLICIT_TASK_PREFIX =
  /^(?:请|帮我|麻烦|给我|去|帮忙)?\s*(?:打开|启动|运行|访问|浏览|写|编写|实现|修复|重构|创建|新建|生成|整理|总结|汇总|翻译|润色|分析|调研|对比|检查|安装|部署|删除|修改|更新|补上|补一个)/u;

/** 「把……整理成……」这类祈使句同样是明确任务。 */
const EXPLICIT_BA_TASK =
  /^(?:请|帮我|麻烦|给我|帮忙)?\s*把.{0,24}(?:整理|总结|汇总|翻译|润色|写成|改成|生成|转成|归纳)/u;

/** 疑问或回顾叙述仍交给模型，避免把闲聊误判成任务。 */
const NON_TASK_SIGNAL = /[?？]|吗|怎么|为什么|如何|能不能|可不可以|是否|了/u;

/**
 * 识别不需要模型判断的明确任务。
 *
 * 能力示例使用普通话术（如「打开计算器」「写一个函数」），这些祈使句
 * 必须稳定进入派活链路，否则用户点了示例却只得到聊天回复。疑问句、
 * 过去时叙述等仍返回 null，由模型分类器处理。
 */
export function detectExplicitTaskIntent(text: string): MessageIntent | null {
  const trimmed = text.trim();

  // URL 里的 `?` 或片段不应被当成疑问句信号。
  const withoutUrls = trimmed.replace(/https?:\/\/\S+/giu, " ");

  if (trimmed === "" || NON_TASK_SIGNAL.test(withoutUrls)) {
    return null;
  }

  if (!EXPLICIT_TASK_PREFIX.test(trimmed) && !EXPLICIT_BA_TASK.test(trimmed)) {
    return null;
  }

  return {
    kind: "task",
    task: trimmed,
    keywords: [],
    memory: "",
    memoryType: "note",
  };
}

/** 允许的记忆分类。 */
const MEMORY_TYPES: readonly MemoryType[] = [
  "fact",
  "preference",
  "instruction",
  "event",
  "note",
];

/** 纯键值数据项（如 `qq:3908296207`、`id=1001`）。 */
const KV_ENTRY_PATTERN =
  /^[a-zA-Z0-9_\u4e00-\u9fff.-]{1,24}\s*[:=：]\s*\S+$/u;

/** 纯数字 ID 或纯邮箱地址。 */
const PURE_ID_OR_EMAIL =
  /^(?:\d{4,}|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})$/u;

/** 简短承接/确认语（无独立可执行任务含义）。 */
const SHORT_ACKNOWLEDGEMENT =
  /^(?:好|好的|好呀|好吧|行|行吧|可以|嗯|嗯嗯|哦|是的|是啊|没问题|知道了|了解|收到|给你|拿去|试试|试试看|去吧|同意|算了|不用了|谢谢|多谢|拜拜|再见|OK|ok|okay|yes|no|sure|done)[。！!~.…，,]*$/iu;

/** 原话中的可执行动作线索（用于防止改写回退误派活）。 */
const ACTIONABLE_REQUEST_PREFIX =
  /^(?:请|帮我|麻烦|给我|帮忙|替我|去)/u;

const ACTIONABLE_VERB =
  /弄一下|搞一下|处理一下|做一下|打开|启动|运行|访问|浏览|写|编写|实现|修复|修改|重构|创建|新建|生成|整理|总结|汇总|翻译|润色|分析|调研|对比|检查|测试|部署|更新|补上|补一个/u;

/**
 * 判断输入是否为明显不可自动派活的对话/数据输入。
 *
 * 命中后应直接进入普通对话由 Kotana 自行回应，不调用意图分类派活给外部执行者：
 * - 含明文密码、口令、API Key、Token 等敏感凭据；
 * - 纯键值数据负载（如 `qq:3908296207,password:ds123456`、`id=1001,name=foo`）；
 * - 纯数字 ID / 纯邮箱；
 * - 简短确认或附和语（如「好的」「给你」「试试」）。
 */
export function isNonDispatchableChatInput(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return true;
  }

  // 含明文凭据/密钥的内容绝不自动派活给外部执行者。
  if (containsCredentialOrSecret(trimmed)) {
    return true;
  }

  if (PURE_ID_OR_EMAIL.test(trimmed) || SHORT_ACKNOWLEDGEMENT.test(trimmed)) {
    return true;
  }

  if (
    !/https?:\/\//iu.test(trimmed) &&
    detectExplicitTaskIntent(trimmed) === null
  ) {
    const parts = trimmed
      .split(/[,，;；\n]+/u)
      .map((item) => item.trim())
      .filter(Boolean);
    if (parts.length > 0 && parts.every((part) => KV_ENTRY_PATTERN.test(part))) {
      return true;
    }
  }

  return false;
}

/**
 * 判断用户原话本身是否包含明确的动手请求信号。
 *
 * 当意图分类器的改写结果被风险策略阻断时，仅当原话自身确实像任务请求
 * 才允许按原话继续派活；否则应退回普通对话，避免把上下文数据或短回复误派活。
 */
export function hasActionableTaskCue(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || isNonDispatchableChatInput(trimmed)) {
    return false;
  }
  if (detectExplicitTaskIntent(trimmed) !== null) {
    return true;
  }
  return (
    ACTIONABLE_REQUEST_PREFIX.test(trimmed) || ACTIONABLE_VERB.test(trimmed)
  );
}

/**
 * 分流器的系统提示。
 *
 * 只要求模型输出一个紧凑 JSON，避免把聊天人格带进判断；
 * 关键词与记忆都要求克制，防止把闲聊写进长期记忆。
 */
const INTENT_SYSTEM_PROMPT = [
  "你是 Kotana 的输入分流器，只做客观分类，不扮演 Kotana，不执行任务。",
  "输入中可能包含 <recent_dialogue>（只读的最近对话摘录）与 <current_user_input>（用户最新一句话）。你只判断 <current_user_input> 属于 chat 还是 task。",
  "",
  "对话连续性最高准则（优先于一切任务猜测）：",
  "- 如果 <recent_dialogue> 中上一轮 Kotana 正在向用户提问、确认意愿、讨论条件或索要信息/账号/参数，而 <current_user_input> 是在回应或提供该信息，必须归 chat。",
  "- 简短附和/确认（如「好的」「行」「你试试」「给你」）、纯信息/键值数据/账号密码提供、脱离 <recent_dialogue> 无法独立理解的短句，或拿不准时，一律归 chat。",
  "- 涉及 Kotana 自身身份、自主生活、社交权限、给 Kotana 绑定/登录账号（QQ/微信等）、边界探讨，以及承接上文让 Kotana 自己扫描本机已安装软件或询问实时公开信息/解读指定网页链接（对话层内置只读联网与只读扫描），一律归 chat。",
  "",
  "task 的真实执行边界：",
  "- task 会剥离全部聊天上下文，交给看不到对话历史的外部无状态工具（dsh / Claude Code / 豆包）或单次启动动作执行。",
  "- 只有当 <current_user_input> 本身独立、明确要求以下两类动作之一时才归 task：",
  "  (a) 明确要求「打开/启动」本机某个软件或网址；",
  "  (b) 明确要求交付独立的代码/脚本开发、构建运维、文档写作或数据处理成果。",
  "- 严禁归 task：桌面客户端窗口操控（如用账号密码登录 QQ/微信客户端、点击界面、收发聊天消息）、涉及 Kotana 自身社交账号的对话、纯键值数据或账号凭据。严禁仅凭上文语境脑补改写外部派活工单。",
  "",
  "同时提取：",
  "- keywords：仅当这句话包含值得长期记住的信息时，给出 1-5 个中文关键词；否则给空数组。",
  "- memory：仅当这句话包含值得长期记住的事实、偏好、习惯或明确指令时，写成一句不超过 60 字的陈述；否则给空字符串。严禁把密码、口令、API Key、Token、Cookie 等任何敏感凭据写入 memory 或 keywords。",
  "- memoryType：fact、preference、instruction、event、note 之一。",
  "- task：task 时写清楚要做什么并保留关键约束；chat 时为空字符串。",
  "",
  "只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释：",
  '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"note"}',
].join("\n");

/** 转义与分流边界标签同名的标签文本，防止对话内容破坏提示词结构。 */
function escapeIntentFenceTags(text: string): string {
  return text.replace(
    /<(\/?)(recent_dialogue|current_user_input)>/giu,
    (_full, slash: string, tag: string) => `＜${slash}${tag}＞`,
  );
}

/**
 * 构造发送给意图分类器的单条 `user` 消息正文。
 *
 * 将历史对话包裹在 `<recent_dialogue>` 只读摘录块内，避免把第一人称聊天散文
 * 作为 `role: "assistant"` 多轮消息喂给分类器引发角色混淆；
 * 同时对历史内容脱敏凭据并转义边界同名标签。
 */
export function buildIntentClassifierPromptInput(
  text: string,
  recentMessages: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[] = [],
): string {
  const trimmed = text.trim();
  const recent = recentMessages
    .slice(-4)
    .filter((item) => item.content.trim().length > 0);

  if (recent.length === 0) {
    return trimmed;
  }

  const lines = recent.map((item) => {
    const speaker = item.role === "assistant" ? "Kotana" : "用户";
    const safeHistory = escapeIntentFenceTags(
      redactSensitiveCredentials(item.content),
    );
    return `${speaker}：${clipIntentContext(safeHistory, 480)}`;
  });

  return [
    "<recent_dialogue>",
    ...lines,
    "</recent_dialogue>",
    "",
    "<current_user_input>",
    escapeIntentFenceTags(trimmed),
    "</current_user_input>",
  ].join("\n");
}

/**
 * 用模型判断输入用途的分类器。
 *
 * 这是一次独立的轻量模型调用：分类失败时由调用方回退到普通聊天，
 * 不阻断会话，也不会把失败当成任务。
 */
export class ModelMessageIntentClassifier implements MessageIntentClassifier {
  private readonly provider: Provider;
  private readonly now: () => string;

  /** 创建模型分类器。 */
  constructor(options: ModelMessageIntentClassifierOptions) {
    this.provider = options.provider;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 判断一条输入。 */
  async classify(
    text: string,
    context: MessageIntentContext = {},
  ): Promise<MessageIntent> {
    const trimmed = text.trim();

    if (!trimmed) {
      throw new Error("待判断的输入不能为空");
    }

    const nowIso = this.now();
    const promptInput = buildIntentClassifierPromptInput(
      trimmed,
      context.recentMessages ?? [],
    );

    const response = await this.provider.complete({
      messages: [
        createMessage({
          role: "user",
          content: promptInput,
          createdAt: nowIso,
        }),
      ],
      system: INTENT_SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: 300,
      metadata: {
        purpose: "intent.classify",
        channel: context.channel ?? "system",
        ...(context.sessionId === undefined
          ? {}
          : { sessionId: context.sessionId }),
      },
    });

    return parseMessageIntent(response.content);
  }
}

/** 解析模型输出的意图 JSON。 */
export function parseMessageIntent(text: string): MessageIntent {
  const json = extractJsonObject(text);

  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("意图分类输出不是有效 JSON");
  }

  if (!isRecord(parsed)) {
    throw new Error("意图分类输出必须是 JSON 对象");
  }

  const intent = parsed["intent"];

  if (intent !== "chat" && intent !== "task") {
    throw new Error("意图分类输出的 intent 必须是 chat 或 task");
  }

  const task = readString(parsed, "task");
  const keywords = readStringArray(parsed, "keywords");
  const memory = readString(parsed, "memory");
  const memoryType = readMemoryType(parsed["memoryType"]);

  return {
    kind: intent,
    task,
    keywords,
    memory,
    memoryType,
  };
}

/** 从可能带 Markdown 围栏或前后说明的文本里截出 JSON 对象。 */
function extractJsonObject(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");

  if (start < 0 || end <= start) {
    throw new Error("意图分类输出缺少 JSON 对象");
  }

  return candidate.slice(start, end + 1);
}

/** 读取普通字符串字段；缺失时返回空字符串。 */
function readString(value: Record<string, unknown>, key: string): string {
  const field = value[key];

  if (field === undefined) {
    return "";
  }

  if (typeof field !== "string") {
    throw new Error(`意图分类输出的 ${key} 必须是字符串`);
  }

  return field.trim();
}

/** 读取字符串数组字段；缺失时返回空数组。 */
function readStringArray(
  value: Record<string, unknown>,
  key: string,
): readonly string[] {
  const field = value[key];

  if (field === undefined) {
    return [];
  }

  if (!Array.isArray(field) || !field.every((item) => typeof item === "string")) {
    throw new Error(`意图分类输出的 ${key} 必须是字符串数组`);
  }

  return field.map((item) => item.trim()).filter(Boolean);
}

/** 校验记忆分类；未知值退回 note。 */
function readMemoryType(value: unknown): MemoryType {
  return MEMORY_TYPES.includes(value as MemoryType)
    ? (value as MemoryType)
    : "note";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 裁剪传入意图分类器的历史消息：首尾保留（前 45% + 后 55%），
 * 避免长回复截断位于结尾的追问或关键约束。
 */
export function clipIntentContext(text: string, maxChars = 480): string {
  const normalized = text.trim().replace(/\s+/gu, " ");
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const separator = " … ";
  const budget = Math.max(2, maxChars - separator.length);
  const headLength = Math.floor(budget * 0.45);
  const tailLength = budget - headLength;
  return `${normalized.slice(0, headLength)}${separator}${normalized.slice(-tailLength)}`;
}
