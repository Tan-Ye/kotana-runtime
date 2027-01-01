/**
 * 错误目录。
 *
 * 把 Runtime 内部的普通 Error、派活拒绝、Provider 配置问题等映射成稳定的
 * `ActionableError`，并集中维护「错误码 → 下一步动作」的文案。这样 CLI / QQ /
 * 主界面不需要各自判断错误类型，也不会出现三套不一致的解释。
 */
import {
  isActionableError,
  type ActionableError,
  type ErrorAction,
  type ErrorView,
} from "../domain/actionable-error.js";
import type { BlockedActionDecision } from "../domain/risk-policy.js";
import { CognitionGatewayError } from "../domain/cognition.js";

export { isActionableError };

/** 未知错误转可操作错误时的附带信息。 */
export interface ErrorContext {
  /** 关联的派活 ID；有值时允许提供重试动作。 */
  readonly dispatchId?: string;
}

/** 错误对象的展示文案：标题、解释与动作清单。 */
export interface ErrorActionDescription {
  readonly label: string;
  readonly description: string;
}

/** 判断文本是否指向登录或凭据问题。 */
export function isAuthErrorText(text: string | undefined): boolean {
  if (text === undefined) {
    return false;
  }

  return /auth|login|log in|sign in|unauthorized|forbidden|401|403|credential|api[ -]?key|登录|凭据|未授权/iu.test(
    text,
  );
}

/** Provider 缺 API Key。 */
export function providerNotConfiguredError(): ActionableError {
  return {
    code: "PROVIDER_NOT_CONFIGURED",
    title: "还没有配置模型服务",
    message: "还没有配置模型服务，聊天和派活都用不了。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "settings", label: "打开设置中心" },
    ],
    detail: "到设置中心填写模型服务和 API Key；保存后会自动重启生效。",
  };
}

