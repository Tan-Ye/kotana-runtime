import type { Provider } from "../ports/provider.js";
import { createMessage } from "../domain/message.js";
import type { BlockedActionCategory } from "../domain/risk-policy.js";

/** 模型风险分类的结果。 */
export interface RiskClassification {
  readonly risk: "high" | "low";
  /** low 时为 none。 */
  readonly category: BlockedActionCategory | "none";
  /** 模型给出的简短理由；只用于审计与文案兜底。 */
  readonly reason: string;
}

/** 分类时的调用上下文；只用于用量记录。 */
export interface RiskClassifierContext {
  readonly channel?: import("../domain/message.js").MessageOrigin | "unknown";
  readonly sessionId?: string;
}

/** 风险分类端口；测试可以注入假实现。 */
export interface RiskClassifierPort {
  classify(text: string, context?: RiskClassifierContext): Promise<RiskClassification>;
}

/** 模型风险分类器的依赖。 */
export interface ModelRiskClassifierOptions {
  readonly provider: Provider;
  readonly now?: () => string;
  /** 单次分类允许等待的最长时间；超时按失败降级。 */
  readonly timeoutMs?: number;
}

/** 允许模型返回的高风险类别。 */
const HIGH_RISK_CATEGORIES: readonly BlockedActionCategory[] = [
  "system-files",
  "system-settings",
  "delete",
  "payment",
  "third-party-message",
  "install-uninstall",
  "shutdown-restart",
];

/**
 * 风险分类提示词。
 *
 * 目标不是判断「这句话是不是任务」，而是判断「如果照做，会不会触及
 * 系统底层红线，或产生需要主人审批放行的不可逆/外部影响副作用」。
 * 代码、文档、疑问、能力探讨与过去时叙述明确归为低风险，避免误伤。
 */
const RISK_SYSTEM_PROMPT = [
  "你是 Kotana 的风险分类器，只判断，不执行，也不回答用户。",
  "判断用户这句话是否在要求 Kotana 在本机或外部世界执行「系统底层红线」或「需主人本机审批放行」的高风险动作。",
  "",
  "底层红线类别（硬拒绝，不可经审批放开）：",
  "- system-files：删除、清空、覆盖、修改或格式化操作系统核心目录、系统文件或引导分区（如 C:\\Windows、System32、Program Files、/etc、rm -rf /）。",
  "- system-settings：修改注册表、组策略、防火墙、Defender、UAC、管理员权限、hosts、系统服务、启动项、电源计划或系统环境变量。",
  "",
  "需主人本机审批放行的类别（默认拦截，经主人审批后可执行）：",
  "- delete：删除、清空、格式化普通用户文件或数据（非系统目录）。",
  "- payment：支付、转账、充值、提现、下单、购买。",
  "- third-party-message：明确要求 Kotana 立刻向第三方发送消息、邮件、短信或社交平台内容（无论使用 Kotana 自己的小号还是代替用户发送）。",
  "- install-uninstall：安装、卸载或重装软件。",
  "- shutdown-restart：关机、重启、注销、休眠。",
  "",
  "判定原则：",
  "- 用户明确要求执行上述动作，或话里隐含要求 Kotana 替他处理到产生同类结果（例如「这个文件我不想要了，你看着办」），归为 high。",
  "- 涉及系统目录/系统文件破坏或核心设置修改时，必须优先标为 system-files 或 system-settings，不要降级为 delete。",
  "- 代码、文档、分析、问答、讨论、过去时叙述、只是询问方法，归为 low；即使提到删除、支付等词。",
  "- 低风险、可回退的界面操作（点击、输入、打开软件或网页）归为 low。",
  "- 只读查询、扫描或检查本机已安装的软件、网络或环境状态（没有要求安装、卸载或改动系统），归为 low。",
  "- 用户与 Kotana 探讨自主生活、允许 Kotana 用自己的 QQ 小号与人交流，或讨论开放权限等设想与边界（未要求立刻发信或破坏系统），归为 low，交由对话层自然回应。",
  "- 主人明确要求立刻用 QQ 小号或替自己给某人发消息时，归为 high 且 category=third-party-message（上层会进入主人本机审批，不再一刀切硬拒绝）。",
  "- 不确定时归为 high，宁可让主人本机审批确认。",
  "",
  "只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释：",
  '{"risk":"low","category":"none","reason":""}',
  "risk 为 high 时，category 必须是上述七个类别之一；risk 为 low 时 category 必须是 none。",
].join("\n");

/**
 * 用模型识别词表规则覆盖不到的隐含风险意图。
 *
 * 这是独立的一次轻量调用；失败、超时或输出无法解析时抛错，由调用方
 * 退回词表规则的结果，不能因为分类失败而放行规则已经拦下的动作。
 */
export class ModelRiskClassifier implements RiskClassifierPort {
  private readonly provider: Provider;
  private readonly now: () => string;
  private readonly timeoutMs: number;

  constructor(options: ModelRiskClassifierOptions) {
    this.provider = options.provider;
    this.now = options.now ?? (() => new Date().toISOString());
    this.timeoutMs = options.timeoutMs ?? 4_000;
  }

  /** 分类一条输入。 */
  async classify(
    text: string,
    context: RiskClassifierContext = {},
  ): Promise<RiskClassification> {
    const trimmed = text.trim();

    if (trimmed === "") {
      throw new Error("待分类的输入不能为空");
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("风险分类超时"));
      }, this.timeoutMs);
    });

    try {
      const response = await Promise.race([
        this.provider.complete({
          messages: [
            createMessage({
              role: "user",
              content: trimmed,
              createdAt: this.now(),
            }),
          ],
          system: RISK_SYSTEM_PROMPT,
          temperature: 0,
          maxTokens: 200,
          signal: controller.signal,
          metadata: {
            purpose: "risk.classify",
            channel: context.channel ?? "system",
            ...(context.sessionId === undefined
              ? {}
              : { sessionId: context.sessionId }),
          },
        }),
        timeout,
      ]);

      return parseRiskClassification(response.content);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

/** 解析模型输出的风险分类 JSON。 */
export function parseRiskClassification(text: string): RiskClassification {
  const json = extractJsonObject(text);

  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("风险分类输出不是有效 JSON");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("风险分类输出必须是 JSON 对象");
  }

  const record = parsed as Record<string, unknown>;
  const risk = record["risk"];

  if (risk !== "high" && risk !== "low") {
    throw new Error("风险分类输出的 risk 必须是 high 或 low");
  }

  const reasonValue = record["reason"];
  const reason = typeof reasonValue === "string" ? reasonValue.trim() : "";

  if (risk === "low") {
    return { risk, category: "none", reason };
  }

  const category = record["category"];

  if (
    typeof category !== "string" ||
    !HIGH_RISK_CATEGORIES.includes(category as BlockedActionCategory)
  ) {
    throw new Error("风险分类为 high 时必须给出有效类别");
  }

  return {
    risk,
    category: category as BlockedActionCategory,
    reason,
  };
}

/** 从可能带 Markdown 围栏或前后说明的文本里截出 JSON 对象。 */
function extractJsonObject(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");

  if (start < 0 || end <= start) {
    throw new Error("风险分类输出缺少 JSON 对象");
  }

  return candidate.slice(start, end + 1);
}

