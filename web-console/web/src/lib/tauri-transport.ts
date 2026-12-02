import type {
  CollectorStatus,
  InsightReport,
  Memory,
  ProviderConfigView,
  RunLogEvent,
  RunLogFilter,
  RuntimeState,
  Session,
  SoftwareScanOptions,
  SoftwareScanResult,
  StewardRecord,
  Task,
} from "./types";

/**
 * 值班台的只读查询面。
 *
 * 值班台只展示数据：这里只声明读取任务记录、采集状态、分析结果、运行日志、
 * 记忆和会话的方法。写入方法不进入 WebView——Tauri 壳与 Kotana 接口层
 * 两侧都有同一份白名单，写请求会直接被拒绝。
 */

/** Tauri invoke 的最小类型，避免 UI 直接依赖 Tauri 包。 */
export type TauriInvoke = <T>(
  command: string,
  args?: Readonly<Record<string, unknown>>,
) => Promise<T>;

/** Kotana 侧返回的 UI 元数据。 */
export interface TauriRuntimeMetadata {
  readonly provider: ProviderConfigView;
}

/** 只读 Transport 的完整方法面。 */
export interface ReadOnlyRuntimeTransport {
  hydrate(): Promise<TauriRuntimeMetadata>;
  getProviderConfig(): ProviderConfigView;
  getState(): Promise<RuntimeState>;
  listSessions(): Promise<readonly Session[]>;
  getSession(sessionId: string): Promise<Session | null>;
  listTasks(): Promise<readonly Task[]>;
  getTask(taskId: string): Promise<Task>;
  listMemories(): Promise<readonly Memory[]>;
  searchMemories(query: string): Promise<readonly Memory[]>;
  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]>;
  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]>;
  getInsightDaily(dateMs?: number): Promise<InsightReport>;
  getInsightRange(from: number, to: number): Promise<InsightReport>;
  getCollectorStatus(): Promise<CollectorStatus>;
  /** 读取 Kotana 缓存的上一次软件扫描结果；从未扫描时为 null。 */
  listSoftware(): Promise<SoftwareScanResult | null>;
  /** 触发一次软件扫描，并缓存结果。 */
  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult>;
}

/** Tauri Transport 配置。 */
export interface TauriTransportOptions {
  /** Tauri 的 invoke 实现。 */
  readonly invoke: TauriInvoke;
  /** 首屏元数据；通常由 hydrate() 读取。 */
  readonly metadata?: Partial<TauriRuntimeMetadata>;
}

/**
 * 通过 Tauri IPC 读取 Kotana 数据的 Transport。
 *
 * WebView 不直接读文件，也不直接调工具：每个请求都是 `{method, payload}`
 * 交给 Tauri 壳，壳校验白名单后通过 stdin/stdout 转给启动它的 Kotana 进程。
 */
export class TauriReadOnlyTransport implements ReadOnlyRuntimeTransport {
  /** Tauri invoke 实现。 */
  private readonly invoke: TauriInvoke;
  /** 当前首屏元数据缓存。 */
  private metadata: TauriRuntimeMetadata;

  /** 创建只读 Transport。 */
  constructor(options: TauriTransportOptions) {
    this.invoke = options.invoke;
    this.metadata = {
      provider: options.metadata?.provider ?? emptyProviderConfig(),
    };
  }

  /** 从 Kotana 读取 Provider 的脱敏视图。 */
  async hydrate(): Promise<TauriRuntimeMetadata> {
    const metadata = await this.invoke<TauriRuntimeMetadata>("kotana_request", {
      method: "metadata.get",
      payload: null,
    });
    this.metadata = metadata;
    return metadata;
  }

  getProviderConfig(): ProviderConfigView {
    return this.metadata.provider;
  }

  getState(): Promise<RuntimeState> {
    return this.request("state.get", null);
  }

  listSessions(): Promise<readonly Session[]> {
    return this.request("session.list", null);
  }

  getSession(sessionId: string): Promise<Session | null> {
    return this.request("session.get", { sessionId });
  }

  listTasks(): Promise<readonly Task[]> {
    return this.request("task.list", null);
  }

  getTask(taskId: string): Promise<Task> {
    return this.request("task.get", { taskId });
  }

  listMemories(): Promise<readonly Memory[]> {
    return this.request("memory.list", null);
  }

  searchMemories(query: string): Promise<readonly Memory[]> {
    return this.request("memory.search", { query, options: null });
  }

  queryLogs(filter?: RunLogFilter): Promise<readonly RunLogEvent[]> {
    return this.request("logs.query", filter ?? null);
  }

  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]> {
    return this.request("steward.history", limit === undefined ? null : { limit });
  }

  /** 读取某一天的分析报告；不传日期时读今天。 */
  getInsightDaily(dateMs?: number): Promise<InsightReport> {
    if (dateMs === undefined) {
      return this.request("insight.daily", null);
    }
    return this.request("insight.daily", { date: formatLocalDate(dateMs) });
  }

  /** 读取任意区间的分析报告。 */
  getInsightRange(from: number, to: number): Promise<InsightReport> {
    return this.request("insight.range", {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
    });
  }

  getCollectorStatus(): Promise<CollectorStatus> {
    return this.request("collector.status", null);
  }

  listSoftware(): Promise<SoftwareScanResult | null> {
    return this.request("software.list", null);
  }

  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult> {
    return this.request("software.scan", options ?? {});
  }

  /** 发送普通请求并统一解包 Tauri 侧错误。 */
  private request<T>(method: string, payload: unknown = {}): Promise<T> {
    return this.invoke<T>("kotana_request", { method, payload });
  }
}

/** 把本地时间戳格式化成 `YYYY-MM-DD`。 */
function formatLocalDate(ms: number): string {
  const date = new Date(ms);
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 创建尚未 hydrate 前使用的脱敏 Provider 视图。 */
function emptyProviderConfig(): ProviderConfigView {
  return {
    provider: "unknown",
    model: null,
    baseUrl: null,
    timeoutMs: 0,
    hasApiKey: false,
    maxRetries: 0,
    rateLimitMaxRequests: 0,
    rateLimitWindowMs: 0,
  };
}
