import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { TauriInvoke } from "./tauri-transport";

/**
 * 启动器控制面 Transport（仅设置中心使用）。
 *
 * 只负责把请求转给 Tauri 壳的 `launcher_request`，由壳读取
 * `<dataDir>/launcher/control.json` 再访问启动器的本机控制 API。
 * 值班台不直接读写 config.json 或 Windows 凭据。
 */

/** 启动器看到的 Runtime 状态。 */
export interface LauncherRuntimeView {
  readonly running: boolean;
  readonly pid: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly webRunning: boolean;
  readonly qqBound: boolean;
  readonly qqState: string;
}

/** 设置视图；不包含 API Key。 */
export interface LauncherSettingsView {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly hasApiKey: boolean;
}

/** `GET /status` 的响应。 */
export interface LauncherStatus {
  readonly root: string;
  readonly dataDir: string;
  readonly environment: string;
  readonly configured: boolean;
  readonly runtime: LauncherRuntimeView;
  readonly settings: LauncherSettingsView;
  readonly lastError: string | null;
}

/** `POST /settings` 的请求体。 */
export interface LauncherSaveSettingsInput {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  /** 留空表示保持原有凭据不变。 */
  readonly apiKey?: string;
}

/** Runtime 的 QQ 扫码绑定阶段。 */
export type QqBindStatus =
  | { readonly state: "idle" }
  | { readonly state: "waiting" }
  | { readonly state: "qr"; readonly qrSvg: string }
  | { readonly state: "connected"; readonly appId?: string }
  | { readonly state: "failed"; readonly error: string };

/** 启动器控制面的完整方法集合。 */
export class LauncherTransport {
  constructor(private readonly invoke: TauriInvoke) {}

  /** 读取启动器、Runtime 与设置状态。 */
  status(): Promise<LauncherStatus> {
    return this.request("GET", "/status");
  }

  /** 保存 Provider 设置；不会重启 Runtime。 */
  saveSettings(input: LauncherSaveSettingsInput): Promise<LauncherStatus> {
    return this.request("POST", "/settings", input);
  }

  startRuntime(): Promise<LauncherStatus> {
    return this.request("POST", "/runtime/start");
  }

  stopRuntime(): Promise<LauncherStatus> {
    return this.request("POST", "/runtime/stop");
  }

  restartRuntime(): Promise<LauncherStatus> {
    return this.request("POST", "/runtime/restart");
  }

  /** 确保 Runtime 运行并打开值班台。 */
  openConsole(): Promise<LauncherStatus> {
    return this.request("POST", "/web/start");
  }

  /** 发起 QQ 扫码绑定。 */
  qqBind(): Promise<QqBindStatus> {
    return this.request("POST", "/qq/bind");
  }

  /** 读取 QQ 扫码绑定进度。 */
  qqStatus(): Promise<QqBindStatus> {
    return this.request("GET", "/qq/status");
  }

  /** 停止 Runtime 并退出启动器。 */
  quit(): Promise<null> {
    return this.request("POST", "/quit");
  }

  private request<T>(
    method: string,
    path: string,
    payload?: unknown,
  ): Promise<T> {
    return this.invoke<T>("launcher_request", {
      method,
      path,
      payload: payload ?? null,
    });
  }
}

/** 使用 Tauri IPC 创建启动器 Transport。 */
export function createLauncherTransport(): LauncherTransport {
  const invoke: TauriInvoke = (command, args) =>
    tauriInvoke(command, args as Record<string, unknown> | undefined);
  return new LauncherTransport(invoke);
}
