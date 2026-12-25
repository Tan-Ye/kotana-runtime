/**
 * 能力边界视图。
 *
 * 这里不新写探测逻辑，也不维护第二份能力表：
 * - 执行者与能力声明来自 `message/capability-routing.ts` 的 `EXECUTOR_CAPABILITIES`；
 * - 当前状态来自 `AgentsService` 的扫描结果（复用 agent-scanner）；
 * - 岗位来自 `AgentRoleStore`；
 * - 可启动软件示例来自 `SoftwareScanner`，只展示当前真的能启动的条目。
 *
 * 输出同时给值班台的对话空状态、输入框提示和 Agents 页使用，避免三处各写一份
 * 会与实现漂移的静态清单。
 */
import type { SoftwareScanItem, SoftwareScanResult } from "../adapters/software/software-scanner.js";
import {
  EXECUTOR_CAPABILITIES,
  capabilityLabel,
  type CapabilityId,
  type ExecutorCapabilityDeclaration,
} from "../message/capability-routing.js";
import type { AgentRoleStore } from "../ports/agent-role-store.js";
import type { AgentCardView, AgentsStatusView } from "./agents-service.js";

/** 执行者在能力视图里的状态；available 之外都不能真实接活。 */
export type CapabilityExecutorStatus =
  | "available"
  | "needs_login"
  | "not_invokable"
  | "missing"
  | "error";

/** 一项能力、中文名与当前是否可执行。 */
export interface CapabilityEntryView {
  readonly capability: CapabilityId;
  readonly label: string;
  /** 只有 Kotana 自身能力会按 agent-desktop 等依赖逐项标注。 */
  readonly available?: boolean;
  readonly fix?: CapabilityFixView;
}

/** Kotana 自己做的能力。 */
export interface CapabilitySelfView {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CapabilityEntryView[];
  readonly note?: string;
}

/** 一个外部执行者当前的能力与状态。 */
export interface CapabilityExecutorView {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CapabilityEntryView[];
  readonly status: CapabilityExecutorStatus;
  readonly statusLabel: string;
  /** 用户在 Agents 页设置的岗位；只用于展示。 */
  readonly role?: string;
  /** 未登录时给出的修复指引。 */
  readonly loginHint?: string;
  readonly note?: string;
}

/** 一条路由规则，例如「代码开发优先交给 dsh」。 */
export interface CapabilityRuleView {
  readonly capability: CapabilityId;
  readonly label: string;
  readonly executorId: string;
  readonly executorName: string;
  readonly executorKind: "self" | "agent";
  readonly text: string;
}

/** 示例不可用时的修复入口。 */
export interface CapabilityFixView {
  readonly view: "agents" | "software";
  readonly label: string;
  readonly agentId?: string;
}

/** 一条可以直接使用的示例话术。 */
export interface CapabilityExampleView {
  readonly id: string;
  readonly text: string;
  readonly capability: CapabilityId;
  readonly capabilityLabel: string;
  readonly executorId: string;
  readonly executorName: string;
  /** 只有 true 的示例才允许直接发送；false 时必须展示修复入口。 */
  readonly available: boolean;
  readonly statusLabel: string;
  /** 为什么交给这个执行者。 */
  readonly reason: string;
  readonly fix?: CapabilityFixView;
}

/**
 * 新手第一次成功用的默认场景。
 *
 * 与 examples 不同：这里只放当前真的可以执行的能力，不携带不可用状态与修复
 * 入口。值班台据此生成「点击就能跑」的场景，不再让用户自己想话术。
 */
export interface CapabilityScenarioView {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly capability: CapabilityId | "chat";
  readonly capabilityLabel: string;
  readonly executorId: string;
  readonly executorName: string;
  /** 预期耗时，只给一个范围，不承诺精确时间。 */
  readonly etaLabel: string;
  /** 是否推荐作为第一步；同一份视图里最多一个。 */
  readonly recommended: boolean;
}

