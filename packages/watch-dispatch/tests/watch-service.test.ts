import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WATCH_SETTINGS,
  renderWatchPrompt,
  updateWatchSettings,
  type WatchRule,
  type WatchSettings,
} from "../src/domain/watch.js";
import type {
  WatchDispatchInput,
  WatchDispatchResult,
} from "../src/ports/watch-dispatcher.js";
import type {
  WatchDirectoryEntry,
  WatchFileSystem,
} from "../src/ports/watch-file-system.js";
import type { WatchRecordStore } from "../src/ports/watch-record-store.js";
import type { WatchSettingsStore } from "../src/ports/watch-settings-store.js";
import type {
  WatchState,
  WatchStateStore,
} from "../src/ports/watch-state-store.js";
import type { WatchTriggerRecord } from "../src/domain/watch-record.js";
import { WatchService } from "../src/application/watch-service.js";

/** 一条内存里的测试文件。 */
interface FakeFile {
  readonly dir: string;
  readonly name: string;
  readonly content: string;
  stable: boolean;
  ticks: number;
}

/** 可控制稳定性与故障的假文件系统。 */
class FakeFileSystem implements WatchFileSystem {
  readonly files = new Map<string, FakeFile>();
  readonly badDirectories = new Set<string>();
  readonly failingFingerprints = new Set<string>();

  addFile(dir: string, name: string, content: string, stable = true): string {
    const path = join(dir, name);
    this.files.set(path, { dir, name, content, stable, ticks: 0 });
    return path;
  }

  async listFiles(directory: string): Promise<readonly WatchDirectoryEntry[]> {
    if (this.badDirectories.has(directory)) {
      throw new Error("目录不可访问");
    }

    return [...this.files.values()]
      .filter((file) => file.dir === directory)
      .map((file) => this.entryOf(file));
  }

  async stat(filePath: string): Promise<WatchDirectoryEntry | null> {
    const file = this.files.get(filePath);

    if (file === undefined) {
      return null;
    }

    if (!file.stable) {
      file.ticks += 1;
      return {
        ...this.entryOf(file),
        size: file.ticks,
        mtimeMs: file.ticks,
      };
    }

    return this.entryOf(file);
  }

  async fingerprint(filePath: string): Promise<string> {
    if (this.failingFingerprints.has(filePath)) {
      throw new Error("文件损坏");
    }

    const file = this.files.get(filePath);

    if (file === undefined) {
      throw new Error("文件不存在");
    }

    return createHash("sha256").update(file.content).digest("hex");
  }

  async watch(): Promise<() => void> {
    return () => undefined;
  }

  private entryOf(file: FakeFile): WatchDirectoryEntry {
    return {
      name: file.name,
      path: join(file.dir, file.name),
      size: file.content.length,
      mtimeMs: 1_000,
      modifiedAt: "2026-12-09T00:00:00.000Z",
    };
  }
}

/** 内存设置存储。 */
class MemorySettingsStore implements WatchSettingsStore {
  settings: WatchSettings;

  constructor(settings: WatchSettings = DEFAULT_WATCH_SETTINGS) {
    this.settings = settings;
  }

  async load(): Promise<WatchSettings> {
    return this.settings;
  }

  async save(settings: WatchSettings): Promise<void> {
    this.settings = settings;
  }
}

/** 内存去重状态。 */
class MemoryStateStore implements WatchStateStore {
  readonly processed = new Map<string, string>();

  async load(): Promise<WatchState> {
    return { schemaVersion: 1, processed: Object.fromEntries(this.processed) };
  }

  async markProcessed(fingerprint: string, at: string): Promise<void> {
    this.processed.set(fingerprint, at);
  }
}

/** 内存触发记录。 */
class MemoryRecordStore implements WatchRecordStore {
  readonly records: WatchTriggerRecord[] = [];

  async append(record: WatchTriggerRecord): Promise<void> {
    this.records.push(record);
  }

  async list(limit = 50): Promise<readonly WatchTriggerRecord[]> {
    const merged = new Map<string, WatchTriggerRecord>();

    for (const record of this.records) {
      merged.set(record.id, record);
    }

    return [...merged.values()]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, limit);
  }

  /** 最后一次写入的终态记录。 */
  last(): WatchTriggerRecord {
    const record = this.records.at(-1);

    if (record === undefined) {
      throw new Error("还没有记录");
    }

    return record;
  }
}

