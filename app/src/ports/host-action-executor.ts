/**
 * 宿主机动作执行端口。
 *
 * Runtime 不直接 spawn GUI 程序，也不把模型输出拼成 shell 命令；
 * 它只把结构化动作交给这个端口背后的独立工具（host-actions）。
 */

/** 动作风险等级。 */
export type HostActionRisk = "low" | "medium" | "high";

/** 启动一个已安装的桌面程序。 */
export interface AppLaunchAction {
  readonly action: "app.launch";
  readonly target: string;
  /** 显式可执行文件绝对路径；提供时优先于 target 解析。 */
  readonly path?: string;
  readonly args?: { readonly url?: string };
  readonly risk?: HostActionRisk;
}

/** 打开浏览器；target 省略或为 default 时交给系统默认浏览器。 */
export interface BrowserOpenAction {
  readonly action: "browser.open";
  readonly target?: "chrome" | "edge" | "default";
  readonly url?: string;
  readonly risk?: "low";
}

/** 当前 Runtime 会下发的全部结构化动作。 */
export type HostAction = AppLaunchAction | BrowserOpenAction;

/** 结构化失败信息。 */
export interface HostActionErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly nativeCode?: string | number;
}

/** 一次宿主机动作的结果。 */
export interface HostActionResult {
  /** host-actions 输出契约版本；旧内存实现可以省略，外部工具输出必须为 1。 */
  readonly schemaVersion?: 1;
  readonly ok: boolean;
  readonly action: string;
  readonly target: string;
  readonly program?: string;
  readonly path?: string;
  readonly pid?: number;
  readonly pidAlive?: boolean;
  readonly error?: HostActionErrorInfo;
  readonly durationMs: number;
}

/** 宿主机动作执行端口。 */
export interface HostActionExecutor {
  /** 执行一个结构化动作；实现必须自己收敛失败，不向调用方抛异常。 */
  run(
    action: HostAction,
    options?: { readonly signal?: AbortSignal },
  ): Promise<HostActionResult>;
}
