/**
 * 执行前动作预览。
 *
 * 审批与确认要展示「具体会做什么」，而不是只给工具名和脱敏参数：
 * 目标应用与窗口、将要点击或输入的内容、将要打开的地址、将要发送的消息与对象。
 * 预览由真正要执行的参数派生，执行时复用同一份参数，保证预览与实际一致。
 *
 * 这里只做纯数据转换，不依赖模型或 UI。
 */

/** 预览来源：保留 desktop 以兼容历史审批记录反序列化，新动作均为 host。 */
export type ActionPreviewKind = "desktop" | "host";

/** 一次将要执行的动作的结构化预览。 */
export interface ActionPreview {
  /** 动作来源。 */
  readonly kind: ActionPreviewKind;
  /** 工具名或宿主机动作名，例如 desktop_click、browser.open。 */
  readonly action: string;
  /** 目标应用或程序。 */
  readonly target?: string;
  /** 目标窗口。 */
  readonly window?: string;
  /** 目标元素引用。 */
  readonly element?: string;
  /** 将要点击、输入或按下的内容。 */
  readonly content?: string;
  /** 将要打开的地址或写入的路径。 */
  readonly address?: string;
  /** 将要发送消息的对象。 */
  readonly recipient?: string;
  /** 一行人类可读摘要。 */
  readonly summary: string;
  /** 多行明细，按字段逐条列出。 */
  readonly detail: string;
}

/** 从宿主机结构化动作构造预览；动作参数即实际下发参数。 */
export function buildHostActionPreview(action: {
  readonly action: string;
  readonly target?: string;
  readonly path?: string;
  readonly args?: { readonly url?: string };
  readonly url?: string;
}): ActionPreview {
  if (action.action === "browser.open") {
    const browser = action.target ?? "default";
    const address = action.url;

    return {
      kind: "host",
      action: action.action,
      target: browser,
      ...(address === undefined ? {} : { address }),
      summary:
        address === undefined
          ? `打开浏览器（${browser}）`
          : `打开浏览器（${browser}）：${address}`,
      detail: [
        `动作：打开浏览器`,
        `浏览器：${browser === "default" ? "系统默认" : browser}`,
        ...(address === undefined ? [] : [`地址：${address}`]),
      ].join("\n"),
    };
  }

  const program = action.target;
  const path = action.path ?? action.args?.url;

  return {
    kind: "host",
    action: action.action,
    ...(program === undefined ? {} : { target: program }),
    ...(path === undefined ? {} : { address: path }),
    summary:
      `启动软件：${program ?? "未知"}` + (path === undefined ? "" : `（${path}）`),
    detail: [
      `动作：启动软件`,
      `目标：${program ?? "未知"}`,
      ...(path === undefined ? [] : [`路径：${path}`]),
    ].join("\n"),
  };
}

/** 结构校验：审批记录从文件恢复时使用。 */
export function isActionPreview(value: unknown): value is ActionPreview {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  if (
    record["kind"] !== "desktop" &&
    record["kind"] !== "host"
  ) {
    return false;
  }

  if (
    typeof record["action"] !== "string" ||
    typeof record["summary"] !== "string" ||
    typeof record["detail"] !== "string"
  ) {
    return false;
  }

  for (const key of [
    "target",
    "window",
    "element",
    "content",
    "address",
    "recipient",
  ]) {
    if (record[key] !== undefined && typeof record[key] !== "string") {
      return false;
    }
  }

  return true;
}