/** Provider 鉴权失败。 */
export function providerAuthFailedError(detail?: string): ActionableError {
  return {
    code: "PROVIDER_AUTH_FAILED",
    title: "模型凭据无效",
    message: "模型服务拒绝了当前的 API Key，可能是 Key 已失效或填错了。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "settings", label: "重新填写 API Key" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 网络异常或超时导致的模型服务暂不可用。 */
export function providerUnavailableError(detail?: string): ActionableError {
  return {
    code: "PROVIDER_UNAVAILABLE",
    title: "模型服务暂时连接不上",
    message: "网络异常或请求超时，这次没有拿到模型回复；主程序仍在运行，可以稍后重试。",
    retryable: true,
    actions: [
      { kind: "open-view", view: "settings", label: "检查模型服务设置" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 月度预算达到硬上限或预计超过 100%。 */
export function budgetExhaustedError(detail?: string): ActionableError {
  return {
    code: "BUDGET_EXHAUSTED",
    title: "本月模型预算已用完",
    message: "已达到月度预算硬上限，新增付费模型请求已暂停；本地状态维护仍可继续。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "usage", label: "查看成本与用量" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 月度预算进入收紧或仅保对话区间。 */
export function budgetThrottledError(detail?: string): ActionableError {
  return {
    code: "BUDGET_THROTTLED",
    title: "本月预算进入收紧区间",
    message: "为守住月度预算上限，当前已暂缓非必要探索、多模态或后台自主推理。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "usage", label: "查看成本与用量" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 具名软件不在可调用名单。 */
export function softwareNotCallableError(
  target: string,
  reason: string,
): ActionableError {
  return {
    code: "SOFTWARE_NOT_CALLABLE",
    title: `「${target}」不在可调用软件名单`,
    message:
      "Kotana 只启动软件清单里登记过、而且现在真能启动的软件；这一单不会派给任何执行者。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "software", label: "查看软件清单" },
      { kind: "copy-command", command: "/tools" },
    ],
    detail: truncate(reason, 500),
  };
}

/** 没有执行者具备所需能力。 */
export function noCapableExecutorError(
  message: string,
  detail?: string,
): ActionableError {
  return {
    code: "NO_CAPABLE_EXECUTOR",
    title: "没有可执行这项能力的执行者",
    message,
    retryable: false,
    actions: [
      { kind: "open-view", view: "agents", label: "查看能力分工" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 风险策略拦截：死线硬阻断返回 ACTION_BLOCKED，可审批类别返回 APPROVAL_REQUIRED。 */
export function blockedActionError(
  decision: BlockedActionDecision,
): ActionableError {
  if (decision.action === "require_approval") {
    return {
      code: "APPROVAL_REQUIRED",
      title: `需要你审批：${decision.title}`,
      message: `${decision.reason} ${decision.guidance}`,
      retryable: false,
      actions: [
        { kind: "open-view", view: "chat", label: "回到对话审批" },
      ],
      detail: decision.matched,
    };
  }

  return {
    code: "ACTION_BLOCKED",
    title: `这个操作不会代做：${decision.title}`,
    message: `${decision.reason} ${decision.guidance}`,
    retryable: false,
    actions: [
      { kind: "open-view", view: "chat", label: "回到对话" },
    ],
    detail: decision.matched,
  };
}

/** agent 未安装。 */
export function agentNotInstalledError(
  agentName: string,
  agentId: string | undefined,
  reason?: string,
): ActionableError {
  return {
    code: "AGENT_NOT_INSTALLED",
    title: `${agentName} 未安装`,
    message: `这项任务需要 ${agentName}，但当前没有检测到它。`,
    retryable: false,
    actions: [
      {
        kind: "open-view",
        view: "agents",
        ...(agentId === undefined ? {} : { agentId }),
        label: `到执行者页处理 ${agentName}`,
      },
    ],
    ...(reason === undefined ? {} : { detail: truncate(reason, 500) }),
  };
}

/** agent 已安装但未登录。 */
export function agentNeedsLoginError(
  agentName: string,
  agentId: string | undefined,
  loginCommand: string | undefined,
  reason?: string,
): ActionableError {
  const actions: ErrorAction[] = [
    {
      kind: "open-view",
      view: "agents",
      ...(agentId === undefined ? {} : { agentId }),
      label: `到执行者页登录 ${agentName}`,
    },
    ...(loginCommand === undefined
      ? []
      : [{ kind: "copy-command" as const, command: loginCommand }]),
  ];

  return {
    code: "AGENT_NEEDS_LOGIN",
    title: `${agentName} 需要登录`,
    message: `这项任务需要 ${agentName}，但它当前没有完成登录。`,
    retryable: false,
    actions,
    ...(reason === undefined ? {} : { detail: truncate(reason, 500) }),
  };
}

/** agent 版本低于派活要求。 */
export function agentVersionIncompatibleError(
  agentName: string,
  agentId: string | undefined,
  version: string | undefined,
  reason?: string,
): ActionableError {
  return {
    code: "AGENT_VERSION_INCOMPATIBLE",
    title: `${agentName} 版本不兼容`,
    message:
      version === undefined
        ? `这项任务需要 ${agentName}，但当前版本不满足要求。`
        : `这项任务需要 ${agentName}，当前版本 ${version} 低于要求。`,
    retryable: false,
    actions: [
      {
        kind: "open-view",
        view: "agents",
        ...(agentId === undefined ? {} : { agentId }),
        label: `到执行者页升级 ${agentName}`,
      },
    ],
    ...(reason === undefined ? {} : { detail: truncate(reason, 500) }),
  };
}

/** agent 已安装但不可真实调用。 */
export function agentNotInvokableError(
  agentName: string,
  agentId: string | undefined,
  reason?: string,
): ActionableError {
  return {
    code: "AGENT_NOT_INVOKABLE",
    title: `${agentName} 暂不可真实调用`,
    message: `这项任务需要 ${agentName}，但它现在只能被检测到，还不能由命令行真实调用。`,
    retryable: false,
    actions: [
      {
        kind: "open-view",
        view: "agents",
        ...(agentId === undefined ? {} : { agentId }),
        label: `到执行者页测试 ${agentName}`,
      },
    ],
    ...(reason === undefined ? {} : { detail: truncate(reason, 500) }),
  };
}

/** 审批等待超时：任务进入明确终态，不静默挂起。 */
export function approvalTimeoutError(detail?: string): ActionableError {
  return {
    code: "APPROVAL_TIMEOUT",
    title: "审批等待超时",
    message: "操作在规定时间内没有收到确认，已按拒绝处理，动作没有执行。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "chat", label: "回到对话重新发起" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 下属已经在等用户确认；不是失败，但需要下一步。 */
export function approvalRequiredError(detail?: string): ActionableError {
  return {
    code: "APPROVAL_REQUIRED",
    title: "等待你确认",
    message: "执行者已经准备好执行写操作，需要你确认后才会继续。",
    retryable: false,
    actions: [
      { kind: "open-view", view: "chat", label: "回到对话确认" },
    ],
    ...(detail === undefined ? {} : { detail: truncate(detail, 500) }),
  };
}

/** 执行超时。 */
export function executionTimeoutError(
  dispatchId: string | undefined,
  durationMs: number | undefined,
): ActionableError {
  const seconds =
    durationMs === undefined ? undefined : Math.max(1, Math.round(durationMs / 1000));
  const actions: ErrorAction[] =
    dispatchId === undefined
      ? [{ kind: "open-view", view: "orders", label: "查看工单" }]
      : [
          { kind: "retry-dispatch", dispatchId },
          {
            kind: "open-view",
            view: "orders",
            orderId: dispatchId,
            label: "在工单中查看",
          },
        ];

  return {
    code: "EXECUTION_TIMEOUT",
    title: "任务执行超时",
    message:
      seconds === undefined
        ? "执行者没有在规定时间内完成，已经被停掉。"
        : `执行者运行了约 ${seconds} 秒仍未完成，已经被停掉。`,
    retryable: dispatchId !== undefined,
    actions,
  };
}

/** 一般执行失败。 */
export function executionFailedError(
  message: string,
  dispatchId?: string,
): ActionableError {
  return {
    code: "EXECUTION_FAILED",
    title: "任务没有完成",
    message: truncate(message, 500) || "执行者没有返回更多信息。",
    retryable: dispatchId !== undefined,
    actions:
      dispatchId === undefined
        ? [{ kind: "open-view", view: "orders", label: "查看工单" }]
        : [
            { kind: "retry-dispatch", dispatchId },
            { kind: "open-view", view: "orders", orderId: dispatchId, label: "在工单中查看" },
          ],
  };
}

/** 会话不存在或已关闭。 */
export function sessionNotFoundError(sessionId: string): ActionableError {
  return {
    code: "SESSION_NOT_FOUND",
    title: "会话不存在或已关闭",
    message: `找不到可用的会话：${sessionId}；已回退到长期聊天会话。`,
    retryable: false,
    actions: [{ kind: "open-view", view: "chat", label: "回到对话" }],
  };
}

/**
 * 把任意错误映射成可操作错误。
 *
 * 已经是 `ActionableError` 或带 `actionable` 字段的错误直接复用；
 * 其余按文案特征归类，保证 CLI / QQ / Web 拿到同一个错误码。
 */
export function toActionableError(
  error: unknown,
  context: ErrorContext = {},
): ActionableError {
  const direct = readActionable(error);

  if (direct !== undefined) {
    return direct;
  }

  if (error instanceof CognitionGatewayError) {
    if (error.code === "BUDGET_EXHAUSTED") {
      return budgetExhaustedError(error.message);
    }
    if (error.code === "BUDGET_THROTTLED") {
      return budgetThrottledError(error.message);
    }
    if (error.code === "AUTONOMOUS_PAUSED") {
      return {
        code: "EXECUTION_FAILED",
        title: "已暂停后台自主推理",
        message: error.message,
        retryable: false,
        actions: [{ kind: "open-view", view: "chat", label: "回到对话" }],
      };
    }
  }

  const message = error instanceof Error ? error.message : String(error);

  if (/缺少\s*api[ -]?key|api key 未配置|未配置 provider|provider.*missing/iu.test(message)) {
    return providerNotConfiguredError();
  }

  if (/401|403|unauthorized|forbidden/iu.test(message)) {
    return providerAuthFailedError(message);
  }

  if (/网络请求失败|fetch failed|econnrefused|econnreset|enotfound|etimedout/iu.test(message)) {
    return providerUnavailableError(message);
  }

  if (/timed?\s*out|超时/iu.test(message)) {
    return executionTimeoutError(context.dispatchId, undefined);
  }

  if (/审批.*超时|确认超时|approval.*timeout/iu.test(message)) {
    return approvalTimeoutError(message);
  }

  return executionFailedError(message, context.dispatchId);
}

/** 从已知错误对象上读取现成的可操作错误。 */
function readActionable(error: unknown): ActionableError | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const record = error as Record<string, unknown>;
  const actionable = record["actionable"];

  if (isActionableError(actionable)) {
    return actionable;
  }

  if (isActionableError(error)) {
    return error;
  }

  return undefined;
}

/**
 * CLI / QQ 使用的纯文本渲染。
 *
 * 只给结论和下一步；长诊断留在 `detail`，并已截断。
 */
export function formatActionableError(error: ActionableError): string {
  const lines = [
    `错误：${error.title}（${error.code}）`,
    error.message,
  ];

  if (error.detail !== undefined && error.detail.trim() !== "") {
    lines.push(`诊断：${error.detail}`);
  }

  if (error.actions.length > 0) {
    lines.push("下一步：");
    error.actions.forEach((action, index) => {
      lines.push(`${index + 1}. ${describeErrorAction(action).description}`);
    });
  }

  return `${lines.join("\n")}\n`;
}

/** 动作的按钮文案与说明；Web 用 label，CLI / QQ 用 description。 */
export function describeErrorAction(
  action: ErrorAction,
): ErrorActionDescription {
  switch (action.kind) {
    case "open-view":
      return {
        label: action.label ?? viewLabel(action.view),
        description: `打开${viewLabel(action.view)}${
          action.agentId === undefined ? "" : `（${action.agentId}）`
        }`,
      };
    case "retry-dispatch":
      return {
        label: "重试",
        description: "重试这条工单，可能重复执行已经发生过的对外动作",
      };
    case "cancel-dispatch":
      return {
        label: "取消工单",
        description: "取消这条正在运行的工单",
      };
    case "copy-command":
      return {
        label: `复制 ${action.command}`,
        description: `复制并执行命令：${action.command}`,
      };
    case "open-url":
      return {
        label: "打开链接",
        description: `打开：${action.url}`,
      };
  }
}

/** 一级视图的中文名称。 */
export function viewLabel(view: ErrorView): string {
  return VIEW_LABELS[view];
}

const VIEW_LABELS: Readonly<Record<ErrorView, string>> = {
  settings: "设置中心",
  agents: "执行者页",
  software: "软件清单",
  orders: "工单页",
  chat: "对话页",
  collector: "采集页",
  usage: "成本与用量",
};

/** 截断文本，避免错误对象把长输出带进日志或界面。 */
function truncate(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}
