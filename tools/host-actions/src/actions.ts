/**
 * 宿主机动作的结构化定义与校验。
 *
 * 调用方只能传这些固定形状的动作；执行器不接受任意命令行字符串，
 * 参数最终由执行器按动作类型拆成 argv，避免把模型输出直接交给 shell。
 */

/** 动作风险等级；低风险动作不要求额外确认。 */
export type HostActionRisk = "low" | "medium" | "high";

/** 启动一个已安装的桌面程序。 */
export interface AppLaunchAction {
  readonly action: "app.launch";
  /** 目标标识，例如 chrome、edge；也可以配合 path 启动任意程序。 */
  readonly target: string;
  /** 显式可执行文件绝对路径；提供时优先于 target 解析。 */
  readonly path?: string;
  readonly args?: {
    /** 作为第一个参数传给程序的 URL。 */
    readonly url?: string;
  };
  readonly risk?: HostActionRisk;
}

/** 打开浏览器；target 省略或为 default 时交给系统默认浏览器。 */
export interface BrowserOpenAction {
  readonly action: "browser.open";
  readonly target?: "chrome" | "edge" | "default";
  readonly url?: string;
  readonly risk?: "low";
}

/** 在已打开的浏览器里导航；当前版本不实现，执行器会明确返回不支持。 */
export interface BrowserNavigateAction {
  readonly action: "browser.navigate";
  readonly target?: "chrome" | "edge" | "default";
  readonly url: string;
  readonly risk?: "medium";
}

/** 浏览器截图；当前版本不实现。 */
export interface BrowserScreenshotAction {
  readonly action: "browser.screenshot";
  readonly target?: "chrome" | "edge";
  readonly url?: string;
  readonly outputPath?: string;
  readonly risk?: "medium";
}

/** Office 导出 PDF；当前版本不实现。 */
export interface OfficeExportPdfAction {
  readonly action: "office.export-pdf";
  readonly inputPath: string;
  readonly outputPath: string;
  readonly risk?: "high";
}

/** 执行器接受的全部结构化动作。 */
export type HostAction =
  | AppLaunchAction
  | BrowserOpenAction
  | BrowserNavigateAction
  | BrowserScreenshotAction
  | OfficeExportPdfAction;

/** 已实现的动作类型。 */
export const IMPLEMENTED_ACTIONS = ["app.launch", "browser.open"] as const;

/** 是否是当前执行器真正实现的动作。 */
export function isImplementedAction(
  action: HostAction,
): action is AppLaunchAction | BrowserOpenAction {
  return action.action === "app.launch" || action.action === "browser.open";
}

/** 宿主机动作校验错误，携带稳定错误码。 */
export class HostActionValidationError extends Error {
  readonly code = "INVALID_ACTION";

  constructor(message: string) {
    super(message);
    this.name = "HostActionValidationError";
  }
}

/** 校验并规范化一个动作。
 *
 * 只接受本文件定义的结构；字段缺失、类型不对、危险 URL 协议或非法路径直接抛错。
 */
export function parseHostAction(value: unknown): HostAction {
  if (!isRecord(value)) {
    throw new HostActionValidationError("动作必须是对象");
  }

  const action = value["action"];

  if (typeof action !== "string") {
    throw new HostActionValidationError("动作缺少 action 字段");
  }

  switch (action) {
    case "app.launch":
      return parseAppLaunch(value);
    case "browser.open":
      return parseBrowserOpen(value);
    case "browser.navigate": {
      const url = validateHttpUrl(requireString(value, "url"), "url");
      const target = readBrowserTarget(value["target"], true);
      return {
        action,
        url,
        risk: "medium",
        ...(target === undefined ? {} : { target }),
      };
    }
    case "browser.screenshot": {
      const target = readBrowserTarget(value["target"], false);
      const rawUrl = readOptionalString(value["url"], "url");
      const url =
        rawUrl === undefined ? undefined : validateHttpUrl(rawUrl, "url");
      const outputPath = readOptionalString(value["outputPath"], "outputPath");
      if (outputPath !== undefined && !isAbsolutePath(outputPath)) {
        throw new HostActionValidationError(
          `outputPath 必须是安全的本地绝对路径：${outputPath}`,
        );
      }
      return {
        action,
        risk: "medium",
        ...(target === undefined ? {} : { target: target as "chrome" | "edge" }),
        ...(url === undefined ? {} : { url }),
        ...(outputPath === undefined ? {} : { outputPath }),
      };
    }
    case "office.export-pdf":
      return {
        action,
        inputPath: requireAbsolutePath(value, "inputPath"),
        outputPath: requireAbsolutePath(value, "outputPath"),
        risk: "high",
      };
    default:
      throw new HostActionValidationError(`不支持的动作：${action}`);
  }
}

