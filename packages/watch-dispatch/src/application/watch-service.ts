import { dirname, isAbsolute, normalize, resolve } from "node:path";
import { WatchDispatchError } from "../domain/errors.js";
import {
  matchesWatchPattern,
  renderWatchPrompt,
  updateWatchSettings,
  validateWatchSettings,
  type UpdateWatchSettingsInput,
  type WatchRule,
  type WatchSettings,
} from "../domain/watch.js";
import {
  formatWatchNotification,
  isNotifiableWatchStatus,
  type WatchTriggerRecord,
} from "../domain/watch-record.js";
import type {
  WatchDispatcher,
  WatchDispatchResult,
  WatchNotifier,
} from "../ports/watch-dispatcher.js";
import type {
  WatchDirectoryEntry,
  WatchFileSystem,
} from "../ports/watch-file-system.js";
import type { WatchRecordStore } from "../ports/watch-record-store.js";
import type { WatchSettingsStore } from "../ports/watch-settings-store.js";
import type { WatchStateStore } from "../ports/watch-state-store.js";

/** 默认单规则并发处理文件上限，防止批量落盘触发 EMFILE 与派活风暴。 */
const DEFAULT_MAX_CONCURRENCY = 4;

/** 内存中保留的已处理指纹上限，与磁盘状态上限对齐。 */
const MAX_IN_MEMORY_PROCESSED = 5_000;

/** 自动派单的运行状态。 */
export interface WatchStatus {
  readonly settings: WatchSettings;
  /** 当前进程是否已经挂上目录监听。 */
  readonly running: boolean;
  /** 实际监听的目录；不可访问的规则不在这里。 */
  readonly activeDirectories: readonly string[];
}

/** 自动派单服务依赖。 */
export interface WatchServiceOptions {
  readonly settingsStore: WatchSettingsStore;
  readonly recordStore: WatchRecordStore;
  readonly stateStore: WatchStateStore;
  readonly fileSystem: WatchFileSystem;
  /** 必须走宿主的风险判定与能力路由。 */
  readonly dispatcher: WatchDispatcher;
  readonly notifier?: WatchNotifier;
  /** 相对目录的基准目录；未提供时使用当前进程目录。 */
  readonly baseDir?: string;
  /** 文件连续两次元数据不变才认为写完；默认 1000ms。 */
  readonly stabilityMs?: number;
  /** 稳定检测最多等待多少轮；默认 3 轮。 */
  readonly stabilityAttempts?: number;
  /** 目录事件后的防抖；默认 250ms。 */
  readonly scanDebounceMs?: number;
  /** 单次扫描并发处理候选文件的最大数量；默认 4。 */
  readonly maxConcurrency?: number;
  readonly now?: () => string;
  readonly generateId?: () => string;
  /** 等待实现；测试可以注入不真实等待的版本。 */
  readonly sleep?: (ms: number) => Promise<void>;
  /** 单条文件或目录错误的观测出口；不影响其它规则。 */
  readonly onError?: (error: unknown) => void;
}

/** 一条规则的运行时状态。 */
interface RuleRuntime {
  readonly rule: WatchRule;
  readonly directory: string;
  /** 记录已见过的文件名与最后一次元数据签名（size:mtimeMs），同名新文件可重新触发。 */
  readonly seen: Map<string, string>;
  active: boolean;
  unwatch?: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  scanning: boolean;
  rescan: boolean;
}

/** 一次候选文件的处理结果。 */
type CandidateOutcome = "handled" | "duplicate" | "unstable" | "vanished" | "stopped";

/**
 * 目录监听与自动派单服务。
 *
 * 只负责「发现新文件 → 等稳定 → 指纹去重 → 渲染模板 → 交给宿主派活 →
 * 记录结果并通知」。风险判定、能力路由、执行与验收全部由注入的
 * `WatchDispatcher` 完成，本服务不会绕过现有链路。
 */
export class WatchService {
  private readonly options: WatchServiceOptions;
  private readonly stabilityMs: number;
  private readonly stabilityAttempts: number;
  private readonly scanDebounceMs: number;
  private readonly maxConcurrency: number;
  private readonly now: () => string;
  private readonly generateId: () => string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onError: (error: unknown) => void;
  private runtimes: RuleRuntime[] = [];
  private processed = new Set<string>();
  private readonly pending = new Set<string>();
  private lifecycleChain: Promise<void> = Promise.resolve();
  private running = false;