/** 默认规则。 */
function rule(directory: string, overrides: Partial<WatchRule> = {}): WatchRule {
  return {
    id: "rule-1",
    name: "会议记录整理",
    directory,
    pattern: "*",
    promptTemplate: "整理 {{fileName}}（{{filePath}}）",
    enabled: true,
    ...overrides,
  };
}

/** 组装一个只等一次扫描的服务。 */
function createService(options: {
  readonly fs: FakeFileSystem;
  readonly settings: WatchSettings;
  readonly dispatch: (input: WatchDispatchInput) => Promise<WatchDispatchResult>;
  readonly onError?: (error: unknown) => void;
}): {
  readonly service: WatchService;
  readonly state: MemoryStateStore;
  readonly records: MemoryRecordStore;
  readonly notified: string[];
} {
  const state = new MemoryStateStore();
  const records = new MemoryRecordStore();
  const notified: string[] = [];
  const service = new WatchService({
    settingsStore: new MemorySettingsStore(options.settings),
    recordStore: records,
    stateStore: state,
    fileSystem: options.fs,
    dispatcher: { dispatch: options.dispatch },
    notifier: {
      notify: async (text) => {
        notified.push(text);
      },
    },
    stabilityMs: 0,
    stabilityAttempts: 1,
    scanDebounceMs: 0,
    sleep: async () => undefined,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });

  return { service, state, records, notified };
}

describe("WatchService 触发与去重", () => {
  it("新增文件触发一次，模板引用文件名与路径", async () => {
    const directory = join(process.cwd(), "watch-a");
    const fs = new FakeFileSystem();
    fs.addFile(directory, "old.txt", "old");
    const inputs: WatchDispatchInput[] = [];
    const { service, records, notified } = createService({
      fs,
      settings: { enabled: true, rules: [rule(directory)] },
      dispatch: async (input) => {
        inputs.push(input);
        return { status: "completed", dispatchId: "dispatch-1", agentName: "dsh" };
      },
    });

    await service.start();
    await service.refresh();
    expect(inputs).toHaveLength(0);

    fs.addFile(directory, "周会.md", "# 周会");
    await service.refresh();

    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.text).toContain("周会.md");
    expect(inputs[0]?.text).toContain(join(directory, "周会.md"));
    expect(records.last().status).toBe("completed");
    expect(records.last().dispatchId).toBe("dispatch-1");
    expect(records.last().agentName).toBe("dsh");
    expect(notified).toHaveLength(1);
    expect(notified[0]).toContain("自动派单完成");
  });

  it("同一内容换文件名复制不会重复派活", async () => {
    const directory = join(process.cwd(), "watch-a");
    const fs = new FakeFileSystem();
    const inputs: WatchDispatchInput[] = [];
    const { service, state } = createService({
      fs,
      settings: { enabled: true, rules: [rule(directory)] },
      dispatch: async (input) => {
        inputs.push(input);
        return { status: "completed" };
      },
    });

    await service.start();
    fs.addFile(directory, "a.txt", "相同内容");
    await service.refresh();
    expect(inputs).toHaveLength(1);
    expect(state.processed.size).toBe(1);

    fs.addFile(directory, "b.txt", "相同内容");
    await service.refresh();
    expect(inputs).toHaveLength(1);
  });

  it("文件仍在写入时不派，稳定后才触发", async () => {
    const directory = join(process.cwd(), "watch-a");
    const fs = new FakeFileSystem();
    const inputs: WatchDispatchInput[] = [];
    const { service } = createService({
      fs,
      settings: { enabled: true, rules: [rule(directory)] },
      dispatch: async (input) => {
        inputs.push(input);
        return { status: "completed" };
      },
    });

    await service.start();
    fs.addFile(directory, "writing.txt", "正在写入", false);
    await service.refresh();
    expect(inputs).toHaveLength(0);

    const file = fs.files.get(join(directory, "writing.txt"));
    expect(file).toBeDefined();
    file!.stable = true;
    await service.refresh();
    expect(inputs).toHaveLength(1);
  });

  it("高风险阻断会落记录并通知用户", async () => {
    const directory = join(process.cwd(), "watch-a");
    const fs = new FakeFileSystem();
    const { service, records, notified } = createService({
      fs,
      settings: {
        enabled: true,
        rules: [rule(directory, { promptTemplate: "删除 {{fileName}}" })],
      },
      dispatch: async () => ({
        status: "blocked",
        error: "命中风险策略：删除文件",
      }),
    });

    await service.start();
    fs.addFile(directory, "report.txt", "x");
    await service.refresh();

    expect(records.last().status).toBe("blocked");
    expect(records.last().error).toContain("风险策略");
    expect(notified).toHaveLength(1);
    expect(notified[0]).toContain("自动派单已阻断");
  });

  it("没有可用执行者时明确拒绝并通知", async () => {
    const directory = join(process.cwd(), "watch-a");
    const fs = new FakeFileSystem();
    const { service, records, notified } = createService({
      fs,
      settings: { enabled: true, rules: [rule(directory)] },
      dispatch: async () => ({
        status: "rejected",
        dispatchId: "dispatch-2",
        error: "没有执行者具备文档处理能力",
      }),
    });

    await service.start();
    fs.addFile(directory, "notes.txt", "x");
    await service.refresh();

    expect(records.last().status).toBe("rejected");
    expect(records.last().dispatchId).toBe("dispatch-2");
    expect(notified[0]).toContain("自动派单被拒绝");
    expect(notified[0]).toContain("没有执行者");
  });
});

