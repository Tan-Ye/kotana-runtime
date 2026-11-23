import type {
  SkillTool,
  ToolExecutionContext,
} from "../../domain/skill.js";
import {
  DEFAULT_TOOL_PERMISSIONS,
  getToolPermissions,
  isToolPermission,
  type ToolPermission,
} from "../../domain/tool-permission.js";
import type { ProviderToolCall } from "../../ports/provider.js";
import type {
  DispatchableTool,
  ToolDispatcher,
  ToolDispatchOptions,
  ToolExecutionError,
  ToolExecutionResult,
} from "../../ports/tool-dispatcher.js";
import type { SkillRegistry } from "../../ports/skill-registry.js";

/** InMemoryToolDispatcher 的初始化参数。 */
export interface InMemoryToolDispatcherOptions {
  /** 工具未单独指定超时时使用的默认值，单位为毫秒。 */
  readonly timeoutMs?: number;
  /** 允许工具使用的能力；默认只允许 safe。 */
  readonly allowedPermissions?: readonly ToolPermission[];
}

/** 工具执行的默认超时时间。 */
const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

/** 基于 SkillRegistry 的进程内工具调度器。 */
export class InMemoryToolDispatcher implements ToolDispatcher {
  /** 工具注册表依赖。 */
  private readonly registry: SkillRegistry;
  /** 工具默认超时时间。 */
  private readonly timeoutMs: number;
  /** 当前 Runtime 允许的能力集合。 */
  private readonly allowedPermissions: ReadonlySet<ToolPermission>;

  /** 创建一个使用指定技能注册表的调度器。 */
  constructor(
    registry: SkillRegistry,
    options: InMemoryToolDispatcherOptions = {},
  ) {
    this.registry = registry;
    this.timeoutMs = validateTimeout(
      options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
      "工具默认超时时间",
    );
    this.allowedPermissions = new Set(
      validatePermissions(options.allowedPermissions ?? DEFAULT_TOOL_PERMISSIONS),
    );
  }

  /** 查找工具、校验参数、检查权限并执行工具处理函数。 */
  async dispatch(
    call: ProviderToolCall,
    options: ToolDispatchOptions = {},
  ): Promise<ToolExecutionResult> {
    const registered = this.registry.findTool(call.name);

    if (!registered) {
      return failureResult(call, {
        code: "TOOL_NOT_FOUND",
        message: `工具未注册：${call.name}`,
      });
    }

    const registeredPermissions = getToolPermissions(registered.tool.permissions);
    const deniedPermission = registeredPermissions.find(
      (permission) => !this.allowedPermissions.has(permission),
    );

    if (deniedPermission) {
      return failureResult(call, {
        code: "PERMISSION_DENIED",
        message: `工具权限未获允许：${call.name} 需要 ${deniedPermission}`,
      });
    }

    const dispatchable: DispatchableTool = {
      skillName: registered.skillName,
      toolName: registered.tool.name,
      inputSchema: registered.tool.inputSchema,
      permissions: registeredPermissions,
      ...(registered.tool.timeoutMs === undefined
        ? {}
        : { timeoutMs: registered.tool.timeoutMs }),
      ...(registered.tool.handler ? { handler: registered.tool.handler } : {}),
    };

    const validationError = validateToolArguments(
      call.arguments,
      dispatchable.inputSchema,
    );

    if (validationError) {
      return failureResult(call, {
        code: "INVALID_ARGUMENTS",
        message: validationError,
      });
    }

    if (!dispatchable.handler) {
      return failureResult(call, {
        code: "HANDLER_NOT_FOUND",
        message: `工具没有执行函数：${call.name}`,
      });
    }

    if (options.signal?.aborted) {
      return failureResult(call, {
        code: "CANCELLED",
        message: `工具调用已取消：${call.name}`,
      });
    }

    const timeoutMs = validateTimeout(
      options.timeoutMs ?? dispatchable.timeoutMs ?? this.timeoutMs,
      "工具调用超时时间",
    );

    return this.executeHandler(call, dispatchable, timeoutMs, options.signal);
  }

  /** 在可取消、可超时的边界内运行工具处理函数。 */
  private async executeHandler(
    call: ProviderToolCall,
    tool: DispatchableTool,
    timeoutMs: number,
    externalSignal: AbortSignal | undefined,
  ): Promise<ToolExecutionResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finishControl: ((reason: "timeout" | "cancelled") => void) | undefined;
    let controlReason: "timeout" | "cancelled" | undefined;
    let externalAbortHandler: (() => void) | undefined;

