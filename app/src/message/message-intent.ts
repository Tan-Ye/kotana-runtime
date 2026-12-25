import { createMessage } from "../domain/message.js";
import type { MemoryType } from "persistent-memory";
import type { Provider } from "../ports/provider.js";

/** 一条输入的用途：普通聊天、派给下属的任务，或本机桌面操作。 */
export type MessageIntentKind = "chat" | "task" | "desktop";

/** 模型对一条输入的判断结果。 */
export interface MessageIntent {
  /** 输入用途。 */
  readonly kind: MessageIntentKind;
  /** task 或 desktop 模式下用于执行的任务文字；聊天模式为空字符串。 */
  readonly task: string;
  /** 值得长期保留的关键词；没有时为空数组。 */
  readonly keywords: readonly string[];
  /** 值得写入长期记忆的一句话；空字符串表示不记。 */
  readonly memory: string;
  /** 记忆分类；模型未给出时按 note 处理。 */
  readonly memoryType: MemoryType;
}

/** 分类时的调用上下文；只用于用量记录。 */
export interface MessageIntentContext {
  readonly channel?: import("../domain/message.js").MessageOrigin | "system";
  readonly sessionId?: string;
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

/**
 * 分流器的系统提示。
 *
 * 只要求模型输出一个紧凑 JSON，避免把聊天人格带进判断；
 * 关键词与记忆都要求克制，防止把闲聊写进长期记忆。
 */
const INTENT_SYSTEM_PROMPT = [
  "你是 Kotana 的输入分流器，只做判断，不执行任务。",
  "判断用户最新一句话属于哪一类：",
  "- chat：闲聊、情绪、提问、讨论、确认、对上一轮的回应，或只是想了解信息，不需要在本机动手。",
  "- task：要求执行有外部副作用的动作（修改文件、运行命令、查资料并整理交付物等），或明确要求某个产出；单纯启动软件、打开网址也归 task。",
  "- desktop：需要观察或操作本机已经打开的桌面界面（读取窗口或界面内容、点击按钮、在输入框输入、切换窗口、截图等）。要求在某个软件界面里完成操作时归 desktop；只是打开软件或网页归 task。",
  "",
  "同时提取：",
  "- keywords：仅当这句话包含值得长期记住的信息时，给出 1-5 个中文关键词；否则给空数组。",
  "- memory：仅当这句话包含值得长期记住的事实、偏好、习惯或明确指令时，写成一句不超过 60 字的陈述；否则给空字符串。",
  "- memoryType：fact、preference、instruction、event、note 之一。",
  "- task：task 或 desktop 时写清楚要做什么并保留关键约束；chat 时为空字符串。",
  "",
  "只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释：",
  '{"intent":"chat","task":"","keywords":[],"memory":"","memoryType":"note"}',
].join("\n");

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

    const response = await this.provider.complete({
      messages: [
        createMessage({
          role: "user",
          content: trimmed,
          createdAt: this.now(),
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

  if (intent !== "chat" && intent !== "task" && intent !== "desktop") {
    throw new Error("意图分类输出的 intent 必须是 chat、task 或 desktop");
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
