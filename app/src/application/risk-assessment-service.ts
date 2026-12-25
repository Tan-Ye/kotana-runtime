import type { MessageOrigin } from "../domain/message.js";
import {
  assessBlockedAction,
  createBlockedActionDecision,
  shouldInvokeModelRiskClassifier,
  type BlockedActionAuditEvent,
  type BlockedActionDecision,
  type BlockedActionSource,
} from "../domain/risk-policy.js";
import type { BlockedActionAudit } from "../ports/blocked-action-audit.js";
import type { RiskClassifierPort } from "../message/risk-classifier.js";

/** 风险判定的来源；none 表示既没有命中规则也没有模型判定。 */
export type RiskAssessmentSource = BlockedActionSource | "none";

/** 一次风险判定的完整结果。 */
export interface RiskAssessmentResult {
  readonly decision: BlockedActionDecision | null;
  readonly source: RiskAssessmentSource;
  /** 是否真的调用了模型。 */
  readonly modelAttempted: boolean;
  /** 模型调用是否失败、超时或输出无法解析。 */
  readonly modelFailed: boolean;
}

/** 风险判定选项。 */
export interface RiskAssessmentOptions {
  /** 发起渠道；写审计用。 */
  readonly channel?: MessageOrigin | "unknown";
  /**
   * 是否调用模型。
   *
   * 未提供时按输入内容自动判断：纯闲聊、疑问、过去时叙述和明确的
   * 代码/文档任务不调用模型。
   */
  readonly invokeModel?: boolean;
}

/** 风险判定服务的依赖。 */
export interface RiskAssessmentServiceOptions {
  /** 模型风险分类器；未提供时只做词表判定。 */
  readonly classifier?: RiskClassifierPort;
  /** 阻断审计；未提供时只判定不落盘。 */
  readonly audit?: BlockedActionAudit;
  readonly now?: () => string;
  /** 分类器或审计的异常出口。 */
  readonly onError?: (error: unknown) => void;
}

/**
 * 组合词表规则与模型分类的风险判定服务。
 *
 * 执行顺序固定为：
 * 1. 词表规则命中立即阻断，不再调用模型；
 * 2. 只对可能产生副作用的输入调用模型；
 * 3. 模型判定高风险则阻断；低风险、失败、超时或输出无效都退回
 *    词表规则的结果，绝不因为分类失败而放行规则已经拦下的动作。
 */
export class RiskAssessmentService {
  private readonly classifier: RiskClassifierPort | undefined;
  private readonly audit: BlockedActionAudit | undefined;
  private readonly now: () => string;
  private readonly onError: (error: unknown) => void;

  constructor(options: RiskAssessmentServiceOptions = {}) {
    this.classifier = options.classifier;
    this.audit = options.audit;
    this.now = options.now ?? (() => new Date().toISOString());
    this.onError = options.onError ?? (() => undefined);
  }

  /** 判定一条输入；命中时同时写审计。 */
  async assess(
    text: string,
    options: RiskAssessmentOptions = {},
  ): Promise<RiskAssessmentResult> {
    const ruleDecision = assessBlockedAction(text);

    if (ruleDecision !== null) {
      await this.record(
        text,
        ruleDecision,
        "rule",
        options.channel ?? "unknown",
      );
      return {
        decision: ruleDecision,
        source: "rule",
        modelAttempted: false,
        modelFailed: false,
      };
    }

    const invokeModel =
      options.invokeModel ?? shouldInvokeModelRiskClassifier(text);

    if (!invokeModel || this.classifier === undefined) {
      return {
        decision: null,
        source: "none",
        modelAttempted: false,
        modelFailed: false,
      };
    }

    try {
      const classification = await this.classifier.classify(text, {
        channel: options.channel ?? "unknown",
      });

      if (classification.risk === "low") {
        return {
          decision: null,
          source: "none",
          modelAttempted: true,
          modelFailed: false,
        };
      }

      if (classification.category === "none") {
        throw new Error("模型判定为高风险但没有给出类别");
      }

      const decision = createBlockedActionDecision(
        classification.category,
        classification.reason || text,
      );

      await this.record(
        text,
        decision,
        "model",
        options.channel ?? "unknown",
      );

      return {
        decision,
        source: "model",
        modelAttempted: true,
        modelFailed: false,
      };
    } catch (error) {
      // 分类失败退回词表结果；这里只观测错误，不改变已经确定的判定。
      this.onError(error);
      return {
        decision: null,
        source: "none",
        modelAttempted: true,
        modelFailed: true,
      };
    }
  }

  /** 记录一条阻断事实；审计失败不改变阻断结果。 */
  async record(
    text: string,
    decision: BlockedActionDecision,
    source: BlockedActionSource,
    channel: MessageOrigin | "unknown",
  ): Promise<void> {
    const audit = this.audit;

    if (audit === undefined) {
      return;
    }

    const event: BlockedActionAuditEvent = {
      schemaVersion: 1,
      at: this.now(),
      source,
      action: truncateText(text, 500),
      category: decision.category,
      title: decision.title,
      reason: decision.reason,
      matched: decision.matched,
      channel,
    };

    try {
      await audit.append(event);
    } catch (error) {
      this.onError(error);
    }
  }
}

/** 截断审计里的任务原文，避免单条记录过大。 */
function truncateText(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}
