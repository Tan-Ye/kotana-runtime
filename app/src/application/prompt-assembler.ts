import { DEFAULT_PERSONA, type Persona } from "companion-presence";
import type { SessionKind } from "../domain/session.js";
import type { Memory } from "persistent-memory";
import type { Mode } from "../domain/mode.js";
import type { Task } from "../domain/task.js";

/** 组装系统提示所需的最小上下文。 */
export interface PromptAssemblerInput {
  /** 当前运行模式。 */
  readonly mode: Mode;
  /** 当前会话用途；伴侣聊天不会把工作任务带入提示。 */
  readonly sessionKind?: SessionKind;
  /** 本轮检索到的长期记忆；真正注入多少由 token 预算决定。 */
  readonly memories?: readonly Memory[];
  /** 早前对话摘要；消息窗口之前的上下文。 */
  readonly conversationSummary?: string;
  /** 摘要生成时间；用于提醒模型摘要早于后面的消息。 */
  readonly conversationSummaryAt?: string;
  /** 最近的本机活动摘要；只作为背景，不主动盘问。 */
  readonly activityDigest?: string;
  /** 当前处于运行中或暂停中的任务。 */
  readonly tasks?: readonly Task[];
  /** 人格设置；缺省时使用内置的「大肥鱼」。 */
  readonly persona?: Persona;
}

/**
 * 系统提示装配端口。
 *
 * 提示装配是模型无关的：这里只产出一段文本，具体 Provider 决定怎么发送。
 * 记忆、模式、技能都通过这一处进入上下文，避免散落在调用方。
 */
export interface PromptAssembler {
  /** 生成系统提示；没有任何内容可写时返回空字符串。 */
  assemble(input: PromptAssemblerInput): string;
}

/** 本地装配器选项。 */
export interface LocalPromptAssemblerOptions {
  /** 记忆段可用的粗略 token 预算；默认 600。 */
  readonly memoryTokenBudget?: number;
  /** 单条记忆最多占用的粗略 token 数；默认 120，避免一条长记忆吃掉全部预算。 */
  readonly maxMemoryTokens?: number;
}

/** 默认记忆预算：大约容纳 6–10 条短记忆，不挤占对话窗口。 */
const DEFAULT_MEMORY_TOKEN_BUDGET = 600;

/** 单条记忆的默认上限；超过时截断正文而不是丢弃整条。 */
const DEFAULT_MAX_MEMORY_TOKENS = 120;

/** 记忆条目的最小可用预算；低于它就不再塞新条目。 */
const MIN_MEMORY_TOKENS = 24;

/**
 * 粗略 token 估算：中文约 1.5 个字符折算 1 个 token。
 *
 * 提示装配只需要一个稳定的预算尺度，不追求和具体分词器完全一致。
 */
const CHARS_PER_TOKEN = 1.5;

/** 记忆正文的硬上限，防止单条记忆异常长。 */
const MAX_MEMORY_LENGTH = 260;

/** 最多写入提示的任务条数。 */
const MAX_TASKS = 8;

/** 记忆类型在提示里的中文标签；模型仍可用英文枚举写入命令。 */
const MEMORY_TYPE_LABELS: Record<Memory["type"], string> = {
  fact: "事实",
  preference: "偏好",
  instruction: "指示",
  event: "事件",
  note: "备注",
};

/**
 * 本地默认装配器：人格 + 模式 + 记忆 + 摘要 + 任务。
 *
 * 刻意保持朴素——先把「除了聊天记录之外还有什么进入上下文」写清楚，
 * 之后要加检索重排、技能指令分层时，只改这里。
 */
export class LocalPromptAssembler implements PromptAssembler {
  /** 记忆段预算。 */
  private readonly memoryTokenBudget: number;

  /** 单条记忆预算。 */
  private readonly maxMemoryTokens: number;

  /** 创建装配器；预算不合法时退回默认值。 */
  constructor(options: LocalPromptAssemblerOptions = {}) {
    this.memoryTokenBudget = normalizeBudget(
      options.memoryTokenBudget,
      DEFAULT_MEMORY_TOKEN_BUDGET,
    );
    this.maxMemoryTokens = normalizeBudget(
      options.maxMemoryTokens,
      DEFAULT_MAX_MEMORY_TOKENS,
    );
  }

  assemble(input: PromptAssemblerInput): string {
    const sections: string[] = [
      this.renderIdentity(input.persona ?? DEFAULT_PERSONA),
      input.sessionKind === "companion"
        ? this.renderCompanionMode()
        : this.renderMode(input.mode),
    ];

    const memories = this.renderMemories(input.memories, this.memoryTokenBudget);
    if (memories) sections.push(memories);

    if (input.conversationSummary?.trim()) {
      const generatedAt = input.conversationSummaryAt
        ? `生成于 ${formatDate(input.conversationSummaryAt)}，`
        : "";
      sections.push(
        [
          `早前对话摘要（${generatedAt}只覆盖更早的对话，时间早于下面的消息）：`,
          input.conversationSummary.trim(),
          "摘要里的「现在」「正在」只是当时的说法，不代表当前状态；与最近消息冲突时，以最近消息为准。",
        ].join("\n"),
      );
    }

    if (input.activityDigest?.trim()) {
      sections.push(
        `用户最近在本机的活动摘要（仅作背景，不要主动盘问或逐条复述）：\n${input.activityDigest.trim()}`,
      );
    }

    const tasks = input.sessionKind === "companion" ? "" : this.renderTasks(input.tasks);
    if (tasks) sections.push(tasks);

    sections.push(
      [
        "回答使用 Markdown：代码用围栏代码块并标注语言，列表用于并列信息。",
        "闲聊用自然段落即可，不要为了排版硬套标题、列表或表格。",
      ].join("\n"),
    );

    return sections.join("\n\n");
  }

