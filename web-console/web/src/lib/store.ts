import { useSyncExternalStore } from "react";
import type {
  CollectorStatus,
  InsightReport,
  Memory,
  ProviderConfigView,
  RunLogEvent,
  Session,
  SoftwareScanResult,
  StewardRecord,
  Task,
} from "./types";
import type { RuntimeBridge } from "./runtime";

/** 值班台一次加载的全部只读数据。 */
export interface KotanaSnapshot {
  /** 首轮加载是否完成。 */
  readonly ready: boolean;
  /** Provider 的脱敏视图；null 表示未连接。 */
  readonly provider: ProviderConfigView | null;
  readonly tasks: readonly Task[];
  /** 运行日志，最新在前。 */
  readonly logs: readonly RunLogEvent[];
  readonly steward: readonly StewardRecord[];
  readonly insight: InsightReport | null;
  readonly collector: CollectorStatus | null;
  readonly software: SoftwareScanResult | null;
  /** 软件扫描是否正在进行。 */
  readonly softwareScanning: boolean;
  readonly sessions: readonly Session[];
  readonly memories: readonly Memory[];
  readonly refreshing: boolean;
  readonly refreshedAt: string | null;
  /** Kotana 连接等致命信息。 */
  readonly error: string | null;
  /** 单项数据读取失败的非致命提示。 */
  readonly warnings: readonly string[];
}

/** 日志界面最多保留的条数，避免一次渲染整个日志文件。 */
const MAX_LOG_ROWS = 500;

/** 只读数据 store：订阅生命周期事件，读取 Runtime 快照。 */
export class KotanaStore {
  private snapshot: KotanaSnapshot = {
    ready: false,
    provider: null,
    tasks: [],
    logs: [],
    steward: [],
    insight: null,
    collector: null,
    software: null,
    softwareScanning: false,
    sessions: [],
    memories: [],
    refreshing: false,
    refreshedAt: null,
    error: null,
    warnings: [],
  };
  private readonly listeners = new Set<() => void>();
  private started = false;
  private refreshing = false;
  private softwareLoading = false;

  constructor(private readonly bridge: RuntimeBridge) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): KotanaSnapshot => this.snapshot;

  private set(patch: Partial<KotanaSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 首次挂载：读一次全部只读数据。 */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;

    await this.refreshAll();
    this.set({ ready: true });
  }

  /** 重新读取全部只读数据；软件扫描在后台单独进行。 */
  async refreshAll(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.set({ refreshing: true });
    const warnings: string[] = [];

    const [meta, tasks, logs, steward, insight, collector, sessions, memories] =
      await Promise.all([
        load("运行状态", () => this.bridge.hydrate(), warnings),
        load("任务列表", () => this.bridge.listTasks(), warnings),
        load("运行日志", () => this.bridge.queryLogs(), warnings),
        load("派发记录", () => this.bridge.getStewardHistory(40), warnings),
        load("今日采集", () => this.bridge.getInsightDaily(), warnings),
        load("采集器状态", () => this.bridge.getCollectorStatus(), warnings),
        load("会话列表", () => this.bridge.listSessions(), warnings),
        load("长期记忆", () => this.bridge.listMemories(), warnings),
      ]);

    this.set({
      ...(meta === undefined ? {} : { provider: meta.provider }),
      ...(tasks === undefined ? {} : { tasks }),
      ...(logs === undefined ? {} : { logs: sortLogs(logs) }),
      ...(steward === undefined ? {} : { steward }),
      ...(insight === undefined ? {} : { insight }),
      ...(collector === undefined ? {} : { collector }),
      ...(sessions === undefined ? {} : { sessions }),
      ...(memories === undefined ? {} : { memories: sortMemories(memories) }),
      refreshedAt: new Date().toISOString(),
      warnings,
    });

    this.refreshing = false;
    this.set({ refreshing: false });
    void this.loadSoftware(false);
  }

  /** 触发一次新的软件扫描。 */
  async scanSoftware(): Promise<void> {
    await this.loadSoftware(true);
  }

  /** 按本地确定性规则搜索记忆；结果不写回快照，避免覆盖列表。 */
  async searchMemories(query: string): Promise<readonly Memory[]> {
    return this.bridge.searchMemories(query);
  }

  /** 读取宿主缓存的扫描结果；没有缓存或强制刷新时真正扫描一次。 */
  private async loadSoftware(force: boolean): Promise<void> {
    if (this.softwareLoading) return;
    this.softwareLoading = true;
    this.set({ softwareScanning: true });

    try {
      let result = force ? null : await this.bridge.listSoftware();
      if (result === null) {
        // 首次扫描带上不可调用条目，界面需要展示“已安装但不能派活”的软件。
        result = await this.bridge.scanSoftware({ includeUncallable: true });
      }
      this.set({ software: result });
    } catch (error) {
      this.addWarning(`软件扫描：${describeError(error)}`);
    } finally {
      this.softwareLoading = false;
      this.set({ softwareScanning: false });
    }
  }

  /** 追加一条非致命提示，重复内容只保留一条。 */
  private addWarning(message: string): void {
    if (this.snapshot.warnings.includes(message)) return;
    this.set({ warnings: [...this.snapshot.warnings, message] });
  }
}

/** 订阅 store 的 React hook。 */
export function useKotanaSnapshot(store: KotanaStore): KotanaSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

/** 读取单项数据；失败时记录提示并返回 undefined，保留上一次的数据。 */
async function load<T>(
  label: string,
  run: () => Promise<T>,
  warnings: string[],
): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    warnings.push(`${label}：${describeError(error)}`);
    return undefined;
  }
}

/** 日志按时间倒序，只保留最近若干条。 */
function sortLogs(logs: readonly RunLogEvent[]): readonly RunLogEvent[] {
  return [...logs]
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .slice(0, MAX_LOG_ROWS);
}

/** 记忆按最近更新时间倒序。 */
function sortMemories(memories: readonly Memory[]): readonly Memory[] {
  return [...memories].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt),
  );
}

/** 把异常转成可以展示的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "发生了未知错误。";
}
