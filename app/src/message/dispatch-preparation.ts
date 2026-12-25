import {
  capabilityLabel,
  inferCapability,
  selectCapabilityExecutor,
  EXECUTOR_CAPABILITIES,
  type CapabilityId,
} from "./capability-routing.js";
import type { ActionableError } from "../domain/actionable-error.js";
import {
  assessBlockedAction,
  formatBlockedActionNotice,
} from "../domain/risk-policy.js";
import {
  agentNeedsLoginError,
  agentNotInstalledError,
  agentNotInvokableError,
  agentVersionIncompatibleError,
  blockedActionError,
  isAuthErrorText,
  noCapableExecutorError,
} from "../application/error-catalog.js";
import {
  buildToolCatalogSection,
  type DispatchAgentCandidate,
  type DispatchRoleMap,
  type DispatchToolCatalog,
} from "./dispatch-planner.js";

/** 派活准备结果：交给外部 agent，或由 Kotana 自己做桌面任务。 */
export interface AgentDispatchPreparation {
  readonly kind: "agent";
  /** 这次任务需要的能力。 */
  readonly capability: CapabilityId;
  readonly capabilityLabel: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly agentRole?: string;
  readonly toolCatalog: string;
  /** 首选执行者不可用而切换时，记录切换原因。 */
  readonly fallbackReason?: string;
  readonly preferredAgentId?: string;
  readonly preferredAgentName?: string;
}

/** 只能由 Kotana 自己做的桌面任务。 */
export interface DesktopDispatchPreparation {
  readonly kind: "desktop";
  readonly capability: "desktop.gui" | "im.send";
  readonly capabilityLabel: string;
  readonly toolCatalog: string;
}

/** 一次派活前的准备结果。 */
export type DispatchPreparation =
  | AgentDispatchPreparation
  | DesktopDispatchPreparation;

/** 没有执行者具备所需能力时抛出的可读拒绝。 */
export class DispatchRefusalError extends Error {
  readonly code = "NO_CAPABLE_EXECUTOR";
  /** 结构化的可操作错误；派活服务直接落盘，不再二次猜测。 */
  readonly actionable: ActionableError;

  /** 创建拒绝错误。 */
  constructor(message: string, actionable: ActionableError = noCapableExecutorError(message)) {
    super(message);
    this.name = "DispatchRefusalError";
    this.actionable = actionable;
  }
}

/** 派活准备需要的最小能力。 */
export interface DispatchPreparationRuntime {
  readonly taskAnalyzer: {
    analyze(text: string): Promise<{
      readonly suggestedRole: string;
      readonly taskType?: {
        readonly id?: string;
        readonly name?: string;
      };
    }>;
  };
  readonly agentScanner: {
    scan(): Promise<{ readonly items: readonly DispatchAgentCandidate[] }>;
    /** 健康巡检；提供时优先使用，失败时回退到扫描且不阻断派活。 */
    health?(): Promise<{
      readonly items: readonly DispatchAgentCandidate[];
      readonly checkedAt?: string;
    }>;
  };
  readonly agentRoleStore: {
    list(): Promise<DispatchRoleMap>;
  };
  readonly softwareScanner: {
    scan(options?: {
      readonly includeUncallable?: boolean;
    }): Promise<DispatchToolCatalog>;
  };
}

/**
 * 在一次派活前分析任务、按能力选择执行者，并生成本机工具清单。
 *
 * 路由顺序：
 * 1. 删除、支付、向第三方发消息等不可执行动作直接拒绝，不进入审批；
 * 2. 桌面 GUI 操作只能由 Kotana 自己做，准备成桌面任务；
 * 3. 代码开发优先 dsh，文档处理找豆包；
 * 4. 没有执行者具备所需能力时抛 DispatchRefusalError，不退回 dsh。
 */
export async function prepareDispatch(
  runtime: DispatchPreparationRuntime,
  text: string,
  notify: (text: string) => void = () => undefined,
): Promise<DispatchPreparation> {
  // 防御性重复判定：即使调用方绕过 planDispatch，也不能把高风险动作
  // 交给任何 agent 或进入审批；这里只拒绝，不提供批准分支。
  const blocked = assessBlockedAction(text);

  if (blocked !== null) {
    throw new DispatchRefusalError(
      formatBlockedActionNotice(blocked),
      blockedActionError(blocked),
    );
  }

  let analysis:
    | {
        readonly suggestedRole: string;
        readonly taskType?: { readonly id?: string; readonly name?: string };
      }
    | undefined;

  try {
    analysis = await runtime.taskAnalyzer.analyze(text);
  } catch (error) {
    notify(
      `[派活] 任务分析失败：${getErrorMessage(error)}；按任务文本关键词判断能力。\n`,
    );
  }

  const requirement = inferCapability(text, analysis);

  // 桌面界面操作不依赖 agent 扫描，直接交给 Kotana 自己的桌面任务服务。
  // 向第三方发消息属于不可执行动作，已在上面被风险策略阻断；这里不再兜底。
  if (requirement.capability === "desktop.gui") {
    return {
      kind: "desktop",
      capability: requirement.capability,
      capabilityLabel: capabilityLabel(requirement.capability),
      toolCatalog: "",
    };
  }

  const [candidates, roles, software] = await Promise.all([
    loadAgentCandidates(runtime.agentScanner, notify),
    runtime.agentRoleStore.list(),
    runtime.softwareScanner.scan({ includeUncallable: true }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error: getErrorMessage(error) }),
    ),
  ]);
  const selection = selectCapabilityExecutor(requirement, candidates);

  if (selection.kind === "refused") {
    throw new DispatchRefusalError(
      selection.reason,
      buildRefusalActionable(
        requirement.capability,
        candidates,
        selection.reason,
      ),
    );
  }

  if (selection.executor.kind === "self") {
    // app.launch / browser.open 应在规划阶段变成结构化直接动作；
    // 走到这里说明分流遗漏，明确拒绝而不是把命令字符串交给任何执行者。
    const message = `「${capabilityLabel(requirement.capability)}」属于 Kotana 的结构化直接动作，未进入 agent 派活；请检查分流结果。`;
    throw new DispatchRefusalError(message, noCapableExecutorError(message));
  }

  const toolCatalog = buildToolCatalog(software);
  const role = roles[selection.executor.id]?.title;

  return {
    kind: "agent",
    capability: requirement.capability,
    capabilityLabel: capabilityLabel(requirement.capability),
    agentId: selection.executor.id,
    agentName: selection.executor.name,
    ...(role === undefined ? {} : { agentRole: role }),
    toolCatalog,
    ...(selection.fallbackReason === undefined
      ? {}
      : {
          fallbackReason: selection.fallbackReason,
          ...(selection.preferred === undefined
            ? {}
            : {
                preferredAgentId: selection.preferred.id,
                preferredAgentName: selection.preferred.name,
              }),
        }),
  };
}

