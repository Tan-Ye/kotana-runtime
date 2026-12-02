/** 参与派活选择的 agent 摘要（结构类型，避免依赖具体扫描适配器）。 */
export interface DispatchAgentCandidate {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly available: boolean;
  /** 是否支持真实调用；只有支持真实调用的 agent 才能接派活。 */
  readonly invokable?: boolean;
  /** 连接测试结果；明确失败的不参与派活。 */
  readonly connection?: {
    readonly status: "ok" | "failed" | "skipped";
  };
}

/** agent 岗位映射：agent id -> 岗位。 */
export type DispatchRoleMap = Readonly<
  Record<string, { readonly title: string }>
>;

/** 一次 agent 选择的结果。 */
export interface DispatchAgentSelection {
  /** 被选中的 agent；没有可调用 agent 时为 undefined。 */
  readonly agent: DispatchAgentCandidate | undefined;
  /** 选择原因，便于 CLI 展示与排查。 */
  readonly reason: "role-match" | "fallback-dsh" | "fallback-first" | "none";
  /** 命中的岗位；回退时可能为空。 */
  readonly role?: string;
}

/**
 * 按任务分析的建议岗位选择可真实调用的 CLI agent。
 *
 * 选择顺序：岗位完全匹配 → dsh → 第一个可调用 agent。
 * 不可调用或未安装的 agent 不参与选择，避免把活派给接不了单的下属。
 */
export function selectDispatchAgent(
  items: readonly DispatchAgentCandidate[],
  roles: DispatchRoleMap,
  suggestedRole: string | undefined,
): DispatchAgentSelection {
  const candidates = items.filter(
    (item) =>
      item.kind === "cli" &&
      item.available === true &&
      item.invokable === true &&
      item.connection?.status !== "failed",
  );
  const expectedRole = suggestedRole?.trim();

  if (expectedRole) {
    const normalized = expectedRole.toLocaleLowerCase();
    const matched = candidates.find(
      (item) =>
        roles[item.id]?.title.trim().toLocaleLowerCase() === normalized,
    );

    if (matched) {
      return { agent: matched, reason: "role-match", role: expectedRole };
    }
  }

  const dsh = candidates.find((item) => item.id === "dsh");

  if (dsh) {
    return { agent: dsh, reason: "fallback-dsh" };
  }

  const first = candidates[0];

  return first
    ? { agent: first, reason: "fallback-first" }
    : { agent: undefined, reason: "none" };
}

/** 工单里的一项工具能力（结构类型）。 */
export interface DispatchToolItem {
  readonly name: string;
  readonly available: boolean;
  readonly callable: boolean;
  readonly capabilities: readonly string[];
  readonly tasks: readonly string[];
  readonly methods: readonly string[];
  readonly alternatives: readonly string[];
}

/** 软件扫描结果中与工单相关的部分。 */
export interface DispatchToolCatalog {
  readonly items: readonly DispatchToolItem[];
}

/**
 * 把软件检测结果压成派活工单里的工具清单。
 *
 * 只保留用途、调用方式和替代方案，不带版本与连接细节，避免挤占任务上下文。
 */
export function buildToolCatalogSection(result: DispatchToolCatalog): string {
  const callable = result.items.filter((item) => item.available && item.callable);
  const guiOnly = result.items.filter((item) => item.available && !item.callable);
  const missing = result.items.filter((item) => !item.available);
  const lines = [
    "## 可调用工具",
    "以下工具已在本机检测可用；需要时直接调用，不要臆造不存在的工具。",
  ];

  if (callable.length === 0) {
    lines.push("- 暂未检测到可调用软件");
  }

  for (const item of callable) {
    const capabilities =
      item.capabilities.length > 0
        ? `；软件功能：${item.capabilities.join("；")}`
        : "";
    const tasks =
      item.tasks.length > 0 ? `；可执行任务：${item.tasks.join("；")}` : "";
    const methods =
      item.methods.length > 0 ? `；调用：${item.methods.join("；")}` : "";
    lines.push(`- ${item.name}${capabilities}${tasks}${methods}`);
  }

  if (guiOnly.length > 0) {
    lines.push(
      "",
      "## 不可调用：已安装但仅 GUI",
      "这些软件已安装，但没有稳定的命令行入口；需要时用启动命令、协议或 UI 自动化。",
    );

    for (const item of guiOnly) {
      const capabilities =
        item.capabilities.length > 0
          ? `；软件功能：${item.capabilities.join("；")}`
          : "";
      const tasks =
        item.tasks.length > 0 ? `；可执行任务：${item.tasks.join("；")}` : "";
      const methods =
        item.methods.length > 0 ? `；启动：${item.methods.join("；")}` : "";
      const alternatives =
        item.alternatives.length > 0
          ? `；自动化/替代：${item.alternatives.join("；")}`
          : "";
      lines.push(`- ${item.name}${capabilities}${tasks}${methods}${alternatives}`);
    }
  }

  lines.push(
    "",
    "## 不可调用：未安装工具与替代方案",
    "需要这些能力时，优先用下列替代方案，不要假设工具已经安装。",
  );

  if (missing.length === 0) {
    lines.push("- 无");
  }

  for (const item of missing) {
    const capabilities =
      item.capabilities.length > 0
        ? `（软件功能：${item.capabilities.join("；")}）`
        : "";
    const tasks =
      item.tasks.length > 0 ? `；可执行任务：${item.tasks.join("；")}` : "";
    const alternatives =
      item.alternatives.length > 0
        ? item.alternatives.join("；")
        : "暂无替代方案";
    lines.push(`- ${item.name}${capabilities}${tasks}：${alternatives}`);
  }

  return lines.join("\n");
}
