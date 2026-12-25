import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { getBrowserStandaloneInvoke } from "./standalone-mock.ts";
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
  readonly petRunning: boolean;
}

/** 设置视图；不包含 API Key。 */
export interface LauncherSettingsView {
  readonly provider: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly hasApiKey: boolean;
  readonly petEnabled: boolean;
  readonly autostartConfigured: boolean;
  readonly autostartEnabled: boolean;
  readonly autostartConflict: boolean;
  readonly autostartSupported: boolean;
}

/** 采集器状态。 */
export interface CollectorStatusView {
  readonly running: boolean;
  readonly paused: boolean;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly todayTotal: number;
  readonly totalEvents: number;
  readonly lastEventAt?: string;
}

/** agent 卡片状态。 */
export type AgentCardStatus = "missing" | "needs_login" | "available" | "error";

/** 健康巡检状态。 */
export type AgentHealthState =
  | "healthy"
  | "not-installed"
  | "needs-login"
  | "not-invokable"
  | "version-incompatible"
  | "error";

/** 卡片上的健康巡检结论。 */
export interface AgentHealthView {
  readonly state: AgentHealthState;
  readonly label: string;
  readonly healthy: boolean;
  readonly checkedAt: string;
  readonly detail: string;
  readonly hints?: readonly string[];
  readonly version?: string;
  readonly invokable?: boolean;
}

/** 最近一次真实测试结果。 */
export interface AgentTestView {
  readonly ok: boolean;
  readonly at: string;
  readonly durationMs: number;
  readonly text?: string;
  readonly error?: string;
  readonly hints?: readonly string[];
}

/** 安装计划；界面展示包名与确切命令后再确认。 */
export interface AgentInstallPlan {
  readonly kind: "npm" | "installer";
  readonly packageName?: string;
  readonly url?: string;
  readonly label?: string;
  readonly manager?: string;
  readonly privateCommand?: string;
  readonly globalCommand?: string;
  readonly unavailableReason?: string;
}

/** 单张 agent 卡片。 */
export interface AgentCardView {
  readonly id: string;
  readonly name: string;
  readonly builtin: boolean;
  readonly status: AgentCardStatus;
  readonly version?: string;
  readonly path?: string;
  readonly capabilities: readonly string[];
  readonly loginHint: string;
  readonly lastTest?: AgentTestView;
  readonly install?: AgentInstallPlan;
  readonly invokable: boolean;
  /** 健康巡检结论；健康检查不可用时省略。 */
  readonly health?: AgentHealthView;
  /** 最近一次健康巡检时间。 */
  readonly lastCheckedAt?: string;
  readonly note?: string;
}

/** `GET /agents/status` 的响应。 */
export interface AgentsStatusView {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly privateToolsDir: string;
  readonly items: readonly AgentCardView[];
}

/** 一次安装、测试或指定路径操作的结果。 */
export interface AgentActionView {
  readonly status: AgentsStatusView;
  readonly message: string;
  readonly result?: AgentTestView;
}

/** 安装作用域。 */
export type AgentInstallScope = "private" | "global";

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
  private readonly invoke: TauriInvoke; constructor(invoke: TauriInvoke) { this.invoke = invoke; }

  /** 读取启动器、Runtime 与设置状态。 */
  status(): Promise<LauncherStatus> {
    return this.request("GET", "/status");
  }

  /** 保存 Provider 设置；Runtime 正在运行时启动器会自动重启以应用新配置。 */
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

  /** 本次进程内启停桌宠；不修改随 Kotana 启动偏好。 */
  setPetEnabled(enabled: boolean): Promise<LauncherStatus> {
    return this.request("POST", "/pet", { enabled });
  }

  /** 修改「随 Kotana 启动」偏好。 */
  setPetAutostart(enabled: boolean): Promise<LauncherStatus> {
    return this.request("POST", "/pet/autostart", { enabled });
  }

  /** 修改 Kotana 的 Windows 当前用户开机自启。 */
  setAutostart(enabled: boolean): Promise<LauncherStatus> {
    return this.request("POST", "/autostart", { enabled });
  }
  /** 读取采集器状态。 */
  collectorStatus(): Promise<CollectorStatusView> {
    return this.request("GET", "/collector/status");
  }

  /** 启动采集器。 */
  collectorStart(): Promise<CollectorStatusView> {
    return this.request("POST", "/collector/start");
  }

  /** 停止采集器。 */
  collectorStop(): Promise<CollectorStatusView> {
    return this.request("POST", "/collector/stop");
  }

  /** 暂停采集。 */
  collectorPause(): Promise<CollectorStatusView> {
    return this.request("POST", "/collector/pause");
  }

  /** 继续采集。 */
  collectorResume(): Promise<CollectorStatusView> {
    return this.request("POST", "/collector/resume");
  }

  /** 读取设置中心 Agents 页的卡片状态。 */
  agentsStatus(): Promise<AgentsStatusView> {
    return this.request("GET", "/agents/status");
  }

  /** 真实调用一次 agent；点击按钮本身即为确认。 */
  agentsTest(id: string): Promise<AgentActionView> {
    return this.request("POST", "/agents/test", { id });
  }

  /** 安装 agent；安装后自动测试。 */
  agentsInstall(
    id: string,
    scope: AgentInstallScope,
  ): Promise<AgentActionView> {
    return this.request("POST", "/agents/install", { id, scope });
  }

  /** 保存或清除用户指定的安装路径。 */
  agentsSetPath(id: string, path: string): Promise<AgentActionView> {
    return this.request("POST", "/agents/path", { id, path });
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
    }).catch((error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error));
    });
  }
}

/** 使用 Tauri IPC（或浏览器离线检视桩）创建启动器 Transport。 */
export function createLauncherTransport(
  customInvoke?: TauriInvoke,
): LauncherTransport {
  const invoke: TauriInvoke =
    customInvoke ??
    ((command, args) => {
      const mock = getBrowserStandaloneInvoke();
      if (mock) return mock(command, args);
      return tauriInvoke(command, args as Record<string, unknown> | undefined);
    });
  return new LauncherTransport(invoke);
}