/**
 * 读取执行者候选：优先健康巡检，巡检失败时回退扫描。
 *
 * 外部 CLI 的健康检查失败不代表能力不存在，所以这里只提示并继续；
 * 真正的不可用判断交给候选状态与路由。
 */
async function loadAgentCandidates(
  scanner: DispatchPreparationRuntime["agentScanner"],
  notify: (text: string) => void,
): Promise<readonly DispatchAgentCandidate[]> {
  if (scanner.health !== undefined) {
    try {
      const health = await scanner.health();
      return health.items;
    } catch (error) {
      notify(
        `[派活] 执行者健康巡检失败：${getErrorMessage(error)}；改用扫描结果判断能力。\n`,
      );
    }
  }

  const scan = await scanner.scan();
  return scan.items;
}

/** 软件检测成功时生成工具清单，失败时写进工单但不阻断派活。 */
function buildToolCatalog(
  software: { readonly result: DispatchToolCatalog } | { readonly error: string },
): string {
  if ("result" in software) {
    return buildToolCatalogSection(software.result);
  }

  return [
    "## 可调用工具",
    `工具检测失败：${software.error}`,
    "派活时不要假设任何软件一定存在。",
  ].join("\n");
}

/** 常见 CLI agent 的登录命令；只用于「复制命令」动作。 */
const LOGIN_COMMANDS: Readonly<Record<string, string>> = {
  dsh: "dsh",
  doubao: "doubao login",
  claude: "claude",
};

/** 派活拒绝时用于判断状态的候选结构；比公开类型多一个 error。 */
interface RefusalCandidate {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
  readonly invokable?: boolean;
  readonly connection?: {
    readonly status: "ok" | "failed" | "skipped";
    readonly error?: string;
  };
  readonly version?: string;
  readonly health?: {
    readonly state: string;
    readonly healthy?: boolean;
  };
}

/**
 * 把能力拒绝细分成可操作错误。
 *
 * 优先区分「已安装但未登录」「不可真实调用」「未安装」，方便 Web 直接定位到
 * Agents 页的具体卡片；都不是时回退到通用的 NO_CAPABLE_EXECUTOR。
 */
function buildRefusalActionable(
  capability: CapabilityId,
  items: readonly DispatchAgentCandidate[],
  reason: string,
): ActionableError {
  const candidates = items as unknown as readonly RefusalCandidate[];
  const declarations = EXECUTOR_CAPABILITIES.filter(
    (item) => item.kind === "agent" && item.capabilities.includes(capability),
  );
  const find = (id: string): RefusalCandidate | undefined =>
    candidates.find((candidate) => candidate.id === id);
  const needsLogin = declarations.find((item) => {
    const candidate = find(item.id);
    return (
      candidate !== undefined &&
      candidate.available === true &&
      (candidate.health?.state === "needs-login" ||
        (candidate.connection?.status === "failed" &&
          isAuthErrorText(candidate.connection.error)))
    );
  });

  if (needsLogin !== undefined) {
    return agentNeedsLoginError(
      needsLogin.name,
      needsLogin.id,
      LOGIN_COMMANDS[needsLogin.id],
      reason,
    );
  }

  const versionIncompatible = declarations.find(
    (item) => find(item.id)?.health?.state === "version-incompatible",
  );

  if (versionIncompatible !== undefined) {
    const candidate = find(versionIncompatible.id);

    return agentVersionIncompatibleError(
      versionIncompatible.name,
      versionIncompatible.id,
      candidate?.version,
      reason,
    );
  }

  const notInvokable = declarations.find((item) => {
    const candidate = find(item.id);
    return (
      candidate !== undefined &&
      candidate.available === true &&
      (candidate.health?.state === "not-invokable" ||
        candidate.invokable !== true)
    );
  });

  if (notInvokable !== undefined) {
    return agentNotInvokableError(notInvokable.name, notInvokable.id, reason);
  }

  // 已安装但探测失败：不能说成「未安装」，只给通用拒绝和 Agents 页入口。
  const unhealthy = declarations.find(
    (item) => find(item.id)?.health?.state === "error",
  );

  if (unhealthy !== undefined) {
    return noCapableExecutorError(reason);
  }

  if (declarations.length > 0) {
    const notInstalled =
      declarations.find((item) => {
        const candidate = find(item.id);
        return candidate === undefined || candidate.available !== true;
      }) ?? declarations[0];

    return agentNotInstalledError(
      notInstalled?.name ?? capabilityLabel(capability),
      notInstalled?.id,
      reason,
    );
  }

  return noCapableExecutorError(reason);
}

/** 取错误文本；兼容非 Error 抛出值。 */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