  /** 人格决定「你是谁、怎么说话」，其余分段只补充事实。 */
  private renderIdentity(persona: Persona): string {
    const lines = [`你现在的人格是「${persona.name}」：${persona.summary}`];

    if (persona.description.trim()) {
      lines.push(`【人设】\n${persona.description.trim()}`);
    }

    lines.push(
      [
        "【必须遵守】",
        "- 不确定就说不确定，不编造事实；拿不准就先查本地记忆或直接问用户。",
        "- 只陈述真正执行过的操作：没有实际调用工具，就不能说「已经完成」「已删除」「已发送」。",
        "- 不承诺做不到的事：没有对应能力或执行者时明确说明，并给出用户能自己做的替代。",
        "- 语气温和但不谄媚：不堆赞美，不冷嘲热讽，也不把关心写成模板。",
      ].join("\n"),
    );

    lines.push(
      "运行在本机：会话、记忆、任务和日志都保存在用户自己的数据目录里，模型只是其中一环，随时可以替换。",
    );

    return lines.join("\n\n");
  }

  /** 长期聊天的语气与边界；工作任务在其他会话中继续，不在这里打扰用户。 */
  private renderCompanionMode(): string {
    return [
      "当前是与用户长期保留的一对一聊天，不是工单窗口。",
      "保持自然、亲近和简短；像熟人聊天，不要因为话题碰到工作就切成汇报腔。",
      "用户只是随口说事时，先回应情绪和话题，不要追问「要不要建任务」。",
      "只有用户明确要推进某件事时，才用一句话确认，再转成任务或派活；不要反复推销。",
      "不把其他会话里的任务和进度带进这段聊天。",
    ].join("\n");
  }

  /** 模式决定语气与主动程度；工作模式尚未开放。 */
  private renderMode(mode: Mode): string {
    if (mode === "work") {
      return [
        "当前模式：工作。",
        "任务优先：先确认目标与产出，再给出可执行的步骤；需要用户决定时直接问。",
        "不用客套话开头；依赖和风险要提前说清。",
      ].join("\n");
    }

    return [
      "当前模式：休闲。",
      "语气轻松简短，先回应情绪再谈事情；不主动创建任务，用户明确要推进某件事时再问要不要转成任务。",
    ].join("\n");
  }

  /**
   * 在 token 预算内注入记忆。
   *
   * 按相关度顺序消费预算：放不下时先截断正文，只有连最小条目都放不下才停止；
   * 预算为 0 或没有可用条目时整段不出现，避免「为了有记忆而硬塞」。
   */
  private renderMemories(
    memories: readonly Memory[] | undefined,
    budgetTokens: number,
  ): string {
    if (!memories?.length || budgetTokens <= 0) return "";

    const header =
      "已知的用户长期记忆（按相关度排序；ID 可用于引用或修正，日期是这条记忆形成的日子）：\n" +
      "只使用和当前话题相关的条目，拿不准就不要硬套。";
    let remaining = budgetTokens - estimateTokens(header);
    const lines: string[] = [];

    for (const memory of memories) {
      if (remaining < MIN_MEMORY_TOKENS) break;

      const tags = memory.tags?.length ? `（${memory.tags.join("、")}）` : "";
      const prefix = `- [${shortMemoryId(memory.id)}] ${MEMORY_TYPE_LABELS[memory.type]} · ${formatDate(memory.createdAt)} · `;
      const overhead = estimateTokens(prefix) + estimateTokens(tags);
      const available = Math.min(this.maxMemoryTokens, remaining - overhead);

      if (available < MIN_MEMORY_TOKENS) break;

      const content = clipToBudget(normalizeWhitespace(memory.content), available);
      const line = `${prefix}${content}${tags}`;
      lines.push(line);
      remaining -= estimateTokens(line);
    }

    if (lines.length === 0) return "";

    return [header, ...lines].join("\n");
  }

  private renderTasks(tasks: readonly Task[] | undefined): string {
    const active = (tasks ?? []).filter(
      (task) => task.status === "running" || task.status === "paused",
    );
    if (active.length === 0) return "";

    const lines = active.slice(0, MAX_TASKS).map((task) => {
      const status = task.status === "paused" ? "已暂停" : "进行中";
      const checkpoint = task.checkpoint
        ? `　上次停在这里：${task.checkpoint.summary.replace(/\s+/g, " ")}`
        : "";
      return `- ${task.title}（${status}）${checkpoint}`;
    });

    return ["用户正在处理的任务：", ...lines].join("\n");
  }
}

/** 把配置里的预算规范成非负整数；非法值退回默认值。 */
function normalizeBudget(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && (value as number) >= 0
    ? (value as number)
    : fallback;
}

/** 粗略估算文本的 token 数。 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** 按 token 预算截断文本，保留结尾省略号。 */
function clipToBudget(text: string, budgetTokens: number): string {
  const maxChars = Math.min(
    MAX_MEMORY_LENGTH,
    Math.floor(budgetTokens * CHARS_PER_TOKEN),
  );
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** 记忆正文里的换行与连续空白压成单个空格。 */
function normalizeWhitespace(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}

/** 短 ID：取 UUID 前 8 位，便于模型引用，也便于命令层按前缀定位。 */
function shortMemoryId(id: string): string {
  return id.trim().slice(0, 8);
}

/** 记忆日期只保留 YYYY-MM-DD；无法识别时原样返回。 */
function formatDate(value: string): string {
  const matched = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return matched?.[1] ?? value.trim();
}
