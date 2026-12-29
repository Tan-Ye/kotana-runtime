import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EmbeddingMemoryRanker,
  HybridMemoryRanker,
  MemoryRetriever,
  MemoryService,
  MemoryWriter,
  TopicMemoryRanker,
  type EmbeddingProvider,
} from "persistent-memory";
import { FileEmbeddingCache, FileMemoryStore } from "persistent-memory/adapters";
import { ExperienceService } from "../../src/application/experience-service.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";
import { RuntimeService } from "../../src/application/runtime-service.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
  isLocalOnlyMemory,
} from "../../src/domain/experience.js";
import { createExperienceScoreAdjuster } from "../../src/domain/experience-ranking.js";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";
import { InMemorySessionStore } from "../fixtures/in-memory-session-store.js";

const NOW = "2026-12-29T10:00:00.000Z";
const SECRET_TOKEN = "ONLY_LOCAL_SECRET_MARKER_987654";
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("local_only 全链路隐私硬拦截与删除不入上下文", () => {
  it("local_only 记忆外发外部 Embedding 与外部 LLM 次数严格为 0，删除后不再进入上下文", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-exp-privacy-"));
    tempDirs.push(dataDir);

    const memoryStore = new FileMemoryStore({ dataDir });
    const memoryService = new MemoryService({ memoryStore, now: () => NOW });
    const embeddingCache = new FileEmbeddingCache({ dataDir });

    const embedSpy = vi.fn(async ({ inputs }: { readonly inputs: readonly string[] }) =>
      inputs.map((text) => (text.includes("咖啡") ? [1, 0, 0] : [0.5, 0.5, 0])),
    );
    const embeddingProvider: EmbeddingProvider = {
      name: "spy-embed",
      model: "spy-v1",
      embed: embedSpy,
    };

    const scoreAdjuster = createExperienceScoreAdjuster();
    const memoryWriter = new MemoryWriter({
      memoryService,
      scopeKey: getExperienceScopeKey,
      resolveTopicConflict: createExperienceTopicConflictResolver(() => NOW),
      nearDuplicate: {
        enabled: true,
        strategy: "merge",
        embedding: embeddingProvider,
        canEmbedCandidate: (candidate) => !isLocalOnlyMemory(candidate),
        canEmbedMemory: (memory) => !isLocalOnlyMemory(memory),
      },
      now: () => NOW,
    });
    const embeddingRanker = new EmbeddingMemoryRanker({
      embedding: embeddingProvider,
      cache: embeddingCache,
      excludeMemory: isLocalOnlyMemory,
      minScore: 0.1,
      now: () => NOW,
    });
    const hybridRanker = new HybridMemoryRanker({
      semanticRanker: embeddingRanker,
      lexicalRanker: new TopicMemoryRanker({
        excludeMemory: isLocalOnlyMemory,
        scoreAdjuster,
        now: () => NOW,
      }),
      excludeMemory: isLocalOnlyMemory,
      scoreAdjuster,
      now: () => NOW,
    });
    const memoryRetriever = new MemoryRetriever({
      memoryStore,
      ranker: hybridRanker,
      fallbackRanker: new TopicMemoryRanker({
        excludeMemory: isLocalOnlyMemory,
        scoreAdjuster,
        now: () => NOW,
      }),
      excludeMemory: isLocalOnlyMemory,
      now: () => NOW,
    });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
      embeddingCache,
      invalidateEmbedding: (id) => embeddingRanker.invalidate(id),
      now: () => NOW,
    });

    const providerRequests: ProviderRequest[] = [];
    const spyProvider: Provider = {
      name: "spy-llm",
      async complete(request): Promise<ProviderResponse> {
        providerRequests.push(request);
        return { content: "收到", toolCalls: [], finishReason: "stop" };
      },
      async *stream(request) {
        providerRequests.push(request);
        yield { type: "text.delta", text: "收到" };
        yield {
          type: "completed",
          response: { content: "收到", toolCalls: [], finishReason: "stop" },
        };
      },
    };

    const runtimeService = new RuntimeService({
      sessionStore: new InMemorySessionStore(),
      provider: spyProvider,
      memoryStore,
      memoryRetriever,
      memoryRanker: hybridRanker,
      promptAssembler: new LocalPromptAssembler(),
      now: () => NOW,
    });

    // 1. 写入公开记忆与 local_only 记忆
    const publicCoffee = await experienceService.recordExperience({
      type: "preference",
      content: "用户平时喜欢喝冰美式咖啡",
      subjectType: "owner",
      source: "conversation",
      verification: "confirmed",
      privacy: "public",
      evidenceIds: ["session:p1"],
    });
    const secretMemo = await experienceService.recordExperience({
      type: "note",
      content: `用户咖啡柜秘密密码是 ${SECRET_TOKEN}`,
      subjectType: "owner",
      source: "conversation",
      verification: "confirmed",
      privacy: "local_only",
      evidenceIds: ["session:s1"],
    });

    // 2. 执行非流式与流式对话
    await runtimeService.run({ content: "今天想喝咖啡，你记得我喜欢什么吗" });
    for await (const _event of runtimeService.runStream({ content: "再帮我回忆一下咖啡和秘密" })) {
      // 消费流事件
    }

    // 3. 断言外发到 Embedding 与 LLM 的次数严格为 0
    const allEmbeddedTexts = embedSpy.mock.calls.flatMap((call) => call[0].inputs);
    expect(allEmbeddedTexts.some((text) => text.includes(SECRET_TOKEN))).toBe(false);
    expect(allEmbeddedTexts.some((text) => text.includes("秘密密码"))).toBe(false);

    for (const req of providerRequests) {
      const serialized = JSON.stringify({
        system: req.system,
        metadata: req.metadata,
      });
      expect(serialized).not.toContain(SECRET_TOKEN);
      expect(serialized).not.toContain("秘密密码");
      expect(serialized).toContain("冰美式咖啡");
    }

    // 4. 直接调用 PromptAssembler 也拦截 local_only
    const directPrompt = new LocalPromptAssembler().assemble({
      mode: "leisure",
      memories: [publicCoffee.writeResult.memory, secretMemo.writeResult.memory],
    });
    expect(directPrompt).not.toContain(SECRET_TOKEN);
    expect(directPrompt).toContain("冰美式咖啡");

    // 5. 本地存储管理仍可见 local_only，但二级归档摘要不外发外部 summarizer
    expect(await memoryService.get(secretMemo.writeResult.memory.id)).not.toBeNull();
    const sumSpy = vi.fn(async () => "不应被调用");
    const archived = await experienceService.archiveWithSummary({
      memoryIds: [secretMemo.writeResult.memory.id],
      summarizer: sumSpy,
    });
    expect(sumSpy).toHaveBeenCalledTimes(0);
    expect(archived.privacy).toBe("local_only");

    // 6. 删除公开咖啡记忆后，不再出现在 L2 缓存与新对话上下文中
    await experienceService.deleteWithConfirmation({
      memoryId: publicCoffee.writeResult.memory.id,
      confirm: true,
    });
    const cacheAfterDelete = await embeddingCache.getMany([
      publicCoffee.writeResult.memory.id,
    ]);
    expect(cacheAfterDelete.has(publicCoffee.writeResult.memory.id)).toBe(false);

    providerRequests.length = 0;
    await runtimeService.run({ content: "今天想喝咖啡" });
    expect(providerRequests[0]?.system ?? "").not.toContain("冰美式咖啡");
    expect(JSON.stringify(providerRequests[0]?.metadata ?? {})).not.toContain("冰美式咖啡");
  });
});