describe("WatchService 容错", () => {
  it("一条规则目录不可访问不影响其它规则", async () => {
    const badDirectory = join(process.cwd(), "watch-bad");
    const goodDirectory = join(process.cwd(), "watch-good");
    const fs = new FakeFileSystem();
    fs.badDirectories.add(badDirectory);
    const inputs: WatchDispatchInput[] = [];
    const errors: string[] = [];
    const { service } = createService({
      fs,
      settings: {
        enabled: true,
        rules: [
          rule(badDirectory, { id: "bad", name: "坏目录" }),
          rule(goodDirectory, { id: "good", name: "好目录" }),
        ],
      },
      dispatch: async (input) => {
        inputs.push(input);
        return { status: "completed" };
      },
      onError: (error) => {
        errors.push(error instanceof Error ? error.message : String(error));
      },
    });

    await service.start();
    fs.addFile(goodDirectory, "ok.txt", "ok");
    await service.refresh();

    expect(inputs).toHaveLength(1);
    expect(errors.some((message) => message.includes("无法读取监听目录"))).toBe(
      true,
    );
  });

  it("单个损坏文件不影响同一规则里的其它文件", async () => {
    const directory = join(process.cwd(), "watch-c");
    const fs = new FakeFileSystem();
    const inputs: WatchDispatchInput[] = [];
    const errors: string[] = [];
    const { service } = createService({
      fs,
      settings: { enabled: true, rules: [rule(directory)] },
      dispatch: async (input) => {
        inputs.push(input);
        return { status: "completed" };
      },
      onError: (error) => {
        errors.push(error instanceof Error ? error.message : String(error));
      },
    });

    await service.start();
    fs.addFile(directory, "broken.txt", "坏文件");
    fs.addFile(directory, "good.txt", "好文件");
    fs.failingFingerprints.add(join(directory, "broken.txt"));
    await service.refresh();

    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.file.name).toBe("good.txt");
    expect(errors.some((message) => message.includes("broken.txt"))).toBe(true);
  });
});

describe("规则模型", () => {
  it("默认关闭，显式开启后才生效", () => {
    expect(DEFAULT_WATCH_SETTINGS.enabled).toBe(false);

    const enabled = updateWatchSettings(DEFAULT_WATCH_SETTINGS, {
      enabled: true,
      rules: [
        {
          name: "会议记录",
          directory: "D:\\meetings",
          promptTemplate: "整理 {{fileName}}",
        },
      ],
    });

    expect(enabled.enabled).toBe(true);
    expect(enabled.rules[0]?.pattern).toBe("*");
    expect(enabled.rules[0]?.enabled).toBe(true);
  });

  it("模板渲染文件名、路径与目录", () => {
    const text = renderWatchPrompt(
      "整理 {{ fileName }}，位于 {{fileDir}}，完整路径 {{filePath}}，时间 {{modifiedAt}}；保留 {{unknown}}",
      {
        fileName: "周会.md",
        filePath: "D:\\meetings\\周会.md",
        fileDir: "D:\\meetings",
        modifiedAt: "2026-12-09T00:00:00.000Z",
      },
    );

    expect(text).toContain("整理 周会.md");
    expect(text).toContain("D:\\meetings");
    expect(text).toContain("2026-12-09T00:00:00.000Z");
    expect(text).toContain("{{unknown}}");
  });
});
