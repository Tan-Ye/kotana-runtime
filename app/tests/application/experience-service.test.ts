import { describe, expect, it, vi } from "vitest";
import {
  MemoryService,
  MemoryWriter,
  type Memory,
  type MemoryStore,
} from "persistent-memory";
import { ExperienceService } from "../../src/application/experience-service.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
  readExperienceMetadata,
} from "../../src/domain/experience.js";

const NOW = "2026-12-29T10:00:00.000Z";

class InMemoryMemoryStore implements MemoryStore {
  readonly items = new Map<string, Memory>();
  async create(memory: Memory): Promise<void> {
    this.items.set(memory.id, memory);
  }
  async get(id: string): Promise<Memory | null> {
    return this.items.get(id) ?? null;
  }
  async save(memory: Memory): Promise<void> {
    this.items.set(memory.id, memory);
  }
  async list(options?: { readonly status?: "active" | "archived" }): Promise<readonly Memory[]> {
    return [...this.items.values()].filter(
      (m) => options?.status === undefined || m.status === options.status,
    );
  }
  async delete(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
  async search(): Promise<readonly Memory[]> {
    return [...this.items.values()];
  }
}

function setup() {
  let clock = NOW;
  const store = new InMemoryMemoryStore();
  const memoryService = new MemoryService({ memoryStore: store, now: () => clock });
  const memoryWriter = new MemoryWriter({
    memoryService,
    scopeKey: getExperienceScopeKey,
    resolveTopicConflict: createExperienceTopicConflictResolver(() => clock),
    now: () => clock,
  });
  const deleteManySpy = vi.fn(async (_ids: readonly string[]) => undefined);
  const invalidateSpy = vi.fn((_id: string) => undefined);
  const service = new ExperienceService({
    memoryService,
    memoryWriter,
    embeddingCache: { deleteMany: deleteManySpy },
    invalidateEmbedding: invalidateSpy,
    now: () => clock,
  });
  return {
    store,
    memoryService,
    service,
    deleteManySpy,
    invalidateSpy,
    setClock: (iso: string) => {
      clock = iso;
    },
  };
}

describe("ExperienceService", () => {
  it("同主体同主题冲突保留（disputed）与裁决（superseded）", async () => {
    const { service, memoryService } = setup();

    const first = await service.recordExperience({
      type: "fact",
      content: "用户常住上海",
      topicKey: "user.city",
      subjectType: "owner",
      subjectId: "owner",
      source: "conversation",
      verification: "confirmed",
      confidence: 0.9,
      evidenceIds: ["session:1"],
    });
    expect(first.writeResult.action).toBe("created");

    const second = await service.recordExperience({
      type: "fact",
      content: "听说用户可能搬去苏州",
      topicKey: "user.city",
      subjectType: "owner",
      subjectId: "owner",
      source: "inference",
      verification: "unverified",
      confidence: 0.4,
      evidenceIds: ["session:2"],
    });
    expect(second.writeResult.action).toBe("disputed");

    const conflicts = await service.listConflicts();
    expect(conflicts).toHaveLength(2);

    const resolved = await service.resolveConflict({
      winnerId: first.writeResult.memory.id,
      loserIds: [second.writeResult.memory.id],
      reason: "用户确认仍在上海",
    });
    expect(readExperienceMetadata(resolved.winner).verification).toBe("confirmed");
    expect(readExperienceMetadata(resolved.winner).conflict).toBeUndefined();
    expect(resolved.supersededIds).toEqual([second.writeResult.memory.id]);

    const loserAfter = await memoryService.get(second.writeResult.memory.id);
    expect(loserAfter?.status).toBe("archived");
    expect(loserAfter?.supersededBy).toBe(first.writeResult.memory.id);
    expect(readExperienceMetadata(loserAfter!).conflict?.status).toBe("superseded");
  });

  it("三级遗忘：降权 → 归档摘要（local_only 不调外部模型）→ 确认删除清缓存", async () => {
    const { service, memoryService, deleteManySpy, invalidateSpy, setClock } = setup();

    // 1. 一级降权 & 保护出生记忆
    const birth = await service.recordExperience({
      type: "event",
      content: "首次启动初始化诞生",
      subjectType: "self",
      source: "observed",
      verification: "confirmed",
      evidenceIds: ["birth:1"],
      birthRecord: true,
      individualId: "ind-1",
    });
    await expect(
      service.demoteMemory({ memoryId: birth.writeResult.memory.id }),
    ).rejects.toThrow("出生记录受保护");

    setClock("2026-10-01T00:00:00.000Z");
    const stale = await service.recordExperience({
      type: "note",
      content: "某天的临时随手记",
      subjectType: "owner",
      source: "conversation",
      importance: 0.2,
    });
    setClock(NOW);
    const staleResult = await service.demoteStaleMemories({
      maxAgeDays: 30,
      maxImportance: 0.45,
    });
    expect(staleResult.demotedIds).toEqual([stale.writeResult.memory.id]);
    const demoted = await memoryService.get(stale.writeResult.memory.id);
    expect(readExperienceMetadata(demoted!).forgetting?.stage).toBe("demoted");

    // 2. 二级归档摘要：包含 local_only 时严禁调用外部 summarizer 且继承 local_only
    const secret = await service.recordExperience({
      type: "note",
      content: "仅本地保存的家庭密码提示",
      subjectType: "owner",
      source: "conversation",
      privacy: "local_only",
    });
    const externalSummarizer = vi.fn(async () => "外部模型生成的摘要");
    const archived = await service.archiveWithSummary({
      memoryIds: [stale.writeResult.memory.id, secret.writeResult.memory.id],
      summarizer: externalSummarizer,
      reason: "定期整理",
    });
    expect(externalSummarizer).toHaveBeenCalledTimes(0);
    expect(archived.usedExternalSummarizer).toBe(false);
    expect(archived.privacy).toBe("local_only");
    expect(readExperienceMetadata(archived.summary).privacy).toBe("local_only");
    expect((await memoryService.get(stale.writeResult.memory.id))?.status).toBe("archived");
    expect((await memoryService.get(secret.writeResult.memory.id))?.status).toBe("archived");

    // 3. 隐私切换为 local_only 时清理派生向量缓存
    await service.setPrivacy(birth.writeResult.memory.id, "local_only");
    expect(invalidateSpy).toHaveBeenCalledWith(birth.writeResult.memory.id);
    expect(deleteManySpy).toHaveBeenCalledWith([birth.writeResult.memory.id]);

    // 4. 三级遗忘：未确认拒绝删除，确认删除后物理移除并清缓存
    await expect(
      service.deleteWithConfirmation({
        memoryId: archived.summary.id,
        confirm: false,
      }),
    ).rejects.toThrow("confirm=true");
    expect(await memoryService.get(archived.summary.id)).not.toBeNull();

    invalidateSpy.mockClear();
    deleteManySpy.mockClear();
    const deleted = await service.deleteWithConfirmation({
      memoryId: archived.summary.id,
      confirm: true,
    });
    expect(deleted).toBe(true);
    expect(await memoryService.get(archived.summary.id)).toBeNull();
    expect(invalidateSpy).toHaveBeenCalledWith(archived.summary.id);
    expect(deleteManySpy).toHaveBeenCalledWith([archived.summary.id]);
  });
});