/** 值班台能力分工的完整视图。 */
export interface CapabilitiesView {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly self: CapabilitySelfView;
  readonly executors: readonly CapabilityExecutorView[];
  readonly rules: readonly CapabilityRuleView[];
  readonly examples: readonly CapabilityExampleView[];
  /** 当前真实可用、可以直接执行的默认场景。 */
  readonly scenarios: readonly CapabilityScenarioView[];
  /** 软件清单的扫描结果摘要；扫描失败时用于提示。 */
  readonly software: {
    readonly scanned: boolean;
    readonly callableCount: number;
    readonly error?: string;
  };
}

/** 只依赖 AgentsService.list 的端口，便于测试注入。 */
export interface CapabilityAgentStatusPort {
  list(): Promise<AgentsStatusView>;
}

/** 只依赖 AgentRoleStore.list 的端口。 */
export type CapabilityRolePort = Pick<AgentRoleStore, "list">;

/** 只依赖 SoftwareScanner.scan 的端口。 */
export interface CapabilitySoftwarePort {
  scan(options?: { readonly includeUncallable?: boolean }): Promise<SoftwareScanResult>;
}

/** 服务构造选项。 */
export interface CapabilitiesServiceOptions {
  readonly agents: CapabilityAgentStatusPort;
  readonly roles: CapabilityRolePort;
  readonly software: CapabilitySoftwarePort;
  readonly now?: () => string;
}

/**
 * 示例话术；只决定“说什么”，是否可用由扫描结果决定。
 *
 * 使用普通话术，不要求用户带 `/task`。这些句子都是明确的动手请求，
 * 共享消息处理会直接判定为任务；`/task` 只保留为手动强制入口。
 */
const EXAMPLE_TEXTS: Readonly<Record<string, string>> = {
  "code.dev": "写一个 TypeScript 函数，计算两个数的和",
  "doc.process": "把这份会议记录整理成一段摘要",
  "browser.open": "打开 https://example.com",
  "app.launch": "打开计算器",
};

/** 默认场景的标题；比示例话术更适合做卡片标题。 */
const SCENARIO_TITLES: Partial<Record<CapabilityId, string>> = {
  "app.launch": "打开一个本机软件",
  "browser.open": "打开一个网页",
  "code.dev": "写一段可运行的代码",
  "doc.process": "整理一段文档",
};

/** 默认场景的预期耗时；给范围，不承诺精确时间。 */
const SCENARIO_ETA: Partial<Record<CapabilityId, string>> = {
  "app.launch": "通常几秒内",
  "browser.open": "通常几秒内",
  "code.dev": "通常 1–3 分钟",
  "doc.process": "通常 1–2 分钟",
  "desktop.gui": "通常 1–2 分钟",
};

/** 聊天兜底场景：没有可派活的执行者时，至少能先跑通一句真实对话。 */
const CHAT_SCENARIO: CapabilityScenarioView = {
  id: "chat.intro",
  title: "先聊一句，确认链路通了",
  prompt: "你好，第一次见面，介绍一下你能帮我做什么",
  capability: "chat",
  capabilityLabel: "聊天",
  executorId: "kotana",
  executorName: "Kotana 自己做",
  etaLabel: "通常几秒内",
  recommended: false,
};

/** 状态文案；与 Agents 页的卡片状态保持一致。 */
const STATUS_LABELS: Readonly<Record<CapabilityExecutorStatus, string>> = {
  available: "可用",
  needs_login: "已安装未登录",
  not_invokable: "不可真实调用",
  missing: "未安装",
  error: "异常",
};

/** 能力边界服务。 */
export class CapabilitiesService {
  private readonly agents: CapabilityAgentStatusPort;
  private readonly roles: CapabilityRolePort;
  private readonly software: CapabilitySoftwarePort;
  private readonly now: () => string;

