import {
  CLI_AGENTS,
  scan,
  type AgentScanItem,
  type AgentScanResult,
  type ScanOptions,
} from "./scan.ts";

/**
 * 执行者健康状态。
 *
 * 外部 CLI 失败不等于「能力不存在」：这里把未安装、未登录、不可真实调用、
 * 版本不兼容与探测失败分开，供派活路由与主界面展示同一份结论。
 */
export type AgentHealthState =
  | "healthy"
  | "not-installed"
  | "needs-login"
  | "not-invokable"
  | "version-incompatible"
  | "error";

/** 状态的中文展示文案。 */
export const AGENT_HEALTH_LABELS: Readonly<Record<AgentHealthState, string>> = {
  healthy: "可用",
  "not-installed": "未安装",
  "needs-login": "已安装未登录",
  "not-invokable": "不可真实调用",
  "version-incompatible": "版本不兼容",
  error: "探测失败",
};

/** 版本要求：最低可用版本。 */
export interface AgentVersionRequirement {
  readonly minVersion: string;
}

/** 单个执行者的健康结论。 */
export interface AgentHealthItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "cli" | "service" | "app";
  /** 命令或服务是否被检测到；与 available 保持一致，便于复用扫描结构。 */
  readonly available: boolean;
  readonly invokable?: boolean;
  readonly version?: string;
  readonly path?: string;
  readonly command?: string;
  readonly commands?: readonly string[];
  readonly methods?: readonly string[];
  readonly connection?: AgentScanItem["connection"];
  readonly state: AgentHealthState;
  readonly healthy: boolean;
  readonly detail: string;
  readonly hints?: readonly string[];
  /** 本次巡检时间。 */
  readonly checkedAt: string;
}

/** 健康巡检结果。 */
export interface AgentHealthResult {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly items: readonly AgentHealthItem[];
}

/** 巡检选项；在扫描选项之上增加版本要求与目标过滤。 */
export interface AgentHealthOptions extends ScanOptions {
  /** 按 id 覆盖最低版本要求；值是版本号或 { minVersion }。 */
  readonly requirements?: Readonly<
    Record<string, string | AgentVersionRequirement>
  >;
  /** 只检查这些 id；未提供时检查所有 CLI 智能体。 */
  readonly agentIds?: readonly string[];
}

/** 从 CLI 定义里取默认最低版本要求。 */
export const DEFAULT_AGENT_HEALTH_REQUIREMENTS: Readonly<
  Record<string, string>
> = Object.fromEntries(
  CLI_AGENTS.filter(
    (agent) => agent.minVersion !== undefined && agent.minVersion !== "",
  ).map((agent) => [agent.id, agent.minVersion as string]),
);

/**
 * 检查已接入执行者的健康状态。
 *
 * 只做安装、连接、可调用性与版本检查，不发起模型对话、不消耗额度。
 *
 * @param options 扫描参数、版本要求与目标过滤。
 * @returns 可直接复用的健康结论。
 */
export async function inspectAgentHealth(
  options: AgentHealthOptions = {},
): Promise<AgentHealthResult> {
  const scanned = await scan({
    ...options,
    includeServices: false,
  });
  const requirements = resolveRequirements(options.requirements);
  const targetIds =
    options.agentIds === undefined ? undefined : new Set(options.agentIds);
  const items = scanned.items
    .filter((item) => item.kind === "cli")
    .filter((item) => targetIds === undefined || targetIds.has(item.id))
    .map((item) => deriveHealthItem(item, requirements, scanned.scannedAt));

  return {
    schemaVersion: 1,
    checkedAt: scanned.scannedAt,
    items,
  };
}

/**
 * 从扫描结果推导健康状态；测试与上层复用都走这里。
 *
 * @param scanned 扫描结果。
 * @param requirements 最低版本要求；未提供时使用 CLI 定义里的默认值。
 * @returns 结构化的健康结论。
 */
export function deriveAgentHealth(
  scanned: Pick<AgentScanResult, "scannedAt" | "items">,
  requirements?: Readonly<Record<string, string | AgentVersionRequirement>>,
): AgentHealthResult {
  const resolved = resolveRequirements(requirements);

  return {
    schemaVersion: 1,
    checkedAt: scanned.scannedAt,
    items: scanned.items
      .filter((item) => item.kind === "cli")
      .map((item) =>
        deriveHealthItem(item, resolved, scanned.scannedAt),
      ),
  };
}

