import type { ActionableError, ErrorAction, ErrorView } from "./types";

/** 错误动作在界面上的文案。 */
export function errorActionLabel(action: ErrorAction): string {
  switch (action.kind) {
    case "open-view":
      return action.label ?? viewLabel(action.view);
    case "retry-dispatch":
      return "重试";
    case "cancel-dispatch":
      return "取消派活";
    case "copy-command":
      return `复制 ${action.command}`;
    case "open-url":
      return "打开链接";
  }
}

/** 一级视图的中文名。 */
export function viewLabel(view: ErrorView): string {
  return VIEW_LABELS[view];
}

/** 错误卡片动作的宿主回调；未提供时需要确认的动作直接忽略。 */
export interface ErrorActionHandlers {
  readonly openView?: (
    view: ErrorView,
    agentId?: string,
    orderId?: string,
  ) => void;
  readonly retry?: (dispatchId: string) => void | Promise<void>;
  readonly cancel?: (dispatchId: string) => void | Promise<void>;
  readonly notify?: (message: string) => void;
}

/**
 * 执行一个错误动作。
 *
 * 复制命令与打开链接是纯前端动作；跳转视图、重试、取消由宿主提供，
 * 未提供时不做任何事，避免按钮看起来可用却没有效果。
 */
export async function runErrorAction(
  action: ErrorAction,
  handlers: ErrorActionHandlers,
): Promise<void> {
  switch (action.kind) {
    case "copy-command":
      await copyText(action.command);
      handlers.notify?.(`已复制命令：${action.command}`);
      return;
    case "open-url":
      if (isSafeExternalUrl(action.url)) {
        window.open(action.url, "_blank", "noopener,noreferrer");
      }
      return;
    case "open-view":
      handlers.openView?.(action.view, action.agentId, action.orderId);
      return;
    case "retry-dispatch":
      await handlers.retry?.(action.dispatchId);
      return;
    case "cancel-dispatch":
      await handlers.cancel?.(action.dispatchId);
      return;
  }
}

/** 复制文本；剪贴板不可用时退回到临时输入框。 */
async function copyText(text: string): Promise<void> {
  if (navigator.clipboard !== undefined) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const input = document.createElement("textarea");
  input.value = text;
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.appendChild(input);
  input.select();
  document.execCommand("copy");
  document.body.removeChild(input);
}

/** 仅允许 https / http 外部链接，拒绝 javascript:/file:/data: 等危险协议。 */
function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** 判断错误是否还有可执行动作。 */
export function hasActions(error: ActionableError | null): boolean {
  return error !== null && error.actions.length > 0;
}

const VIEW_LABELS: Readonly<Record<ErrorView, string>> = {
  settings: "打开设置",
  agents: "打开执行者",
  software: "打开软件清单",
  orders: "打开工单",
  chat: "打开 chat",
  collector: "打开采集",
  usage: "打开成本与用量",
};