    const controlPromise = new Promise<"timeout" | "cancelled">((resolve) => {
      finishControl = (reason) => {
        controlReason = reason;
        controller.abort();
        resolve(reason);
      };

      timer = setTimeout(() => finishControl?.("timeout"), timeoutMs);

      if (externalSignal) {
        externalAbortHandler = () => finishControl?.("cancelled");
        externalSignal.addEventListener("abort", externalAbortHandler, {
          once: true,
        });

        // 处理注册监听器前后发生的取消竞态。
        if (externalSignal.aborted) {
          finishControl("cancelled");
        }
      }
    });

    const context: ToolExecutionContext = {
      signal: controller.signal,
      permissions: tool.permissions,
      callId: call.id,
      toolName: tool.toolName,
      skillName: tool.skillName,
    };
    let handlerPromise: Promise<unknown>;

    try {
      // 立即调用处理函数，让它有机会注册取消信号监听器。
      handlerPromise = Promise.resolve(tool.handler!(call.arguments, context));
    } catch (error) {
      handlerPromise = Promise.reject(error);
    }

    try {
      const outcome = await Promise.race([
        handlerPromise.then((output) => ({ kind: "completed" as const, output })),
        controlPromise.then((reason) =>
          reason === "timeout"
            ? { kind: "timeout" as const }
            : { kind: "cancelled" as const },
        ),
      ]);

      if (outcome.kind === "timeout" || controlReason === "timeout") {
        return failureResult(call, {
          code: "TIMEOUT",
          message: `工具调用超时：${call.name}（${timeoutMs}ms）`,
        });
      }

      if (outcome.kind === "cancelled" || controlReason === "cancelled") {
        return failureResult(call, {
          code: "CANCELLED",
          message: `工具调用已取消：${call.name}`,
        });
      }

      return {
        callId: call.id,
        toolName: call.name,
        ok: true,
        output: outcome.output,
      };
    } catch (error) {
      return failureResult(call, {
        code: "EXECUTION_FAILED",
        message: `工具执行失败：${formatError(error)}`,
      });
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }

      if (externalSignal && externalAbortHandler) {
        externalSignal.removeEventListener("abort", externalAbortHandler);
      }
    }
  }
}

/**
 * 对工具输入执行当前阶段支持的基础 JSON Schema 校验。
 * 当前支持 object、required、properties、additionalProperties、type 和 enum。
 */
export function validateToolArguments(
  input: unknown,
  schema: Readonly<Record<string, unknown>>,
): string | null {
  if (schema.type !== undefined && schema.type !== "object") {
    return `暂只支持 object 类型的工具参数 Schema`;
  }

  if (!isRecord(input)) {
    return "工具参数必须是对象";
  }

  const required = schema.required;

  if (Array.isArray(required)) {
    for (const field of required) {
      if (typeof field !== "string") {
        return "工具参数 Schema 的 required 必须是字符串数组";
      }

      if (!(field in input)) {
        return `缺少必填参数：${field}`;
      }
    }
  }

  const properties = schema.properties;

  if (properties !== undefined && !isRecord(properties)) {
    return "工具参数 Schema 的 properties 必须是对象";
  }

  if (isRecord(properties)) {
    for (const [name, propertySchema] of Object.entries(properties)) {
      if (!(name in input)) {
        continue;
      }

      if (!isRecord(propertySchema)) {
        return `参数 Schema 无效：${name}`;
      }

      const error = validateValue(input[name], propertySchema, name);

      if (error) {
        return error;
      }
    }
  }

  if (schema.additionalProperties === false && isRecord(properties)) {
    for (const name of Object.keys(input)) {
      if (!(name in properties)) {
        return `不允许的参数：${name}`;
      }
    }
  }

  return null;
}

/** 校验单个工具参数的基本类型和枚举值。 */
function validateValue(
  value: unknown,
  schema: Readonly<Record<string, unknown>>,
  fieldName: string,
): string | null {
  const expectedType = schema.type;

  if (typeof expectedType === "string" && !matchesType(value, expectedType)) {
    return `参数类型错误：${fieldName} 应为 ${expectedType}`;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `参数值不在允许范围内：${fieldName}`;
  }

  return null;
}

/** 判断值是否符合当前支持的 JSON Schema 基本类型。 */
function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "null":
      return value === null;
    default:
      return false;
  }
}

/** 校验工具超时配置。 */
function validateTimeout(value: number, fieldName: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName}必须是正整数毫秒`);
  }

  return value;
}

/** 将异常统一转换为可记录的文本。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 创建结构统一的失败结果。 */
function failureResult(
  call: ProviderToolCall,
  error: ToolExecutionError,
): ToolExecutionResult {
  return {
    callId: call.id,
    toolName: call.name,
    ok: false,
    error,
  };
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 校验 Runtime 配置的权限集合。 */
function validatePermissions(permissions: readonly ToolPermission[]): readonly ToolPermission[] {
  const normalized = [...new Set(permissions)];

  if (normalized.some((permission) => !isToolPermission(permission))) {
    throw new Error("工具权限集合包含未知权限");
  }

  return normalized;
}
