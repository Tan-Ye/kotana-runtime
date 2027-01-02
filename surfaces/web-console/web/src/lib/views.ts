import type { ErrorView } from "./types";
import type { ConsoleLayer } from "./ui-preferences";

/**
 * 主界面一级导航。
 *
 * 按双层视图组织：
 * - 日常交流层（`daily`）：`chat`、`life`（生活与近况）、`orders`、`memory`、`system`（设置）；
 * - 开发者观测层（`developer`）：`observer`（生命观测）、`overview`、`automation`、`runtime`、`system`（全部 4 项）。
 */
export type ViewName =
  | "overview"
  | "orders"
  | "chat"
  | "life"
  | "observer"
  | "automation"
  | "memory"
  | "runtime"
  | "system";

/** 日常生活与近况一级页下的二级页签。 */
export type LifeDailyTab = "overview" | "books" | "explore" | "home" | "works";

/** 开发者生命观测一级页下的二级页签。 */
export type ObserverTab =
  | "vitals"
  | "individual"
  | "experience"
  | "growth"
  | "relations"
  | "environment"
  | "multimodal"
  | "web"
  | "desktop"
  | "gui"
  | "qqwin";

/** 自动化一级页下的二级页签。 */
export type AutomationTab = "watch" | "agents";

/** 记忆一级页下的二级页签。 */
export type MemoryTab = "memories" | "companion";

/** 运行一级页下的二级页签。 */
export type RuntimeTab = "collector" | "software" | "logs";

/** 系统一级页下的二级页签。 */
export type SystemTab = "settings" | "usage" | "data" | "doctor";

/** 二级页签的联合类型；不属于任何页签的一级页传 undefined。 */
export type ViewTab =
  | LifeDailyTab
  | ObserverTab
  | AutomationTab
  | MemoryTab
  | RuntimeTab
  | SystemTab;

/** 导航目标：一级页 + 可选的二级页签。 */
export interface NavTarget {
  readonly view: ViewName;
  readonly tab?: ViewTab;
}

/**
 * 界面展示开关。
 *
 * 默认日常层聚焦「对话 / 生活与近况 / 工单 / 记忆与人格 / 设置」，
 * 切换至开发者观测层后完整开放生命观测、总览、自动化、运行、用量、数据与自检。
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
  life: "生活与近况",
  observer: "生命观测",
  automation: "自动化",
  memory: "记忆与人格",
  runtime: "运行",
  system: "设置",
};

/** 一级页所属的分组，用于页头的小字标签。 */
export const VIEW_GROUPS: Record<ViewName, string> = {
  overview: "观测总览",
  orders: "日常工作",
  chat: "日常交流",
  life: "日常交流",
  observer: "生命观测",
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

const LIFE_TABS: readonly SubTab[] = [
  { value: "overview", label: "近况与分享" },
  { value: "books", label: "书架与阅读" },
  { value: "explore", label: "探索轨迹" },
  { value: "home", label: "个人空间" },
  { value: "works", label: "作品与兴趣" },
];

const OBSERVER_TABS: readonly SubTab[] = [
  { value: "vitals", label: "生命状态" },
  { value: "individual", label: "个体与人格" },
  { value: "experience", label: "经历与冲突" },
  { value: "growth", label: "成长与反思" },
  { value: "relations", label: "人际与社交" },
  { value: "environment", label: "环境感知" },
  { value: "multimodal", label: "多模态与空间" },
  { value: "web", label: "网络探索" },
  { value: "desktop", label: "桌面感知" },
  { value: "gui", label: "受控操作" },
  { value: "qqwin", label: "QQ 窗口私聊" },
];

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
  life: LIFE_TABS,
  observer: OBSERVER_TABS,
  automation: AUTOMATION_TABS,
  memory: MEMORY_TABS,
  runtime: RUNTIME_TABS,
  system: SYSTEM_TABS,
};

/** 各视角层的默认落地页。 */
export function defaultViewForLayer(layer: ConsoleLayer): ViewName {
  return layer === "developer" ? "observer" : "chat";
}

/** 判断一级入口在指定视角层是否开启展示。 */
export function isViewEnabled(
  view: ViewName,
  layer: ConsoleLayer = "daily",
): boolean {
  if (layer === "developer") {
    return true;
  }

  switch (view) {
    case "overview":
      return UI_FEATURE_FLAGS.showOverviewView;
    case "automation":
      return UI_FEATURE_FLAGS.showAutomationView;
    case "runtime":
      return UI_FEATURE_FLAGS.showRuntimeView;
    case "observer":
      return false;
    case "chat":
    case "life":
    case "orders":
    case "memory":
    case "system":
      return true;
  }
}

/** 按视角层与展示开关过滤系统页下的二级页签。 */
export function visibleSystemTabs(
  layer: ConsoleLayer = "daily",
): readonly SubTab[] {
  if (layer === "developer") {
    return SYSTEM_TABS;
  }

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
export function defaultTab(
  view: ViewName,
  layer: ConsoleLayer = "daily",
): ViewTab | undefined {
  if (view === "system") {
    return visibleSystemTabs(layer)[0]?.value;
  }
  const tabs = SUB_TABS[view];
  return tabs?.[0]?.value;
}

/** 将导航目标收敛到当前视角层开启的入口，避免内部跳转落到已关闭页面。 */
export function sanitizeNavTarget(
  target: NavTarget,
  layer: ConsoleLayer = "daily",
): NavTarget {
  if (!isViewEnabled(target.view, layer)) {
    return { view: defaultViewForLayer(layer) };
  }

  if (target.view === "system") {
    const allowed = visibleSystemTabs(layer);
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
export function targetForErrorView(
  view: ErrorView,
  layer: ConsoleLayer = "daily",
): NavTarget {
  switch (view) {
    case "settings":
      return sanitizeNavTarget({ view: "system", tab: "settings" }, layer);
    case "agents":
      return sanitizeNavTarget({ view: "automation", tab: "agents" }, layer);
    case "software":
      return sanitizeNavTarget({ view: "runtime", tab: "software" }, layer);
    case "collector":
      return sanitizeNavTarget({ view: "runtime", tab: "collector" }, layer);
    case "orders":
      return sanitizeNavTarget({ view: "orders" }, layer);
    case "chat":
      return sanitizeNavTarget({ view: "chat" }, layer);
    case "usage":
      return sanitizeNavTarget({ view: "system", tab: "usage" }, layer);
  }
}
