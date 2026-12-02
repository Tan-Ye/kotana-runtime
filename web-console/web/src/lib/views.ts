/** 值班台的视图。 */
export type ViewName =
  | "overview"
  | "orders"
  | "memory"
  | "logs"
  | "collector"
  | "software"
  | "settings";

/** 视图标题，供导航和页面头复用。 */
export const VIEW_TITLES: Record<ViewName, string> = {
  overview: "总览",
  orders: "工单",
  memory: "记忆",
  logs: "运行日志",
  collector: "采集",
  software: "软件",
  settings: "设置",
};