/** 动作的人类可读名称。 */
export function formatActionLabel(action: HostAction): string {
  switch (action.action) {
    case "app.launch":
      return `app.launch ${action.target}`;
    case "browser.open":
      return `browser.open ${action.target ?? "default"}`;
    case "browser.navigate":
      return `browser.navigate ${action.target ?? "default"}`;
    case "browser.screenshot":
      return `browser.screenshot ${action.target ?? "default"}`;
    case "office.export-pdf":
      return "office.export-pdf";
  }
}

function parseAppLaunch(value: Record<string, unknown>): AppLaunchAction {
  const target = requireString(value, "target");
  const explicitPath = readOptionalString(value["path"], "path");

  if (explicitPath !== undefined && !isAbsolutePath(explicitPath)) {
    throw new HostActionValidationError(
      `path 必须是安全的本地绝对路径：${explicitPath}`,
    );
  }

  const url = readNestedUrl(value["args"]);

  return {
    action: "app.launch",
    target,
    ...(explicitPath === undefined ? {} : { path: explicitPath }),
    ...(url === undefined ? {} : { args: { url } }),
    risk: readRisk(value["risk"], "medium"),
  };
}

function parseBrowserOpen(value: Record<string, unknown>): BrowserOpenAction {
  const target = readBrowserTarget(value["target"], true);
  const rawUrl = readOptionalString(value["url"], "url");
  const url = rawUrl === undefined ? undefined : validateHttpUrl(rawUrl, "url");

  return {
    action: "browser.open",
    risk: "low",
    ...(target === undefined ? {} : { target }),
    ...(url === undefined ? {} : { url }),
  };
}

function readBrowserTarget(
  value: unknown,
  allowDefault: boolean,
): "chrome" | "edge" | "default" | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (value === "chrome" || value === "edge") {
    return value;
  }

  if (allowDefault && value === "default") {
    return value;
  }

  throw new HostActionValidationError(`不支持的浏览器目标：${String(value)}`);
}

function readNestedUrl(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new HostActionValidationError("args 必须是对象");
  }

  const rawUrl = readOptionalString(value["url"], "args.url");
  return rawUrl === undefined ? undefined : validateHttpUrl(rawUrl, "args.url");
}

function readRisk(value: unknown, fallback: HostActionRisk): HostActionRisk {
  if (value === undefined || value === null) {
    return fallback;
  }

  if (value === "low" || value === "medium" || value === "high") {
    return value;
  }

  throw new HostActionValidationError(`不支持的风险等级：${String(value)}`);
}

function requireString(value: Record<string, unknown>, field: string): string {
  const result = value[field];

  if (typeof result !== "string" || result.trim() === "") {
    throw new HostActionValidationError(`${field} 必须是非空字符串`);
  }

  return result.trim();
}

function requireAbsolutePath(
  value: Record<string, unknown>,
  field: string,
): string {
  const result = requireString(value, field);

  if (!isAbsolutePath(result)) {
    throw new HostActionValidationError(`${field} 必须是安全的本地绝对路径`);
  }

  return result;
}

function readOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new HostActionValidationError(`${field} 必须是字符串`);
  }

  return value.trim() === "" ? undefined : value.trim();
}

/** 仅允许安全的 http / https URL，拒绝危险协议、本地可执行路径与参数注入。 */
export function validateHttpUrl(value: string, field = "url"): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\r\n\u0000]/u.test(trimmed)) {
    throw new HostActionValidationError(`${field} 包含非法字符或不支持的格式`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HostActionValidationError(
      `${field} 必须是合法的 http/https URL：${trimmed}`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HostActionValidationError(
      `${field} 只允许 http/https 协议，拒绝：${parsed.protocol}`,
    );
  }

  return trimmed;
}

/** 仅允许本地盘符绝对路径；拒绝 UNC 远程路径、设备路径、控制字符与 `..` 穿越。 */
function isAbsolutePath(value: string): boolean {
  if (!/^[A-Za-z]:[\\/]/u.test(value)) {
    return false;
  }
  if (/[\r\n\u0000]/u.test(value)) {
    return false;
  }
  return !value.split(/[\\/]/u).includes("..");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
