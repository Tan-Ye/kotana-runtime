import type { ErrorView } from "./types";

/**
 * 值班台一级导航。
 *
 * 按「日常最常做的事」排序，而不是按模块平铺：
 * 总览 / 工单 / 对话在前，自动化、记忆、运行居中，系统收在最后。
 * 原来的十多个独立页面变成一级入口下的二级页签，能力不变，层级更浅。
 */
export type ViewName =
  | "overview"
  | "orders"
  | "chat"
  | "automation"
  | "memory"
  | "runtime"
  | "system";

/** 自动化一级页下的二级页签。 */
export type AutomationTab = "watch" | "agents";

/** 记忆一级页下的二级页签。 */
export type MemoryTab = "memories" | "companion";

/** 运行一级页下的二级页签。 */
export type RuntimeTab = "collector" | "software" | "logs";

/** 系统一级页下的二级页签。 */
export type SystemTab = "settings" | "usage" | "data" | "doctor";

/** 二级页签的联合类型；不属于任何页签的一级页传 undefined。 */
export type ViewTab = AutomationTab | MemoryTab | RuntimeTab | SystemTab;

/** 导航目标：一级页 + 可选的二级页签。 */
export interface NavTarget {
  readonly view: ViewName;
  readonly tab?: ViewTab;
}

/**
 * 界面展示开关。
 *
 * 当前阶段聚焦「对话 / 派活工单 / 记忆与人格 / 设置」四块核心体验，
 * 其余页面与辅助组件源码保留，只在此处关闭入口展示。
 */
export interface UiFeatureFlags {
  readonly showOverviewView: boolean;
  readonly showAutomationView: boolean;
  readonly showRuntimeView: boolean;
  readonly showUsageTab: boolean;
  readonly showDataTab: boolean;
  readonly showDoctorTab: boolean;
  readonly showRailBadges: boolean;
  readonly showRailMultiChannelCard: boolean;
  readonly showChatInspector: boolean;
  readonly showChatSubtitle: boolean;
  readonly showChatCompactExamples: boolean;
  readonly showChatWelcomeScenarios: boolean;
}

export const UI_FEATURE_FLAGS: UiFeatureFlags = {
  showOverviewView: false,
  showAutomationView: false,
  showRuntimeView: false,
  showUsageTab: false,
  showDataTab: false,
  showDoctorTab: false,
  showRailBadges: false,
  showRailMultiChannelCard: false,
  showChatInspector: false,
  showChatSubtitle: false,
  showChatCompactExamples: false,
  showChatWelcomeScenarios: false,
};

/** 一级页标题，供导航、页头和跳转文案复用。 */
export const VIEW_TITLES: Record<ViewName, string> = {
  overview: "总览",
  orders: "工单",
  chat: "chat",
  automation: "自动化",
  memory: "记忆与人格",
  runtime: "运行",
  system: "设置",
};

/** 一级页所属的分组，用于页头的小字标签。 */
export const VIEW_GROUPS: Record<ViewName, string> = {
  overview: "日常工作",
  orders: "日常工作",
  chat: "日常工作",
  automation: "能力与自动化",
  memory: "个人",
  runtime: "运行",
  system: "系统",
};

/** 二级页签的展示文案。 */
export interface SubTab {
  readonly value: ViewTab;
  readonly label: string;
}

const AUTOMATION_TABS: readonly SubTab[] = [
  { value: "watch", label: "派活规则" },
  { value: "agents", label: "执行者" },
];

const MEMORY_TABS: readonly SubTab[] = [
  { value: "memories", label: "记忆" },
  { value: "companion", label: "人格与关心" },
];

const RUNTIME_TABS: readonly SubTab[] = [
  { value: "collector", label: "采集" },
  { value: "software", label: "软件" },
  { value: "logs", label: "日志" },
];

const SYSTEM_TABS: readonly SubTab[] = [
  { value: "settings", label: "模型与启动" },
  { value: "usage", label: "成本与用量" },
  { value: "data", label: "数据与备份" },
  { value: "doctor", label: "自检与诊断" },
];

/** 每个一级页的二级页签；没有二级页签时为空。 */
export const SUB_TABS: Partial<Record<ViewName, readonly SubTab[]>> = {
  automation: AUTOMATION_TABS,
  memory: MEMORY_TABS,
  runtime: RUNTIME_TABS,
  system: SYSTEM_TABS,
};

/** 判断一级入口是否开启展示。 */
export function isViewEnabled(view: ViewName): boolean {
  switch (view) {
    case "overview":
      return UI_FEATURE_FLAGS.showOverviewView;
    case "automation":
      return UI_FEATURE_FLAGS.showAutomationView;
    case "runtime":
      return UI_FEATURE_FLAGS.showRuntimeView;
    case "chat":
    case "orders":
    case "memory":
    case "system":
      return true;
  }
}

/** 按开关过滤系统页下的二级页签。 */
export function visibleSystemTabs(): readonly SubTab[] {
  return SYSTEM_TABS.filter((item) => {
    switch (item.value) {
      case "usage":
        return UI_FEATURE_FLAGS.showUsageTab;
      case "data":
        return UI_FEATURE_FLAGS.showDataTab;
      case "doctor":
        return UI_FEATURE_FLAGS.showDoctorTab;
      default:
        return true;
    }
  });
}

/** 一级页的默认二级页签。 */
export function defaultTab(view: ViewName): ViewTab | undefined {
  if (view === "system") {
    return visibleSystemTabs()[0]?.value;
  }
  const tabs = SUB_TABS[view];
  return tabs?.[0]?.value;
}

/** 将导航目标收敛到当前开启的入口，避免内部跳转落到已关闭页面。 */
export function sanitizeNavTarget(target: NavTarget): NavTarget {
  if (!isViewEnabled(target.view)) {
    return { view: "chat" };
  }

  if (target.view === "system") {
    const allowed = visibleSystemTabs();
    const tab =
      target.tab !== undefined &&
      allowed.some((item) => item.value === target.tab)
        ? target.tab
        : allowed[0]?.value ?? "settings";
    return { view: "system", tab };
  }

  return target.tab === undefined
    ? { view: target.view }
    : { view: target.view, tab: target.tab };
}

/** 把可操作错误里的旧视图名映射到新导航目标。 */
export function targetForErrorView(view: ErrorView): NavTarget {
  switch (view) {
    case "settings":
      return sanitizeNavTarget({ view: "system", tab: "settings" });
    case "agents":
      return sanitizeNavTarget({ view: "automation", tab: "agents" });
    case "software":
      return sanitizeNavTarget({ view: "runtime", tab: "software" });
    case "collector":
      return sanitizeNavTarget({ view: "runtime", tab: "collector" });
    case "orders":
      return sanitizeNavTarget({ view: "orders" });
    case "chat":
      return sanitizeNavTarget({ view: "chat" });
    case "usage":
      return sanitizeNavTarget({ view: "system", tab: "usage" });
  }
}
