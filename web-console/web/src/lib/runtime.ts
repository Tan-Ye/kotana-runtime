import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type {
  CollectorStatus,
  InsightReport,
  Memory,
  RunLogEvent,
  Session,
  SoftwareScanOptions,
  SoftwareScanResult,
  StewardRecord,
  Task,
} from "./types";
import {
  TauriReadOnlyTransport,
  type TauriInvoke,
  type TauriRuntimeMetadata,
} from "./tauri-transport";

/**
 * 值班台与 Tauri 转发壳之间的最小连接面。
 *
 * 所有查询都通过只读 Transport；web 不直接读文件，也不发起任何写入。
 */
export interface RuntimeBridge {
  /** 读取 Provider 的脱敏视图。 */
  hydrate(): Promise<TauriRuntimeMetadata>;
  /** 读取任务列表。 */
  listTasks(): Promise<readonly Task[]>;
  /** 读取运行日志。 */
  queryLogs(): Promise<readonly RunLogEvent[]>;
  /** 读取最近的派发记录。 */
  getStewardHistory(limit?: number): Promise<readonly StewardRecord[]>;
  /** 读取今天的采集分析。 */
  getInsightDaily(): Promise<InsightReport>;
  /** 读取采集器状态。 */
  getCollectorStatus(): Promise<CollectorStatus>;
  /** 读取会话列表（含消息）。 */
  listSessions(): Promise<readonly Session[]>;
  /** 读取长期记忆。 */
  listMemories(): Promise<readonly Memory[]>;
  /** 按本地确定性规则搜索记忆。 */
  searchMemories(query: string): Promise<readonly Memory[]>;
  /** 读取 Kotana 缓存的软件扫描结果；从未扫描时为 null。 */
  listSoftware(): Promise<SoftwareScanResult | null>;
  /** 触发一次软件扫描。 */
  scanSoftware(options?: SoftwareScanOptions): Promise<SoftwareScanResult>;
}

/** 创建基于 Tauri IPC 的只读连接。 */
export function createRuntimeBridge(): RuntimeBridge {
  const invoke: TauriInvoke = (command, args) =>
    tauriInvoke(command, args as Record<string, unknown> | undefined);
  const transport = new TauriReadOnlyTransport({ invoke });

  return {
    hydrate: () => transport.hydrate(),
    listTasks: () => transport.listTasks(),
    queryLogs: () => transport.queryLogs(),
    getStewardHistory: (limit) => transport.getStewardHistory(limit),
    getInsightDaily: () => transport.getInsightDaily(),
    getCollectorStatus: () => transport.getCollectorStatus(),
    listSessions: () => transport.listSessions(),
    listMemories: () => transport.listMemories(),
    searchMemories: (query) => transport.searchMemories(query),
    listSoftware: () => transport.listSoftware(),
    scanSoftware: (options) => transport.scanSoftware(options),
  };
}