  /** 创建自动派单服务；构造期校验数值配置，不读文件、不挂监听。 */
  constructor(options: WatchServiceOptions) {
    const stabilityMs = options.stabilityMs ?? 1_000;
    const stabilityAttempts = options.stabilityAttempts ?? 3;
    const scanDebounceMs = options.scanDebounceMs ?? 250;
    const maxConcurrency = options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;

    if (!Number.isFinite(stabilityMs) || stabilityMs < 0) {
      throw new WatchDispatchError("INVALID_CONFIG", "stabilityMs 必须是非负有限数字");
    }
    if (!Number.isInteger(stabilityAttempts) || stabilityAttempts < 1) {
      throw new WatchDispatchError("INVALID_CONFIG", "stabilityAttempts 必须是正整数");
    }
    if (!Number.isFinite(scanDebounceMs) || scanDebounceMs < 0) {
      throw new WatchDispatchError("INVALID_CONFIG", "scanDebounceMs 必须是非负有限数字");
    }
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new WatchDispatchError("INVALID_CONFIG", "maxConcurrency 必须是正整数");
    }

    this.options = options;
    this.stabilityMs = stabilityMs;
    this.stabilityAttempts = stabilityAttempts;
    this.scanDebounceMs = scanDebounceMs;
    this.maxConcurrency = maxConcurrency;
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateId =
      options.generateId ??
      (() =>
        `watch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
    this.sleep =
      options.sleep ??
      ((ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)));
    this.onError = options.onError ?? (() => undefined);
  }

  /** 读取设置与运行状态；设置损坏时如实报错。 */
  async status(): Promise<WatchStatus> {
    const settings = validateWatchSettings(await this.options.settingsStore.load());
    return {
      settings,
      running: this.running,
      activeDirectories: this.runtimes.map((runtime) => runtime.directory),
    };
  }

  /** 按持久化设置启动；串行化生命周期，避免并发挂出泄漏监听器。 */
  start(): Promise<WatchStatus> {
    return this.runLifecycle(() => this.startInternal());
  }

  /** 停止当前进程内的监听；不修改持久化设置，并阻止在途扫描复活定时器。 */
  stop(): Promise<void> {
    return this.runLifecycle(async () => {
      await this.stopWatchers();
      this.running = false;
    });
  }

  /** 修改设置；在生命周期锁内保存并重启监听，避免并发丢失更新。 */
  configure(input: UpdateWatchSettingsInput): Promise<WatchStatus> {
    return this.runLifecycle(async () => {
      const current = await this.options.settingsStore.load();
      const settings = updateWatchSettings(current, input);
      await this.options.settingsStore.save(settings);
      return this.startInternal(settings);
    });
  }

  /** 立即扫描所有目录；供测试、手动刷新与低可靠文件系统的补偿使用。 */
  async refresh(): Promise<void> {
    if (!this.running) {
      return;
    }

    await Promise.all(this.runtimes.map((runtime) => this.scanRule(runtime)));
  }

  /** 读取最近触发记录。 */
  listRecords(limit = 50): Promise<readonly WatchTriggerRecord[]> {
    return this.options.recordStore.list(limit);
  }

  /** 串行化 start / stop / configure 生命周期操作。 */
  private runLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.lifecycleChain.then(operation, operation);
    this.lifecycleChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 启动内部实现；调用方已持有生命周期串行锁。 */
  private async startInternal(preloaded?: WatchSettings): Promise<WatchStatus> {
    const settings = validateWatchSettings(
      preloaded ?? (await this.options.settingsStore.load()),
    );
    await this.stopWatchers();

    if (!settings.enabled) {
      this.running = false;
      return {
        settings,
        running: false,
        activeDirectories: [],
      };
    }

    try {
      const state = await this.options.stateStore.load();
      this.processed = new Set(
        Object.keys(state.processed).slice(-MAX_IN_MEMORY_PROCESSED),
      );
    } catch (error) {
      // 去重状态损坏时明确报告；本次仍按空状态运行，避免整个监听不可用。
      this.onError(error);
      this.processed = new Set();
    }

    this.running = true;

    for (const rule of settings.rules) {
      if (rule.enabled) {
        await this.startRule(rule);
      }
    }

    return {
      settings,
      running: this.running,
      activeDirectories: this.runtimes.map((runtime) => runtime.directory),
    };
  }

  /** 启动一条规则的监听；失败只影响该规则。 */
  private async startRule(rule: WatchRule): Promise<void> {
    const directory = this.resolveDirectory(rule.directory);
    let entries: readonly WatchDirectoryEntry[];

    try {
      entries = await this.options.fileSystem.listFiles(directory);
    } catch (error) {
      this.onError(
        new Error(`无法读取监听目录 ${directory}：${messageOf(error)}`, {
          cause: error,
        }),
      );
      return;
    }

    const runtime: RuleRuntime = {
      rule,
      directory,
      seen: new Map(entries.map((entry) => [entry.name, entrySignature(entry)])),
      active: true,
      timer: undefined,
      scanning: false,
      rescan: false,
    };

    try {
      runtime.unwatch = await this.options.fileSystem.watch(
        directory,
        () => this.schedule(runtime),
        (error) => this.onError(error),
      );
    } catch (error) {
      // 文件系统不支持监听时仍保留规则；`refresh()` 可以继续扫描。
      this.onError(
        new Error(`无法监听目录 ${directory}：${messageOf(error)}`, {
          cause: error,
        }),
      );
    }

    this.runtimes.push(runtime);
  }

  /** 关闭全部目录监听与防抖计时器，并将所有旧 runtime 标记为非活跃。 */
  private async stopWatchers(): Promise<void> {
    for (const runtime of this.runtimes) {
      runtime.active = false;
      runtime.rescan = false;

      if (runtime.timer !== undefined) {
        clearTimeout(runtime.timer);
        runtime.timer = undefined;
      }

      try {
        runtime.unwatch?.();
      } catch (error) {
        this.onError(error);
      }
    }

    this.runtimes = [];
  }

  /** 防抖后扫描单条规则；已停止的 runtime 不允许再挂定时器。 */
  private schedule(runtime: RuleRuntime, delay = this.scanDebounceMs): void {
    if (!runtime.active || !this.running) {
      return;
    }

    if (runtime.timer !== undefined) {
      clearTimeout(runtime.timer);
    }

    const timer = setTimeout(() => {
      runtime.timer = undefined;
      if (!runtime.active || !this.running) {
        return;
      }
      void this.scanRule(runtime);
    }, delay);

    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }

    runtime.timer = timer;
  }

  /**
   * 扫描一条规则。
   *
   * 目录不可访问只影响这条规则；单个文件读取或哈希失败也只跳过该文件。
   */
  private async scanRule(runtime: RuleRuntime): Promise<void> {
    if (!runtime.active || !this.running) {
      return;
    }

    if (runtime.scanning) {
      runtime.rescan = true;
      return;
    }

    runtime.scanning = true;

    try {
      let entries: readonly WatchDirectoryEntry[];

      try {
        entries = await this.options.fileSystem.listFiles(runtime.directory);
      } catch (error) {
        this.onError(
          new Error(
            `无法读取监听目录 ${runtime.directory}：${messageOf(error)}`,
            { cause: error },
          ),
        );
        return;
      }

      if (!runtime.active || !this.running) {
        return;
      }

      // 清理已从目录中删除的旧文件名，允许后续同名新文件重新触发。
      const currentNames = new Set(entries.map((entry) => entry.name));
      for (const name of runtime.seen.keys()) {
        if (!currentNames.has(name)) {
          runtime.seen.delete(name);
        }
      }

      const candidates = entries.filter(
        (entry) =>
          matchesWatchPattern(entry.name, runtime.rule.pattern) &&
          runtime.seen.get(entry.name) !== entrySignature(entry) &&
          !this.pending.has(entry.path),
      );

      await runWithConcurrency(candidates, this.maxConcurrency, async (entry) => {
        if (!runtime.active || !this.running) {
          return;
        }

        this.pending.add(entry.path);

        try {
          const outcome = await this.processCandidate(runtime, entry);

          if (!runtime.active || !this.running || outcome === "stopped") {
            return;
          }

          if (outcome === "handled" || outcome === "duplicate") {
            runtime.seen.set(entry.name, entrySignature(entry));
          } else if (outcome === "unstable") {
            // 还在写：不记 seen，稍后重扫；新一轮事件也会触发。
            this.schedule(
              runtime,
              Math.max(this.stabilityMs, this.scanDebounceMs, 200),
            );
          }
        } catch (error) {
          // 损坏文件或单文件读取失败不拖垮整条规则；记当前签名防止同一版本刷屏。
          runtime.seen.set(entry.name, entrySignature(entry));
          this.onError(
            new Error(`处理文件 ${entry.path} 失败：${messageOf(error)}`, {
              cause: error,
            }),
          );
        } finally {
          this.pending.delete(entry.path);
        }
      });
    } finally {
      runtime.scanning = false;

      if (runtime.rescan && runtime.active && this.running) {
        runtime.rescan = false;
        void this.scanRule(runtime);
      } else {
        runtime.rescan = false;
      }
    }
  }

  /** 等待文件稳定、去重、渲染模板并交给宿主派活。 */
  private async processCandidate(
    runtime: RuleRuntime,
    initial: WatchDirectoryEntry,
  ): Promise<CandidateOutcome> {
    for (let attempt = 0; attempt < this.stabilityAttempts; attempt += 1) {
      if (!runtime.active || !this.running) {
        return "stopped";
      }

      const first = await this.options.fileSystem.stat(initial.path);

      if (first === null) {
        return "vanished";
      }

      if (this.stabilityMs > 0) {
        await this.sleep(this.stabilityMs);
      }

      if (!runtime.active || !this.running) {
        return "stopped";
      }

      const second = await this.options.fileSystem.stat(initial.path);

      if (second === null) {
        return "vanished";
      }

      if (first.size !== second.size || first.mtimeMs !== second.mtimeMs) {
        continue;
      }

      const fingerprint = await this.options.fileSystem.fingerprint(second.path);

      if (!runtime.active || !this.running) {
        return "stopped";
      }

      if (this.processed.has(fingerprint)) {
        return "duplicate";
      }

      // 先登记指纹再派活：即使派活失败也不会因为文件事件重复触发。
      this.rememberFingerprint(fingerprint);

      try {
        await this.options.stateStore.markProcessed(fingerprint, this.now());
      } catch (error) {
        this.onError(error);
      }

      const text = renderWatchPrompt(runtime.rule.promptTemplate, {
        fileName: second.name,
        filePath: second.path,
        fileDir: dirname(second.path),
        modifiedAt: second.modifiedAt,
      });
      const id = this.generateId();
      const at = this.now();
      const started: WatchTriggerRecord = {
        schemaVersion: 1,
        id,
        at,
        updatedAt: at,
        status: "triggered",
        ruleId: runtime.rule.id,
        ruleName: runtime.rule.name,
        directory: runtime.directory,
        fileName: second.name,
        filePath: second.path,
        fingerprint,
        taskText: text,
      };

      await this.appendRecord(started);

      let result: WatchDispatchResult;

      try {
        result = await this.options.dispatcher.dispatch({
          text,
          rule: runtime.rule,
          file: second,
          fingerprint,
        });
      } catch (error) {
        result = {
          status: "failed" as const,
          error: messageOf(error),
        };
      }

      const finished = withResult(started, result, this.now());
      await this.appendRecord(finished);

      if (isNotifiableWatchStatus(finished.status) && this.options.notifier) {
        try {
          await this.options.notifier.notify(formatWatchNotification(finished));
        } catch (error) {
          this.onError(error);
        }
      }

      return "handled";
    }

    return "unstable";
  }

  /** 记录内存指纹并按上限 FIFO 淘汰，防止长驻内存无限增长。 */
  private rememberFingerprint(fingerprint: string): void {
    this.processed.delete(fingerprint);
    this.processed.add(fingerprint);
    if (this.processed.size > MAX_IN_MEMORY_PROCESSED) {
      const oldest = this.processed.values().next().value;
      if (oldest !== undefined) {
        this.processed.delete(oldest);
      }
    }
  }

  /** 追加记录；记录写入失败时报告但继续派活。 */
  private async appendRecord(record: WatchTriggerRecord): Promise<void> {
    try {
      await this.options.recordStore.append(record);
    } catch (error) {
      this.onError(error);
    }
  }

  /** 把规则里的目录解析成实际监听路径。 */
  private resolveDirectory(directory: string): string {
    const baseDir = this.options.baseDir ?? process.cwd();
    return isAbsolute(directory)
      ? normalize(directory)
      : resolve(baseDir, directory);
  }
}

/** 文件元数据签名：大小与修改时间任一变化都视为新版本。 */
function entrySignature(entry: WatchDirectoryEntry): string {
  return `${entry.size}:${entry.mtimeMs}`;
}

/** 以固定并发上限顺序消费列表。 */
async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const current = items[cursor]!;
        cursor += 1;
        await worker(current);
      }
    },
  );
  await Promise.all(runners);
}

/** 把派活结果合并进触发记录；只写入实际存在的字段。 */
function withResult(
  record: WatchTriggerRecord,
  result: {
    readonly status: WatchTriggerRecord["status"];
    readonly dispatchId?: string;
    readonly agentId?: string;
    readonly agentName?: string;
    readonly capability?: string;
    readonly capabilityLabel?: string;
    readonly message?: string;
    readonly error?: string;
  },
  updatedAt: string,
): WatchTriggerRecord {
  return {
    ...record,
    status: result.status,
    updatedAt,
    ...(result.dispatchId === undefined ? {} : { dispatchId: result.dispatchId }),
    ...(result.agentId === undefined ? {} : { agentId: result.agentId }),
    ...(result.agentName === undefined ? {} : { agentName: result.agentName }),
    ...(result.capability === undefined
      ? {}
      : { capability: result.capability }),
    ...(result.capabilityLabel === undefined
      ? {}
      : { capabilityLabel: result.capabilityLabel }),
    ...(result.message === undefined ? {} : { message: result.message }),
    ...(result.error === undefined ? {} : { error: result.error }),
  };
}

/** 提取错误文本。 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
