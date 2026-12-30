/**
 * 认知分级与角色路由领域模型。
 *
 * 严格对应 L0–L4 五级认知调度：
 * - L0 / L1：纯本地计算与确定性规则，零付费 API 调用；
 * - L2：轻量分类、记忆抽取与对话摘要；
 * - L3：日常对话、阅读理解、创作、学习探索与多模态；
 * - L4：深度反思与长期规划（严格受预算水位与暂停态控制）。
 */
import {
  isBudgetCategory,
  type BudgetCategory,
  type BudgetWaterline,
} from "usage-metering";
import type { ProviderRequest } from "../ports/provider.js";

/** 本地零 API 认知等级。 */
export type LocalCognitionLevel = "L0" | "L1";

/** 付费云端认知等级。 */
export type PaidCognitionLevel = "L2" | "L3" | "L4";

/** 五级认知等级。 */
export type CognitionLevel = LocalCognitionLevel | PaidCognitionLevel;

/** 统一模型角色（初期可全部映射到同一 DeepSeek 模型，保持模型解耦）。 */
export type ModelRole = "chat" | "lightweight" | "reasoning" | "vision";

/** 全部模型角色顺序常量。 */
export const MODEL_ROLES: readonly ModelRole[] = Object.freeze([
  "chat",
  "lightweight",
  "reasoning",
  "vision",
]);

/** 模型角色中文标签。 */
export const MODEL_ROLE_LABELS: Readonly<Record<ModelRole, string>> =
  Object.freeze({
    chat: "日常对话",
    lightweight: "轻量任务",
    reasoning: "深度推理",
    vision: "视觉多模态",
  });

/** 请求优先级。 */
export type CognitionPriority = "realtime" | "normal" | "background";

/** 一次认知请求的完整分类画像。 */
export interface CognitionProfile {
  readonly level: CognitionLevel;
  readonly role: ModelRole;
  readonly category: BudgetCategory;
  /** 是否属于后台自主推理（全局暂停后必须为 0 次调用）。 */
  readonly autonomous: boolean;
  readonly priority: CognitionPriority;
  readonly purpose: string;
}

/** 网关拒绝错误码。 */
export type CognitionGatewayErrorCode =
  | "BUDGET_EXHAUSTED"
  | "BUDGET_THROTTLED"
  | "AUTONOMOUS_PAUSED"
  | "COGNITION_LOCAL_ONLY";

/** 认知网关拒绝请求时抛出的领域错误（绝不伪造回复内容）。 */
export class CognitionGatewayError extends Error {
  readonly code: CognitionGatewayErrorCode;
  readonly waterline?: BudgetWaterline;
  readonly level?: CognitionLevel;
  readonly category?: BudgetCategory;

  constructor(
    code: CognitionGatewayErrorCode,
    message: string,
    detail: {
      readonly waterline?: BudgetWaterline;
      readonly level?: CognitionLevel;
      readonly category?: BudgetCategory;
    } = {},
  ) {
    super(message);
    this.name = "CognitionGatewayError";
    this.code = code;
    if (detail.waterline !== undefined) this.waterline = detail.waterline;
    if (detail.level !== undefined) this.level = detail.level;
    if (detail.category !== undefined) this.category = detail.category;
  }
}

/** 各付费等级在请求未显式指定 maxTokens 时的保守输出 token 上限。 */
const DEFAULT_OUTPUT_TOKENS: Readonly<Record<PaidCognitionLevel, number>> =
  Object.freeze({
    L2: 512,
    L3: 1500,
    L4: 4096,
  });

/** 校验是否是合法的模型角色。 */
export function isModelRole(value: unknown): value is ModelRole {
  return (
    value === "chat" ||
    value === "lightweight" ||
    value === "reasoning" ||
    value === "vision"
  );
}

/** 校验是否是合法的认知等级。 */
export function isCognitionLevel(value: unknown): value is CognitionLevel {
  return (
    value === "L0" ||
    value === "L1" ||
    value === "L2" ||
    value === "L3" ||
    value === "L4"
  );
}

/** 判断是否是付费云端等级。 */
export function isPaidCognitionLevel(
  level: CognitionLevel,
): level is PaidCognitionLevel {
  return level === "L2" || level === "L3" || level === "L4";
}

/**
 * 从请求元数据解析认知画像。
 *
 * 1. 优先读取调用方显式提供的 `metadata.cognition`（供 Stage 4 自主引擎使用）；
 * 2. 未显式声明时，按 `metadata.purpose` 与 `metadata.channel` 确定性映射，
 *    确保既有业务调用零侵入 100% 纳管。
 */
