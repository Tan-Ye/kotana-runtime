/**
 * 执行者发现、巡检与调用的核心端口契约（KRT-212）。
 *
 * 将「发现/健康巡检（只读）」与「真实调用（有副作用）」拆为两个职责清晰的端口，
 * 由适配层实现，避免上层应用服务反向依赖具体工具适配器。
 */

/** 连接测试结果。 */
export interface AgentConnectionInfo {
  /** ok：探测命令或服务成功；failed：已安装但连接失败；skipped：未安装或不适用。 */
  readonly status: "ok" | "failed" | "skipped";
  /** 失败时的原始错误。 */
  readonly error?: string;
  /** 跳过测试的原因。 */
  readonly reason?: string;
  /** 可能原因。 */
  readonly hints?: readonly string[];
}

/** 一个被检测到的执行者或本地模型服务。 */
export interface AgentScanItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "cli" | "service" | "app";
  readonly available: boolean;
  readonly command?: string;
  readonly commands?: readonly string[];
  readonly path?: string;
  readonly version?: string;
  readonly endpoint?: string;
  readonly models?: readonly string[];
  /** 可用的调用方法：服务是 HTTP 路由，CLI 是子命令。 */
  readonly methods?: readonly string[];
  /** 是否支持真实测试调用。 */
  readonly invokable?: boolean;
  readonly error?: string;
  /** 连接测试结果。 */
  readonly connection?: AgentConnectionInfo;
}

/** 本机执行者扫描的结构化输出。 */
export interface AgentScanResult {
  readonly schemaVersion: 1;
  readonly scannedAt: string;
  readonly platform: string;
  readonly items: readonly AgentScanItem[];
}

/** 执行者健康状态；与 agent-scanner 工具保持一致。 */
export type AgentHealthState =
  | "healthy"
  | "not-installed"
  | "needs-login"
  | "not-invokable"
  | "version-incompatible"
  | "error";

/** 单个执行者的健康结论。 */
export interface AgentHealthItem extends AgentScanItem {
  readonly state: AgentHealthState;
  readonly healthy: boolean;
  readonly detail: string;
  readonly hints?: readonly string[];
  readonly checkedAt: string;
}

/** 健康巡检结果。 */
export interface AgentHealthResult {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly items: readonly AgentHealthItem[];
}

/** 一次真实调用的结果。 */
export interface AgentInvokeResult {
  readonly schemaVersion: 1;
  readonly invokedAt: string;
  readonly id: string;
  readonly name: string;
  /** 调用是否成功；业务失败也用 false 表达，不抛异常。 */
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly text: string;
  readonly error?: string;
  /** 失败时的可能原因。 */
  readonly hints?: readonly string[];
}

/** 只读发现与健康巡检端口。 */
export interface AgentDiscoveryPort {
  scan(options?: { pathPrepend?: readonly string[] }): Promise<AgentScanResult>;
  health(options?: { pathPrepend?: readonly string[] }): Promise<AgentHealthResult>;
}

/** 真实调用端口（会消耗模型额度或产生外部副作用）。 */
export interface AgentInvocationPort {
  invoke(
    id: string,
    options?: {
      text?: string;
      timeoutMs?: number;
      pathPrepend?: readonly string[];
    },
  ): Promise<AgentInvokeResult>;
}

/** 同时提供发现/巡检与真实调用的完整工具端口。 */
export type AgentToolPort = AgentDiscoveryPort & AgentInvocationPort;
