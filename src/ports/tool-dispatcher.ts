import type { ProviderToolCall } from "./provider.js";
import type { SkillToolHandler } from "../domain/skill.js";
import type { ToolPermission } from "../domain/tool-permission.js";

/** 工具执行失败时使用的统一错误分类。 */
export type ToolExecutionErrorCode =
  | "TOOL_NOT_FOUND"
  | "INVALID_ARGUMENTS"
  | "HANDLER_NOT_FOUND"
  | "PERMISSION_DENIED"
  | "TIMEOUT"
  | "CANCELLED"
  | "EXECUTION_FAILED";

/** 工具执行错误的模型无关表示。 */
export interface ToolExecutionError {
  /** 错误分类。 */
  readonly code: ToolExecutionErrorCode;
  /** 面向日志和调试的错误信息。 */
  readonly message: string;
}

/** 单次工具调用的外部控制参数。 */
export interface ToolDispatchOptions {
  /** 调用方取消当前运行时使用的信号。 */
  readonly signal?: AbortSignal;
  /** 覆盖工具注册时的默认超时时间。 */
  readonly timeoutMs?: number;
}

/** 工具执行结果，无论执行成功还是失败都使用统一结构返回。 */
export interface ToolExecutionResult {
  /** Provider 生成的工具调用 ID。 */
  readonly callId: string;
  /** 被调度的工具名称。 */
  readonly toolName: string;
  /** 是否执行成功。 */
  readonly ok: boolean;
  /** 工具处理函数的返回值。 */
  readonly output?: unknown;
  /** 失败时的结构化错误。 */
  readonly error?: ToolExecutionError;
}

/**
 * 工具调度端口。
 * 调度器负责查找、校验、权限检查和调用工具，但不负责生成 Provider 请求。
 */
export interface ToolDispatcher {
  /** 执行一次 Provider 返回的工具调用。 */
  dispatch(
    call: ProviderToolCall,
    options?: ToolDispatchOptions,
  ): Promise<ToolExecutionResult>;
}

/** 工具注册表向调度器提供的最小查找结果。 */
export interface DispatchableTool {
  /** 工具所属技能名称。 */
  readonly skillName: string;
  /** 工具名称。 */
  readonly toolName: string;
  /** 工具参数 JSON Schema。 */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** 工具需要的能力权限。 */
  readonly permissions: readonly ToolPermission[];
  /** 工具独立的超时时间。 */
  readonly timeoutMs?: number;
  /** 工具处理函数。 */
  readonly handler?: SkillToolHandler;
}