export function resolveCognitionProfile(
  metadata?: Readonly<Record<string, unknown>>,
): CognitionProfile {
  const purpose = readString(metadata?.["purpose"]) ?? "unknown";
  const channel = readString(metadata?.["channel"]) ?? "system";
  const explicit = readExplicitProfile(metadata?.["cognition"], purpose);
  if (explicit !== undefined) {
    return explicit;
  }

  switch (purpose) {
    case "chat":
    case "chat.stream":
      return {
        level: "L3",
        role: "chat",
        category: "chat",
        autonomous: false,
        priority: "realtime",
        purpose,
      };
    case "intent.classify":
    case "risk.classify":
      return {
        level: "L2",
        role: "lightweight",
        category: "chat",
        autonomous: false,
        priority: "realtime",
        purpose,
      };
    case "conversation.summary":
    case "memory.extract":
      return {
        level: "L2",
        role: "lightweight",
        category: "memory",
        autonomous: false,
        priority: "normal",
        purpose,
      };
    case "proactive":
      return {
        level: "L3",
        role: "chat",
        category: "autonomous_decision",
        autonomous: true,
        priority: "background",
        purpose,
      };
    default:
      break;
  }

  if (purpose.startsWith("reflection.") || purpose === "reflection") {
    return {
      level: "L4",
      role: "reasoning",
      category: "reflection",
      autonomous: true,
      priority: "background",
      purpose,
    };
  }

  if (
    purpose.startsWith("learning.") ||
    purpose === "learning" ||
    purpose.startsWith("explore.") ||
    purpose === "explore"
  ) {
    return {
      level: "L3",
      role: "chat",
      category: "learning",
      autonomous: true,
      priority: "background",
      purpose,
    };
  }

  if (
    purpose.startsWith("vision.") ||
    purpose === "vision" ||
    purpose.startsWith("multimodal.") ||
    purpose === "multimodal"
  ) {
    return {
      level: "L3",
      role: "vision",
      category: "multimodal",
      autonomous: channel === "system",
      priority: channel === "system" ? "background" : "normal",
      purpose,
    };
  }

  return {
    level: "L3",
    role: "chat",
    category: "reserve",
    autonomous: channel === "system",
    priority: channel === "system" ? "background" : "normal",
    purpose,
  };
}

/** 保守估算一次请求的输入 token 数（覆盖 system、messages、tools 与图片附件）。 */
export function estimateRequestInputTokens(request: ProviderRequest): number {
  let chars = request.system?.length ?? 0;

  for (const message of request.messages) {
    chars += message.content.length;
    if (message.toolCalls !== undefined) {
      chars += safeJsonLength(message.toolCalls);
    }
  }

  if (request.tools !== undefined && request.tools.length > 0) {
    chars += safeJsonLength(request.tools);
  }

  const imageTokens = (request.attachments ?? []).reduce(
    (sum, item) => sum + (item.kind === "image" ? 1024 : 0),
    0,
  );

  return Math.ceil(chars / 1.5) + 64 + imageTokens;
}

/** 保守估算一次请求的输出 token 数。 */
export function estimateRequestOutputTokens(
  request: ProviderRequest,
  level: PaidCognitionLevel,
): number {
  if (
    typeof request.maxTokens === "number" &&
    Number.isFinite(request.maxTokens) &&
    request.maxTokens > 0
  ) {
    return Math.ceil(request.maxTokens);
  }
  return DEFAULT_OUTPUT_TOKENS[level];
}

function readExplicitProfile(
  raw: unknown,
  fallbackPurpose: string,
): CognitionProfile | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const level = record["level"];
  const role = record["role"];
  const category = record["category"];
  const autonomous = record["autonomous"];
  const priority = record["priority"];

  if (
    !isCognitionLevel(level) ||
    !isModelRole(role) ||
    !isBudgetCategory(category) ||
    typeof autonomous !== "boolean"
  ) {
    return undefined;
  }

  const normalizedPriority: CognitionPriority =
    priority === "realtime" || priority === "normal" || priority === "background"
      ? priority
      : autonomous
        ? "background"
        : "normal";

  return {
    level,
    role,
    category,
    autonomous,
    priority: normalizedPriority,
    purpose: readString(record["purpose"]) ?? fallbackPurpose,
  };
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function safeJsonLength(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}
