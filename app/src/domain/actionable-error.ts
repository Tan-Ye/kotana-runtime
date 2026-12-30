/**
 * 可操作错误。
 *
 * 失败不只是「一段说明」，而是稳定错误码、人话解释、下一步动作与直达入口。
 * CLI / QQ 用纯文本渲染，主界面用按钮渲染；错误码在三个入口保持一致，
 * 细分原因放在 `detail`，避免为每句文案建一个 code。
 *
 * 这里只放类型，不依赖 UI、文件系统或具体执行器。
 */

/** 稳定的错误码；第一阶段保持约 14 个核心 code。 */
export type KotanaErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_AUTH_FAILED"
  | "PROVIDER_UNAVAILABLE"
  | "BUDGET_EXHAUSTED"
  | "BUDGET_THROTTLED"
  | "AGENT_NOT_INSTALLED"
  | "AGENT_NEEDS_LOGIN"
  | "AGENT_NOT_INVOKABLE"
  | "AGENT_VERSION_INCOMPATIBLE"
  | "NO_CAPABLE_EXECUTOR"
  | "ACTION_BLOCKED"
  | "SOFTWARE_NOT_CALLABLE"
  | "DESKTOP_EXECUTOR_UNAVAILABLE"
  | "DESKTOP_WRITE_NOT_ALLOWED"
  | "APPROVAL_REQUIRED"
  | "APPROVAL_TIMEOUT"
  | "EXECUTION_TIMEOUT"
  | "EXECUTION_FAILED"
  | "RUNTIME_NOT_RUNNING"
  | "QQ_NOT_BOUND"
  | "SESSION_NOT_FOUND";

/** 主界面一级视图名称；与前端 `ViewName` 保持一致。 */
export type ErrorView =
  | "settings"
  | "agents"
  | "software"
  | "orders"
  | "chat"
  | "collector"
  | "usage";

/** 一个可以直达或直接执行的动作。 */
export type ErrorAction =
  | {
      readonly kind: "open-view";
      readonly view: ErrorView;
      readonly label?: string;
      readonly agentId?: string;
      readonly orderId?: string;
    }
  | { readonly kind: "retry-dispatch"; readonly dispatchId: string }
  | { readonly kind: "cancel-dispatch"; readonly dispatchId: string }
  | { readonly kind: "copy-command"; readonly command: string }
  | { readonly kind: "open-url"; readonly url: string };

/** 统一的可操作错误对象。 */
export interface ActionableError {
  /** 稳定错误码。 */
  readonly code: KotanaErrorCode;
  /** 一句话标题。 */
  readonly title: string;
  /** 人话解释，说明发生了什么。 */
  readonly message: string;
  /** 是否可以通过重试恢复。 */
  readonly retryable: boolean;
  /** 下一步动作；至少有一个。 */
  readonly actions: readonly ErrorAction[];
  /** 细分诊断；不得包含密钥、完整命令输出或桌面截图。 */
  readonly detail?: string;
}

/**
 * 结构校验：只认 code / title / message / actions 齐全的对象。
 *
 * 放在领域层，避免文件适配器为了校验记录反向依赖应用层。
 */
export function isActionableError(value: unknown): value is ActionableError {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    typeof record["code"] === "string" &&
    typeof record["title"] === "string" &&
    typeof record["message"] === "string" &&
    typeof record["retryable"] === "boolean" &&
    Array.isArray(record["actions"])
  );
}
