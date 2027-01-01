import type { HostAction } from "../ports/host-action-executor.js";
import {
  assessBlockedAction,
  createBlockedActionDecision,
  isHardBlockCategory,
  type BlockedActionCategory,
  type BlockedActionDecision,
} from "../domain/risk-policy.js";
import { detectDesktopCapability } from "./capability-routing.js";

/** 派活规划可选参数。 */
export interface PlanDispatchOptions {
  /** 已由本机主人通过统一审批放行的风险类别；底层死线类别会被强制忽略。 */
  readonly approvedRiskCategories?: readonly BlockedActionCategory[];
}

/** 直接交给宿主机执行的动作计划。 */
export interface DirectActionPlan {
  readonly kind: "direct-action";
  readonly action: HostAction;
  /** 便于展示的目标标识，例如 chrome、default。 */
  readonly target: string;
  readonly risk: "low";
}

/**
 * 打开一个具名软件的意图。
 *
 * 这里只记录目标名；是否真的可调用由 DispatchService 查软件清单决定，
 * 不在名单里时直接拒绝，不交给 agent 临场发挥。
 */
export interface AppLaunchPlan {
  readonly kind: "app-launch";
  readonly target: string;
  readonly risk: "low";
}

/** 需要派给 agent 的复杂任务计划。 */
export interface AgentJobPlan {
  readonly kind: "agent-job";
  /** 任务原文；后续由派活准备补上 agent、工作目录与工具清单。 */
  readonly prompt: string;
  readonly risk: "medium" | "high";
}

/**
 * 风险策略直接阻断的计划。
 *
 * 命中后不进入任何执行链路，也没有审批入口；`decision` 只用于生成
 * 统一文案与审计事实。
 */
export interface BlockedActionPlan {
  readonly kind: "blocked";
  /** 用户任务原文。 */
  readonly prompt: string;
  readonly decision: BlockedActionDecision;
}

/** 一次派活的规划结果：阻断、直接动作、具名软件启动，或 agent 工单。 */
export type DispatchPlan =
  | BlockedActionPlan
  | DirectActionPlan
  | AppLaunchPlan
  | AgentJobPlan;

/** 直接动作只接受「打开/启动 + 浏览器或 URL」这类短指令。 */
const LAUNCH_PREFIX =
  /^(?:请|帮我|麻烦|给我)?\s*(?:打开|启动|运行|访问|浏览|open|launch)\s*[:：]?\s*/iu;

/** 浏览器别名；顺序重要，先长后短。 */
const BROWSER_ALIASES: readonly {
  readonly target: "chrome" | "edge";
  readonly pattern: RegExp;
}[] = [
  { target: "chrome", pattern: /google\s*chrome|谷歌浏览器|谷歌|chrome/iu },
  { target: "edge", pattern: /microsoft\s*edge|微软\s*edge|微软浏览器|edge/iu },
];

/** 只表示「浏览器」本身的短指令。 */
const GENERIC_BROWSER = /^(?:系统)?(?:默认)?浏览器$/iu;

/** 具名软件启动只接受单个短名称，避免把复杂指令误判成启动。 */
const APP_LAUNCH_NAME =
  /^([^\s，。；、！？,;:!?()（）【】《》"'“”‘’]{1,20})$/u;

/** 带路径、文件或页面含义的目标不按「启动软件」处理。 */
const NON_APP_TARGET =
  /[\\/.:]|文件|目录|文件夹|项目|终端|命令行|页面|网页|链接|浏览器|任务/u;

/** URL 或裸域名。 */
const URL_PATTERN =
  /(https?:\/\/[^\s，。；、！？)）】》]+|www\.[^\s，。；、！？)）】》]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s，。；、！？)）】》]*)?)/iu;

/** 高风险的派活信号；出现时交给 agent 并标高风险。 */
const HIGH_RISK_PATTERN =
  /删除|格式化|安装|卸载|部署|上线|权限|注册表|系统设置|写入|覆盖|重启|关机/iu;

/**
 * 把一条任务文字规划成直接动作、具名软件启动或 agent 工单。
 *
 * 纯规则实现，不调用任务分析、agent 扫描或软件扫描。先拦截不可执行的风险动作
 * （含向第三方发消息），再按「打开/启动」短指令判断直接动作，剩下的进入能力路由。
 */