  constructor(options: CapabilitiesServiceOptions) {
    this.agents = options.agents;
    this.roles = options.roles;
    this.software = options.software;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 读取当前能力分工、示例与软件清单摘要。 */
  async get(): Promise<CapabilitiesView> {
    const [agents, roles, software] = await Promise.all([
      this.agents.list(),
      this.roles.list().catch(() => ({})),
      this.software.scan({ includeUncallable: true }).then(
        (result) => ({ result }),
        (error: unknown) => ({ error: errorText(error) }),
      ),
    ]);

    const cards = new Map(agents.items.map((card) => [card.id, card]));
    const executors = EXECUTOR_CAPABILITIES.filter(
      (declaration) => declaration.kind === "agent",
    ).map((declaration) => buildExecutor(declaration, cards.get(declaration.id), roles));
    const executorById = new Map(executors.map((executor) => [executor.id, executor]));
    const rules = buildRules();
    const softwareResult = "result" in software ? software.result : undefined;
    const softwareError = "result" in software ? undefined : software.error;
    const examples = buildExamples({
      rules,
      executors: executorById,
      softwareItems: softwareResult === undefined ? [] : softwareResult.items,
    });

    return {
      schemaVersion: 1,
      scannedAt: this.now(),
      self: buildSelf(cards),
      executors,
      rules,
      examples,
      scenarios: buildScenarios(examples),
      software: {
        scanned: softwareResult !== undefined,
        callableCount:
          softwareResult === undefined
            ? 0
            : softwareResult.items.filter((item) => item.available && item.callable)
                .length,
        ...(softwareError === undefined ? {} : { error: softwareError }),
      },
    };
  }
}

/**
 * Kotana 自身的声明；能力表里只有一条 self。
 *
 * app.launch / browser.open 直接由结构化动作执行；desktop.gui 依赖
 * agent-desktop，因此按它的扫描状态标注，避免把未安装的桌面能力说成可用。
 * 向第三方发消息等动作已由风险策略阻断，不在能力表里声明。
 */
function buildSelf(cards: ReadonlyMap<string, AgentCardView>): CapabilitySelfView {
  const declaration = EXECUTOR_CAPABILITIES.find((item) => item.kind === "self");
  const desktopAvailable = cards.get("agent-desktop")?.status === "available";

  return {
    id: declaration?.id ?? "kotana",
    name: declaration?.name ?? "Kotana 自己做",
    capabilities: (declaration?.capabilities ?? []).map((capability) => {
      if (capability !== "desktop.gui") {
        return { ...toCapabilityEntry(capability), available: true };
      }

      return {
        capability,
        label: capabilityLabel(capability),
        available: desktopAvailable,
        ...(desktopAvailable
          ? {}
          : {
              fix: {
                view: "agents" as const,
                agentId: "agent-desktop",
                label: "到执行者页查看内置桌面工具",
              },
            }),
      };
    }),
    ...(declaration?.note === undefined ? {} : { note: declaration.note }),
  };
}

/** 把一个外部执行者声明转成带状态的视图。 */
function buildExecutor(
  declaration: ExecutorCapabilityDeclaration,
  card: AgentCardView | undefined,
  roles: Readonly<Record<string, { readonly title: string }>>,
): CapabilityExecutorView {
  const status = executorStatus(card);
  const role = roles[declaration.id]?.title;

  return {
    id: declaration.id,
    name: declaration.name,
    capabilities: declaration.capabilities.map(toCapabilityEntry),
    status,
    statusLabel: STATUS_LABELS[status],
    ...(role === undefined ? {} : { role }),
    ...(card?.loginHint === undefined ? {} : { loginHint: card.loginHint }),
    ...(declaration.note === undefined ? {} : { note: declaration.note }),
  };
}

/**
 * 从 AgentsService 的卡片推导真实可用状态。
 *
 * 卡片状态只说明安装与登录；只有支持真实调用（invokable）的 agent 才能接活，
 * 所以这里把「已安装但不可调用」单独标出来，避免能力面板过度承诺。
 */
function executorStatus(card: AgentCardView | undefined): CapabilityExecutorStatus {
  if (card === undefined) {
    return "missing";
  }

  if (card.status === "missing") {
    return "missing";
  }

  if (card.status === "needs_login") {
    return "needs_login";
  }

  if (card.status === "error") {
    return "error";
  }

  return card.invokable ? "available" : "not_invokable";
}

/** 按能力表顺序生成路由规则；第一条声明该能力的执行者就是优先执行者。 */
function buildRules(): readonly CapabilityRuleView[] {
  const seen = new Set<CapabilityId>();
  const rules: CapabilityRuleView[] = [];

  for (const declaration of EXECUTOR_CAPABILITIES) {
    for (const capability of declaration.capabilities) {
      if (seen.has(capability)) {
        continue;
      }

      seen.add(capability);
      const label = capabilityLabel(capability);
      const note =
        declaration.note === undefined ? "" : `（${declaration.note}）`;

      rules.push({
        capability,
        label,
        executorId: declaration.id,
        executorName: declaration.name,
        executorKind: declaration.kind,
        text:
          declaration.kind === "self"
            ? `${label}：${declaration.name}${note}`
            : `${label}：优先交给 ${declaration.name}${note}`,
      });
    }
  }

  return rules;
}

/** 构造示例；可启动软件与执行者状态都来自真实扫描。 */
function buildExamples(input: {
  readonly rules: readonly CapabilityRuleView[];
  readonly executors: ReadonlyMap<string, CapabilityExecutorView>;
  readonly softwareItems: readonly SoftwareScanItem[];
}): readonly CapabilityExampleView[] {
  const examples: CapabilityExampleView[] = [];
  const launchable = launchableSoftware(input.softwareItems);
  const preferredLaunch = launchable.find(isCalculator) ?? launchable[0];

  if (preferredLaunch !== undefined) {
    examples.push({
      id: `app.launch:${preferredLaunch.id}`,
      text: `打开${preferredLaunch.name}`,
      capability: "app.launch",
      capabilityLabel: capabilityLabel("app.launch"),
      executorId: "kotana",
      executorName: "Kotana 自己做",
      available: true,
      statusLabel: STATUS_LABELS.available,
      reason: ruleText(input.rules, "app.launch"),
    });
  }

  examples.push(selfExample("browser.open", input.rules));
  examples.push(agentExample("code.dev", input.rules, input.executors));
  examples.push(agentExample("doc.process", input.rules, input.executors));

  return examples;
}

/**
 * 从可用示例生成新手默认场景。
 *
 * 只在 available 为 true 的示例上生成，因此未安装/未登录的 agent 与不可启动的
 * 软件不会出现在这里；聊天作为兜底永远排在最后。
 */
function buildScenarios(
  examples: readonly CapabilityExampleView[],
): readonly CapabilityScenarioView[] {
  const scenarios = examples
    .filter((example) => example.available)
    .map((example) => ({
      id: example.id,
      title: SCENARIO_TITLES[example.capability] ?? example.capabilityLabel,
      prompt: example.text,
      capability: example.capability,
      capabilityLabel: example.capabilityLabel,
      executorId: example.executorId,
      executorName: example.executorName,
      etaLabel: SCENARIO_ETA[example.capability] ?? "通常几分钟内",
      recommended: false,
    }));

  if (scenarios.length === 0) {
    return [{ ...CHAT_SCENARIO, recommended: true }];
  }

  return [
    { ...scenarios[0]!, recommended: true },
    ...scenarios.slice(1),
    CHAT_SCENARIO,
  ];
}

/** Kotana 自己执行的示例：按能力表声明视为可用。 */
function selfExample(
  capability: CapabilityId,
  rules: readonly CapabilityRuleView[],
): CapabilityExampleView {
  return {
    id: capability,
    text: EXAMPLE_TEXTS[capability] ?? capabilityLabel(capability),
    capability,
    capabilityLabel: capabilityLabel(capability),
    executorId: "kotana",
    executorName: "Kotana 自己做",
    available: true,
    statusLabel: STATUS_LABELS.available,
    reason: ruleText(rules, capability),
  };
}

/** 交给 agent 的示例：可用时指向实际接单者，不可用时给出修复入口。 */
function agentExample(
  capability: CapabilityId,
  rules: readonly CapabilityRuleView[],
  executors: ReadonlyMap<string, CapabilityExecutorView>,
): CapabilityExampleView {
  const declarations = EXECUTOR_CAPABILITIES.filter(
    (item) => item.kind === "agent" && item.capabilities.includes(capability),
  );
  const preferred = declarations[0];
  const available = declarations
    .map((item) => executors.get(item.id))
    .find((executor) => executor?.status === "available");
  const executor = available ?? (preferred === undefined ? undefined : executors.get(preferred.id));
  const status = executor?.status ?? "missing";
  const isAvailable = status === "available";

  return {
    id: capability,
    text: EXAMPLE_TEXTS[capability] ?? capabilityLabel(capability),
    capability,
    capabilityLabel: capabilityLabel(capability),
    executorId: executor?.id ?? preferred?.id ?? "unknown",
    executorName: executor?.name ?? preferred?.name ?? "未知执行者",
    available: isAvailable,
    statusLabel: STATUS_LABELS[status],
    reason: exampleReason(rules, capability, preferred, executor),
    ...(isAvailable ? {} : { fix: executorFix(executor, preferred) }),
  };
}

/** 示例原因：规则说明；实际接单者与优先执行者不同时补充说明。 */
function exampleReason(
  rules: readonly CapabilityRuleView[],
  capability: CapabilityId,
  preferred: ExecutorCapabilityDeclaration | undefined,
  executor: CapabilityExecutorView | undefined,
): string {
  const rule = ruleText(rules, capability);

  if (
    executor === undefined ||
    preferred === undefined ||
    executor.id === preferred.id
  ) {
    return rule;
  }

  return `${rule}；当前由 ${executor.name} 接单`;
}

/** 不可用时的修复入口：agent 去 Agents 页，软件去 Software 页。 */
function executorFix(
  executor: CapabilityExecutorView | undefined,
  preferred: ExecutorCapabilityDeclaration | undefined,
): CapabilityFixView {
  const agentId = executor?.id ?? preferred?.id;
  const name = executor?.name ?? preferred?.name ?? "对应执行者";
  const needsLogin = executor?.status === "needs_login";

  return {
    view: "agents",
    ...(agentId === undefined ? {} : { agentId }),
    label: needsLogin ? `到执行者页登录 ${name}` : `到执行者页处理 ${name}`,
  };
}

/** 取一条规则的文案；找不到时用能力名兜底。 */
function ruleText(
  rules: readonly CapabilityRuleView[],
  capability: CapabilityId,
): string {
  return (
    rules.find((rule) => rule.capability === capability)?.text ??
    `${capabilityLabel(capability)}：按能力路由规则`
  );
}

/** 只保留当前真的能启动的软件，条件与派活时的 resolveAppLaunch 保持一致。 */
function launchableSoftware(
  items: readonly SoftwareScanItem[],
): readonly SoftwareScanItem[] {
  return items.filter(
    (item) =>
      item.available &&
      item.callable &&
      item.path !== undefined &&
      item.actions?.some((action) => action.id === "launch") === true,
  );
}

/** 优先用计算器做示例；没有时用第一个可启动软件。 */
function isCalculator(item: SoftwareScanItem): boolean {
  return /计算器|calc/iu.test(`${item.id} ${item.name}`);
}

/** 能力声明转成带中文名的条目。 */
function toCapabilityEntry(capability: CapabilityId): CapabilityEntryView {
  return { capability, label: capabilityLabel(capability) };
}

/** 统一转换未知错误。 */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
