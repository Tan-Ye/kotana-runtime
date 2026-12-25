/**
 * 执行前动作预览。
 *
 * 审批与确认要展示「具体会做什么」，而不是只给工具名和脱敏参数：
 * 目标应用与窗口、将要点击或输入的内容、将要打开的地址、将要发送的消息与对象。
 * 预览由真正要执行的参数派生，执行时复用同一份参数，保证预览与实际一致。
 *
 * 这里只做纯数据转换，不依赖模型或 UI。
 */

/** 预览来源：桌面结构化工具或宿主机结构化动作。 */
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

/** 桌面工具里可能表示目标应用/程序的字段。 */
const TARGET_KEYS = ["app", "application", "window_title", "program"] as const;
/** 桌面工具里表示目标窗口的字段。 */
const WINDOW_KEYS = ["window_id", "window"] as const;
/** 桌面工具里表示目标元素的字段。 */
const ELEMENT_KEYS = ["ref_id", "ref", "element"] as const;
/** 桌面工具里表示输入内容或按键的字段。 */
const CONTENT_KEYS = ["value", "text", "combo"] as const;
/** 桌面工具里表示地址或路径的字段。 */
const ADDRESS_KEYS = ["url", "path", "output_path"] as const;
/** 桌面工具里表示消息对象的字段。 */
const RECIPIENT_KEYS = ["recipient", "to", "contact"] as const;

/**
 * 从一次桌面工具调用构造预览。
 *
 * 参数直接来自即将交给执行器的对象；调用方必须在参数定稿后调用，
 * 不要在之后改写参数，否则预览会与实际执行不一致。
 */
export function buildDesktopActionPreview(
  tool: string,
  args: Readonly<Record<string, unknown>>,
): ActionPreview {
  const target = readText(args, TARGET_KEYS);
  const window = readText(args, WINDOW_KEYS);
  const element = readText(args, ELEMENT_KEYS);
  const content = readText(args, CONTENT_KEYS);
  const address = readText(args, ADDRESS_KEYS);
  const recipient = readText(args, RECIPIENT_KEYS);

  return {
    kind: "desktop",
    action: tool,
    ...(target === undefined ? {} : { target }),
    ...(window === undefined ? {} : { window }),
    ...(element === undefined ? {} : { element }),
    ...(content === undefined ? {} : { content }),
    ...(address === undefined ? {} : { address }),
    ...(recipient === undefined ? {} : { recipient }),
    summary: desktopSummary(tool, { target, window, element, content, address, recipient }),
    detail: formatDetail(tool, {
      target,
      window,
      element,
      content,
      address,
      recipient,
    }),
  };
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

/** 生成桌面动作的一行摘要。 */
function desktopSummary(
  tool: string,
  fields: {
    readonly target: string | undefined;
    readonly window: string | undefined;
    readonly element: string | undefined;
    readonly content: string | undefined;
    readonly address: string | undefined;
    readonly recipient: string | undefined;
  },
): string {
  const where = [fields.target, fields.window].filter(Boolean).join(" / ");
  const location = where === "" ? "" : `（${where}）`;

  switch (tool) {
    case "desktop_click":
      return `点击元素 ${fields.element ?? "未知"}${location}`;
    case "desktop_set_value":
      return `在 ${fields.element ?? "输入框"} 输入「${truncateInline(fields.content)}」${location}`;
    case "desktop_press":
      return `按下按键 ${fields.content ?? "未知"}${location}`;
    case "desktop_screenshot":
      return `截图${location}${fields.address === undefined ? "" : ` → ${fields.address}`}`;
    case "desktop_wait":
      return `等待${fields.content === undefined ? "" : `「${truncateInline(fields.content)}」`}${location}`;
    case "desktop_list_windows":
    case "desktop_snapshot":
    case "desktop_find":
    case "desktop_get":
      return `查看界面${location || (fields.element === undefined ? "" : `元素 ${fields.element}`)}`;
    default:
      return `执行 ${tool}${location}`;
  }
}

/** 生成多行明细，逐项展示目标与内容。 */
function formatDetail(
  tool: string,
  fields: {
    readonly target: string | undefined;
    readonly window: string | undefined;
    readonly element: string | undefined;
    readonly content: string | undefined;
    readonly address: string | undefined;
    readonly recipient: string | undefined;
  },
): string {
  return [
    `动作：${tool}`,
    ...(fields.target === undefined ? [] : [`目标应用：${fields.target}`]),
    ...(fields.window === undefined ? [] : [`目标窗口：${fields.window}`]),
    ...(fields.element === undefined ? [] : [`目标元素：${fields.element}`]),
    ...(fields.content === undefined ? [] : [`内容：${fields.content}`]),
    ...(fields.address === undefined ? [] : [`地址/路径：${fields.address}`]),
    ...(fields.recipient === undefined ? [] : [`对象：${fields.recipient}`]),
  ].join("\n");
}

/** 读取第一个非空字符串字段。 */
function readText(
  args: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = args[key];

    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }

  return undefined;
}

/** 摘要里截断长文本，明细仍保留完整内容。 */
function truncateInline(value: string | undefined): string {
  if (value === undefined) {
    return "…";
  }

  return value.length <= 60 ? value : `${value.slice(0, 60)}…`;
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