export function planDispatch(
  text: string,
  options: PlanDispatchOptions = {},
): DispatchPlan {
  const raw = text.trim();
  // 硬保证：即使调用方误传入底层死线类别，也绝不允许绕过 hard_block。
  const approvedSet = new Set(
    (options.approvedRiskCategories ?? []).filter(
      (category) => !isHardBlockCategory(category),
    ),
  );
  // 风险判定先于一切路由：死线永不放行；未审批的可审批高风险动作同样拦截。
  const blocked = assessBlockedAction(raw);

  if (
    blocked !== null &&
    (blocked.action === "hard_block" || !approvedSet.has(blocked.category))
  ) {
    return { kind: "blocked", prompt: raw, decision: blocked };
  }

  const desktop = detectDesktopCapability(raw);

  // 未经主人审批时兜底拦截 im.send，确保不会悄悄进入执行；
  // 已审批放行时继续流向后续能力选择（当前无外部执行者时仍会诚实拒绝）。
  if (desktop === "im.send" && !approvedSet.has("third-party-message")) {
    return {
      kind: "blocked",
      prompt: raw,
      decision: createBlockedActionDecision("third-party-message", raw),
    };
  }

  const match = LAUNCH_PREFIX.exec(raw);

  if (match !== null) {
    const rest = raw.slice(match[0].length).trim();
    const direct = planDirectAction(rest);

    if (direct !== undefined) {
      return direct;
    }
  }

  return {
    kind: "agent-job",
    prompt: raw,
    risk:
      approvedSet.size > 0 || HIGH_RISK_PATTERN.test(raw) ? "high" : "medium",
  };
}

/** 尝试把「打开/启动」后的简短内容识别成直接动作。 */
function planDirectAction(
  rest: string,
): DirectActionPlan | AppLaunchPlan | undefined {
  const browserTarget = detectBrowser(rest);
  const url = extractUrl(rest);

  if (url !== undefined) {
    const leftover = removePunctuation(
      rest
        .replace(URL_PATTERN, "")
        .replace(/在|用|里|中/gu, ""),
    );

    if (browserTarget !== undefined) {
      const withoutBrowser = removePunctuation(
        leftover
          .replace(/google\s*chrome|谷歌浏览器|谷歌|chrome/giu, "")
          .replace(/microsoft\s*edge|微软\s*edge|微软浏览器|edge/giu, ""),
      );

      if (withoutBrowser !== "") {
        return undefined;
      }
    } else if (leftover !== "") {
      return undefined;
    }

    return browserPlan(browserTarget ?? "default", url);
  }

  if (browserTarget !== undefined && removeBrowserAlias(rest) === "") {
    return browserPlan(browserTarget);
  }

  if (GENERIC_BROWSER.test(rest)) {
    return browserPlan("default");
  }

  const appName = APP_LAUNCH_NAME.exec(rest)?.[1];

  // 裸的「打开 X」按具名软件处理；X 是否可调用留给派活服务查清单。
  if (appName !== undefined && !NON_APP_TARGET.test(appName)) {
    return { kind: "app-launch", target: appName, risk: "low" };
  }

  return undefined;
}

/** 识别浏览器别名。 */
function detectBrowser(text: string): "chrome" | "edge" | undefined {
  for (const alias of BROWSER_ALIASES) {
    if (alias.pattern.test(text)) {
      return alias.target;
    }
  }

  return undefined;
}

/** 去掉浏览器别名后剩下的文字。 */
function removeBrowserAlias(text: string): string {
  return removePunctuation(
    text
      .replace(/google\s*chrome|谷歌浏览器|谷歌|chrome/giu, "")
      .replace(/microsoft\s*edge|微软\s*edge|微软浏览器|edge/giu, ""),
  );
}

/** 构造浏览器打开计划。 */
function browserPlan(
  target: "chrome" | "edge" | "default",
  url?: string,
): DirectActionPlan {
  return {
    kind: "direct-action",
    target,
    risk: "low",
    action: {
      action: "browser.open",
      target,
      risk: "low",
      ...(url === undefined ? {} : { url }),
    },
  };
}

/** 抽取并规范化 URL；裸域名补 https://。 */
function extractUrl(text: string): string | undefined {
  const match = URL_PATTERN.exec(text);

  if (match?.[1] === undefined) {
    return undefined;
  }

  const value = match[1].replace(/[.,;:!?]+$/u, "");

  if (/^https?:\/\//iu.test(value)) {
    return value;
  }

  return `https://${value}`;
}

/** 去掉空白和常见标点，便于判断是否还有额外指令。 */
function removePunctuation(text: string): string {
  return text.replace(/[\s，。；、！？,;:!?()（）【】《》"'“”‘’]/gu, "");
}

/** 参与派活选择的 agent 摘要（结构类型，避免依赖具体扫描适配器）。 */
export interface DispatchAgentCandidate {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly available: boolean;
  /** 是否支持真实调用；只有支持真实调用的 agent 才能接派活。 */
  readonly invokable?: boolean;
  readonly version?: string;
  /** 连接测试结果；明确失败的不参与派活。 */
  readonly connection?: {
    readonly status: "ok" | "failed" | "skipped";
    readonly error?: string;
  };
  /** 健康巡检结论；有值时优先于连接状态判断。 */
  readonly health?: {
    readonly state: string;
    readonly healthy?: boolean;
  };
}

/** agent 岗位映射：agent id -> 岗位。 */
export type DispatchRoleMap = Readonly<
  Record<string, { readonly title: string }>
>;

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
        : "没有更合适的替代方案";
    lines.push(`- ${item.name}${capabilities}${tasks}：${alternatives}`);
  }

  return lines.join("\n");
}
