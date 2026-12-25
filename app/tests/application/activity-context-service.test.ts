import { describe, expect, it } from "vitest";
import { MemoryService, MemoryWriter, type Memory } from "persistent-memory";
import { ActivityContextService } from "../../src/application/activity-context-service.js";
import type {
  InsightReport,
  InsightSource,
} from "../../src/ports/insight-source.js";
import type { MemoryStore } from "persistent-memory";

/** 内存记忆存储。 */
class InMemoryMemoryStore implements MemoryStore {
  readonly memories = new Map<string, Memory>();

  async create(memory: Memory): Promise<void> {
    this.memories.set(memory.id, memory);
  }

  async get(memoryId: string): Promise<Memory | null> {
    return this.memories.get(memoryId) ?? null;
  }

  async save(memory: Memory): Promise<void> {
    this.memories.set(memory.id, memory);
  }

  async list(options?: {
    readonly status?: "active" | "archived";
  }): Promise<readonly Memory[]> {
    return [...this.memories.values()].filter(
      (memory) => options?.status === undefined || memory.status === options.status,
    );
  }

  async delete(memoryId: string): Promise<boolean> {
    return this.memories.delete(memoryId);
  }

  async search(): Promise<readonly Memory[]> {
    return [...this.memories.values()];
  }
}

/** 固定报告的假分析源。 */
class FakeInsightSource implements InsightSource {
  dailyCalls = 0;
  fail = false;

  async daily(): Promise<InsightReport> {
    this.dailyCalls += 1;
    if (this.fail) throw new Error("butler 不可用");
    return createReport();
  }

  async range(): Promise<InsightReport> {
    return createReport();
  }
}

/** 一份包含主要字段的日报。 */
function createReport(): InsightReport {
  return {
    from: 0,
    to: 1,
    analysis: {
      from: 0,
      to: 1,
      spanMs: 8 * 60 * 60_000,
      activeMs: 90 * 60_000,
      idleMs: 0,
      unrecordedMs: 0,
      switches: 42,
      clickCount: 100,
      apps: [
        { name: "VS Code", apps: ["Code.exe"], category: "开发", ms: 60 * 60_000 },
        { name: "Chrome", apps: ["chrome.exe"], category: "浏览", ms: 20 * 60_000 },
      ],
      categories: [
        { category: "开发", ms: 60 * 60_000 },
        { category: "浏览", ms: 20 * 60_000 },
      ],
      searches: [{ engine: "bing", query: "typescript 泛型" }],
      gaps: [],
    },
    text: "原始 markdown 报告",
  };
}

/** 组装活动上下文服务。 */
function createService(
  options: {
    readonly now?: () => number;
    readonly memoryTtlDays?: number;
    readonly archiveExpiredIntervalMs?: number;
  } = {},
) {
  const store = new InMemoryMemoryStore();
  const nowMs = options.now ?? (() => Date.parse("2026-12-08T10:00:00.000Z"));
  const memoryService = new MemoryService({
    memoryStore: store,
    now: () => new Date(nowMs()).toISOString(),
  });
  const writer = new MemoryWriter({
    memoryService,
    now: () => new Date(nowMs()).toISOString(),
  });
  const insightSource = new FakeInsightSource();
  const errors: unknown[] = [];
  const service = new ActivityContextService({
    insightSource,
    memoryWriter: writer,
    memoryService,
    now: nowMs,
    ...(options.memoryTtlDays === undefined
      ? {}
      : { memoryTtlDays: options.memoryTtlDays }),
    ...(options.archiveExpiredIntervalMs === undefined
      ? {}
      : { archiveExpiredIntervalMs: options.archiveExpiredIntervalMs }),
    onError: (error) => errors.push(error),
  });
  return { service, insightSource, memoryService, errors };
}

describe("ActivityContextService", () => {
  it("把分析结果压成可进入系统提示的短摘要", async () => {
    const { service } = createService();

    const digest = await service.getDigest();

    expect(digest).toContain("活跃约 90 分钟");
    expect(digest).toContain("切换 42 次");
    expect(digest).toContain("VS Code");
    expect(digest).toContain("typescript 泛型");
    expect(digest).not.toContain("原始 markdown 报告");
  });

  it("同一刷新周期内不重复启动分析工具", async () => {
    const { service, insightSource } = createService();

    await service.getDigest();
    await service.getDigest();

    expect(insightSource.dailyCalls).toBe(1);
  });

  it("分析失败时返回 undefined 并冷却，不影响聊天", async () => {
    const { service, insightSource, errors } = createService();
    insightSource.fail = true;

    await expect(service.getDigest()).resolves.toBeUndefined();
    await expect(service.getDigest()).resolves.toBeUndefined();
    expect(insightSource.dailyCalls).toBe(1);
    expect(errors).toHaveLength(1);
  });

  it("按天写入带主题键与过期时间的采集记忆，重复同步不会追加", async () => {
    const { service, memoryService } = createService();

    await service.syncDailyMemory();
    await service.syncDailyMemory();

    const memories = await memoryService.list();
    expect(memories).toHaveLength(1);
    expect(memories[0]).toMatchObject({
      type: "event",
      source: "collector",
      sessionKind: "companion",
      topicKey: "activity:2026-12-08",
      expiresAt: "2027-01-07T10:00:00.000Z",
      metadata: { key: "activity:2026-12-08" },
    });
    expect(memories[0]?.content).toContain("本机活动");
  });

  it("memoryTtlDays 为 0 时不写入 expiresAt", async () => {
    const { service, memoryService } = createService({ memoryTtlDays: 0 });

    await service.syncDailyMemory();

    const [memory] = await memoryService.list();
    expect(memory?.expiresAt).toBeUndefined();
  });

  it("按间隔定期归档过期记忆，未到间隔不重复扫描", async () => {
    let currentMs = Date.parse("2026-12-08T10:00:00.000Z");
    const { service, memoryService } = createService({
      now: () => currentMs,
      archiveExpiredIntervalMs: 6 * 60 * 60 * 1_000,
    });

    const expiredFirst = await memoryService.create({
      type: "event",
      content: "早已过期的短期记忆",
      createdAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2026-12-01T00:00:00.000Z",
    });
    const expiringLater = await memoryService.create({
      type: "event",
      content: "明天才会过期的短期记忆",
      createdAt: "2026-12-08T00:00:00.000Z",
      expiresAt: "2026-12-09T00:00:00.000Z",
    });

    // 首次读取摘要会触发一次归档。
    await service.getDigest();
    expect((await memoryService.get(expiredFirst.id))?.status).toBe("archived");
    expect((await memoryService.get(expiringLater.id))?.status).toBe("active");

    // 推进 1 天（大于 6 小时间隔），第二条记忆过期并在下次调用时被归档。
    currentMs = Date.parse("2026-12-09T12:00:00.000Z");
    const result = await service.archiveExpiredIfDue();
    expect(result?.archivedIds).toEqual([expiringLater.id]);
    expect((await memoryService.get(expiringLater.id))?.status).toBe("archived");

    // 紧接着未到间隔时再次调用会跳过（返回 undefined）。
    const skipped = await service.archiveExpiredIfDue();
    expect(skipped).toBeUndefined();

    // 显式 force=true 可立即再次执行。
    const forced = await service.archiveExpiredIfDue(true);
    expect(forced?.count).toBe(0);
  });
});