/** 推导单个条目。 */
function deriveHealthItem(
  item: AgentScanItem,
  requirements: Readonly<Record<string, string>>,
  checkedAt: string,
): AgentHealthItem {
  const base = {
    id: item.id,
    name: item.name,
    kind: item.kind,
    available: item.available,
    ...(item.invokable === undefined ? {} : { invokable: item.invokable }),
    ...(item.version === undefined ? {} : { version: item.version }),
    ...(item.path === undefined ? {} : { path: item.path }),
    ...(item.command === undefined ? {} : { command: item.command }),
    ...(item.commands === undefined ? {} : { commands: item.commands }),
    ...(item.methods === undefined ? {} : { methods: item.methods }),
    ...(item.connection === undefined ? {} : { connection: item.connection }),
    checkedAt,
  } as const;

  if (item.available !== true) {
    return {
      ...base,
      state: "not-installed",
      healthy: false,
      detail: "未检测到命令；需要在 Agents 页安装或指定已有路径。",
      hints: ["先安装该 agent，或指定可执行文件路径"],
    };
  }

  const connectionFailed = item.connection?.status === "failed";

  // 已安装但探测命令失败：先判断是不是登录/凭据问题，其余按探测失败处理，
  // 不能直接说成「没有这个能力」。
  if (connectionFailed && isAuthText(item.connection?.error)) {
    return {
      ...base,
      state: "needs-login",
      healthy: false,
      detail: item.connection?.error ?? "命令提示需要登录或凭据。",
      hints: item.connection?.hints ?? ["在终端完成一次登录后重新巡检"],
    };
  }

  if (connectionFailed) {
    return {
      ...base,
      state: "error",
      healthy: false,
      detail: item.connection?.error ?? "连接测试失败。",
      hints: item.connection?.hints ?? [
        "命令已安装但执行失败；检查权限、依赖、网络与登录状态",
      ],
    };
  }

  if (item.invokable !== true) {
    return {
      ...base,
      state: "not-invokable",
      healthy: false,
      detail: "可以检测到命令，但没有可用的非交互调用入口。",
      hints: ["该 agent 只能手动使用；需要派活时请换一个可真实调用的执行者"],
    };
  }

  const minVersion = Object.hasOwn(requirements, item.id) ? requirements[item.id] : undefined;

  if (
    minVersion !== undefined &&
    item.version !== undefined &&
    compareVersions(item.version, minVersion) < 0
  ) {
    return {
      ...base,
      state: "version-incompatible",
      healthy: false,
      detail: `当前版本 ${item.version} 低于要求的 ${minVersion}。`,
      hints: ["升级该 agent 后重新巡检"],
    };
  }

  return {
    ...base,
    state: "healthy",
    healthy: true,
    detail:
      item.version === undefined
        ? "命令可调用；版本未报告，未做兼容性判断。"
        : `命令可调用${minVersion === undefined ? "" : `，版本满足 ≥ ${minVersion}`}。`,
  };
}

/** 合并默认要求与显式覆盖。 */
function resolveRequirements(
  overrides: Readonly<Record<string, string | AgentVersionRequirement>> | undefined,
): Readonly<Record<string, string>> {
  const resolved: Record<string, string> = { ...DEFAULT_AGENT_HEALTH_REQUIREMENTS };

  for (const [id, value] of Object.entries(overrides ?? {})) {
    const version = typeof value === "string" ? value : value.minVersion;

    if (version.trim() !== "") {
      resolved[id] = version.trim();
    }
  }

  return resolved;
}

/**
 * 比较两个版本号；忽略前缀并逐段比较数字。
 *
 * @returns 负数表示 a 低于 b，0 表示相等，正数表示 a 高于 b。
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const x = left[index] ?? 0;
    const y = right[index] ?? 0;

    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }

  return 0;
}

/** 提取版本号里的数字段；没有数字时返回空数组。 */
function parseVersion(text: string): number[] {
  // 优先匹配带点号的语义化版本号，避免把 "GPT-4 CLI v0.0.9" 误提取为 4。
  const semver = String(text).match(/\d+\.\d+(?:\.\d+)*/u);
  const match = semver ?? String(text).match(/\d+/u);

  if (match === null) {
    return [];
  }

  return match[0].split(".").map((part) => Number.parseInt(part, 10));
}

/** 判断文本是否指向登录或凭据问题（带词边界，避免端口号 4010 或 author 误判）。 */
export function isAuthText(text: string | undefined): boolean {
  if (text === undefined) {
    return false;
  }

  return /\b(?:auth(?:entication|orization)?|login|log in|sign in|unauthorized|forbidden|401|403|credentials?|api[_ -]?key)\b|登录|凭据|未授权/iu.test(
    text,
  );
}

/** 把巡检结果排成终端文本。 */
export function formatAgentHealthReport(result: AgentHealthResult): string {
  const healthy = result.items.filter((item) => item.healthy).length;
  const lines = [
    `巡检完成：${healthy} / ${result.items.length} 个 agent 健康（${new Date(result.checkedAt).toLocaleString("zh-CN")}）。`,
    "",
    ...result.items.map((item) => {
      const version =
        item.version === undefined ? "" : ` ${item.version}`;
      const hints =
        item.hints === undefined || item.hints.length === 0
          ? ""
          : `\n    可能原因：${item.hints.join("；")}`;

      return `  [${AGENT_HEALTH_LABELS[item.state]}] ${item.name}${version}：${item.detail}${hints}`;
    }),
  ];

  return lines.join("\n");
}
