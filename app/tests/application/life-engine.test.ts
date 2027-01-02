import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";
import { FileHomeSpace } from "../../src/adapters/persistence/file-home-space.js";
import { FileLifeStore } from "../../src/adapters/persistence/file-life-store.js";
import { CognitionGatewayService } from "../../src/application/cognition-gateway-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { ExperienceService } from "../../src/application/experience-service.js";
import { LifeEngineService } from "../../src/application/life-engine-service.js";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
  FilePricingStore,
  FileUsageStore,
} from "usage-metering/adapters";
import { BudgetService, UsageService } from "usage-metering";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore, FileWriteQueue } from "persistent-memory/adapters";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import {
  createInitialLifeState,
  type LifeState,
} from "../../src/domain/life.js";
import { readExperienceMetadata } from "../../src/domain/experience.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createTestRig(options: {
  readonly replyText?: string | ((index: number, prompt: string) => string);
  readonly startTime?: string;
} = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-life-engine-"));
  tempDirs.push(dataDir);

  let currentMs = Date.parse(options.startTime ?? "2026-12-29T10:00:00+08:00");
  const now = () => new Date(currentMs).toISOString();
  const advanceMs = (ms: number) => {
    currentMs += ms;
  };

  const writeQueue = new FileWriteQueue();
  const memoryStore = new FileMemoryStore({ dataDir, writeQueue });
  const memoryService = new MemoryService({ memoryStore, now });
  const memoryWriter = new MemoryWriter({ memoryService, now });
  const experienceService = new ExperienceService({
    memoryService,
    memoryWriter,
    now,
  });

  const usageService = new UsageService({
    store: new FileUsageStore({ dataDir, writeQueue }),
    pricingStore: new FilePricingStore({ dataDir, writeQueue }),
  });
  const budgetService = new BudgetService({
    configStore: new FileBudgetConfigStore({ dataDir, writeQueue }),
    ledgerStore: new FileBudgetLedgerStore({ dataDir, writeQueue }),
    pricingLoader: () => usageService.getPricing(),
    now,
  });
  const executionControl = new ExecutionControlService({
    store: new FileExecutionControlStore({ dataDir, writeQueue }),
    now,
  });

  let callCount = 0;
  const capturedPrompts: { system?: string; user: string }[] = [];
  const fakeProvider: Provider = {
    name: "fake",
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      callCount += 1;
      const user = request.messages.at(-1)?.content ?? "";
      capturedPrompts.push({
        ...(request.system === undefined ? {} : { system: request.system }),
        user,
      });
      const content =
        typeof options.replyText === "function"
          ? options.replyText(callCount, user)
          : (options.replyText ??
            JSON.stringify({
              summary: "读完了这段文字，感觉把计划和真实经历分开很重要。",
              takeaway: "只有实际执行并留有记录的事情才算真实经历。",
              question: "如何把日常观察稳定沉淀成可回溯的长期笔记？",
              goalTitle: "沉淀可回溯观察笔记",
            }));
      return { content, toolCalls: [], finishReason: "stop" };
    },
  };

  const cognitionGateway = new CognitionGatewayService({
    provider: fakeProvider,
    defaultModel: "fake-model",
    budgetService,
    usageRecorder: usageService,
    isPaused: () => executionControl.isPaused(),
    now,
  });

  const lifeStore = new FileLifeStore({ dataDir, writeQueue });
  const homeSpace = new FileHomeSpace({ dataDir, writeQueue });
  const delivered: string[] = [];

  const lifeEngine = new LifeEngineService({
    lifeStore,
    homeSpace,
    cognitionGateway,
    experienceService,
    memoryService,
    individualReader: {
      getSnapshot: async () =>
        ({
          state: {
            identity: { individualId: "ind-test-001" },
            personality: {
              current: {
                openness: 0.75,
                conscientiousness: 0.65,
                extraversion: 0.5,
                agreeableness: 0.6,
                emotionalStability: 0.6,
                curiosity: 0.85,
                independence: 0.6,
                creativity: 0.72,
                empathy: 0.55,
                patience: 0.6,
                confidence: 0.55,
                humor: 0.5,
                caution: 0.55,
                reflectiveness: 0.7,
              },
            },
          },
        }) as never,
    },
    executionControl,
    proactiveDelivery: {
      deliver: async (text) => {
        delivered.push(text);
        return { deliveredAt: now(), channel: "system", attempts: [] };
      },
    },
    now,
  });
  executionControl.registerStopHandler((reason) =>
    lifeEngine.onRuntimePause(reason),
  );

  return {
    dataDir,
    lifeStore,
    homeSpace,
    lifeEngine,
    experienceService,
    memoryService,
    executionControl,
    cognitionGateway,
    delivered,
    capturedPrompts,
    getCallCount: () => callCount,
    now,
    advanceMs,
  };
}

describe("LifeEngineService 自主闭环", () => {
  it("完成阅读→产生疑问目标→写笔记→写入证据链→轻分享（含冷却）", async () => {
    const rig = await createTestRig({
      startTime: new Date(2026, 11, 29, 14, 0, 0).toISOString(),
      replyText: (_idx, user) => {
        if (user.includes("【本次实际阅读片段】")) {
          return JSON.stringify({
            summary: "这一段讨论了数字生命为什么要坚持记录真实证据。",
            takeaway: "证据链能防止把设想误认成已经做过的事。",
            question: "如何区分一次真实阅读与仅仅看过摘要？",
            goalTitle: "区分实读与摘要",
          });
        }
        return "我梳理了实读与看摘要的区别：实读必须留下真实偏移量、片段与笔记文件路径。";
      },
    });

    await rig.homeSpace.ensureLayout();
    const bookText =
      "# 数字个体手记\n\n第一段：真实存在依赖可核验的记录。\n\n" +
      "第二段：计划读一本书不等于读过它。".repeat(80);
    await writeFile(join(rig.dataDir, "home", "Books", "memo.md"), bookText, "utf8");

    // 预置高求知欲状态
    const initial: LifeState = {
      ...createInitialLifeState(rig.now()),
      energy: 0.9,
      needs: {
        ...createInitialLifeState(rig.now()).needs,
        curiosity: 0.95,
        novelty: 0.75,
        creation: 0.3,
        order: 0.1,
        rest: 0.1,
      },
    };
    await rig.lifeStore.saveState(initial);
    await rig.lifeEngine.start();

    // 第 1 轮：阅读第一段，落盘读书笔记，创建疑问目标，轻分享 1 次
    const tick1 = await rig.lifeEngine.tick({ explorationSeed: 0.2 });
    expect(tick1.activity?.kind).toBe("read_book");
    expect(tick1.activity?.status).toBe("completed");
    expect(tick1.activity?.outputFiles[0]).toMatch(/^Notes\/read-/);
    expect(tick1.shared).toBe(true);
    expect(rig.delivered).toHaveLength(1);

    const progressAfter1 = await rig.lifeEngine.listReadingProgress();
    expect(progressAfter1[0]?.charOffset).toBeGreaterThan(0);
    expect(progressAfter1[0]?.chunksRead).toBe(1);

    const goalsAfter1 = await rig.lifeEngine.listGoals();
    expect(goalsAfter1).toHaveLength(1);
    expect(goalsAfter1[0]?.status).toBe("open");

    // 校验 Stage 2 证据链
    const memories = await rig.memoryService.list({ status: "active" });
    const readMem = memories.find((m) => m.tags?.includes("reading"));
    expect(readMem).toBeDefined();
    const meta = readExperienceMetadata(readMem!);
    expect(meta.subjectType).toBe("self");
    expect(meta.subjectId).toBe("ind-test-001");
    expect(meta.source).toBe("reading");
    expect(meta.verification).toBe("confirmed");
    expect(meta.evidenceIds.some((id) => id.startsWith("home:Books/"))).toBe(true);
    expect(meta.evidenceIds.some((id) => id.startsWith("home:Notes/"))).toBe(true);

    // 第 2 轮：推进 30 分钟（仍在 4h 分享冷却内），应优先推进刚才生成的目标写思考笔记
    rig.advanceMs(30 * 60_000);
    const s = (await rig.lifeEngine.getSnapshot()).state;
    await rig.lifeStore.saveState({
      ...s,
      energy: 0.85,
      needs: { ...s.needs, creation: 0.9, expression: 0.7, curiosity: 0.35, rest: 0.1 },
    });
    const tick2 = await rig.lifeEngine.tick({ explorationSeed: 0.2 });
    expect(tick2.activity?.kind).toBe("write_note");
    expect(tick2.activity?.status).toBe("completed");
    expect(tick2.shared).toBe(false);
    expect(rig.delivered).toHaveLength(1);

    const goalsAfter2 = await rig.lifeEngine.listGoals();
    expect(goalsAfter2[0]?.status).toBe("completed");
    expect(goalsAfter2[0]?.relatedFiles.length).toBeGreaterThanOrEqual(3);

    const noteContent = await readFile(
      join(rig.dataDir, "home", tick2.activity!.outputFiles[0]!),
      "utf8",
    );
    expect(noteContent).toContain("区分实读与摘要");
    await rig.lifeEngine.stop();
  });

  it("整理记忆时严格遵守 local_only 不外发铁律", async () => {
    const rig = await createTestRig({
      startTime: new Date(2026, 11, 29, 14, 0, 0).toISOString(),
    });
    await rig.homeSpace.ensureLayout();
    const oldDate = "2026-11-01T10:00:00.000Z";

    // 创建 3 条包含 local_only 的旧同标签记忆
    for (let i = 1; i <= 3; i += 1) {
      await rig.memoryService.create({
        type: "note",
        content: `仅本地私密笔记 ${i}：绝不外发给云端模型`,
        tags: ["private-group"],
        createdAt: oldDate,
        metadata: {
          kotana: {
            schemaVersion: 1,
            subjectId: "ind-test-001",
            subjectType: "self",
            source: "reflection",
            confidence: 0.8,
            importance: 0.3,
            occurredAt: oldDate,
            evidenceIds: [`local:${i}`],
            privacy: i === 2 ? "local_only" : "private",
            verification: "confirmed",
          },
        },
      });
    }

    await rig.lifeStore.saveState({
      ...createInitialLifeState(rig.now()),
      energy: 0.7,
      needs: {
        ...createInitialLifeState(rig.now()).needs,
        order: 0.98,
        curiosity: 0.1,
        creation: 0.1,
        rest: 0.1,
      },
    });
    await rig.lifeEngine.start();

    const tick = await rig.lifeEngine.tick({ explorationSeed: 0.8 });
    expect(tick.activity?.kind).toBe("organize_memory");
    expect(tick.activity?.status).toBe("completed");
    expect(tick.activity?.usedApi).toBe(false);
    // 确保没有任何内容外发给模型
    expect(rig.getCallCount()).toBe(0);

    const activeAfter = await rig.memoryService.list({ status: "active" });
    const summaryMem = activeAfter.find((m) => m.tags?.includes("归档摘要"));
    expect(summaryMem).toBeDefined();
    expect(readExperienceMetadata(summaryMem!).privacy).toBe("local_only");
    await rig.lifeEngine.stop();
  });

  it("急停后立即拦截且暂停期间新增自主 API 调用 = 0；停机重启保留现场与离线保护", async () => {
    const rig = await createTestRig({
      startTime: new Date(2026, 11, 29, 14, 0, 0).toISOString(),
    });
    await rig.homeSpace.ensureLayout();
    await writeFile(
      join(rig.dataDir, "home", "Books", "sample.md"),
      "# 样本\n" + "内容段落。".repeat(300),
      "utf8",
    );
    await rig.lifeEngine.start();

    await rig.executionControl.pause("手动急停测试");
    const tickPaused = await rig.lifeEngine.tick({ allowActivity: true });
    expect(tickPaused.activity).toBeUndefined();
    expect(rig.getCallCount()).toBe(0);

    // 恢复后执行停机并模拟离线 12 小时重启，负面情绪不上升
    await rig.executionControl.resume();
    await rig.lifeEngine.onRuntimeResume();
    await rig.lifeEngine.stop();

    rig.advanceMs(12 * 3_600_000);
    const restarted = await rig.lifeEngine.start();
    expect(restarted.emotions.tension).toBeLessThanOrEqual(0.11);
    expect(restarted.emotions.disappointment).toBeLessThanOrEqual(0.07);
    await rig.lifeEngine.stop();
  });
});

describe("LifeEngine 用户实时对话打断", () => {
  it("用户对话抢占注意力并立即优雅中止在途自主活动且写检查点", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-life-abort-"));
    tempDirs.push(dataDir);
    const now = () => new Date(2026, 11, 29, 14, 0, 0).toISOString();
    const writeQueue = new FileWriteQueue();
    const memoryStore = new FileMemoryStore({ dataDir, writeQueue });
    const memoryService = new MemoryService({ memoryStore, now });
    const memoryWriter = new MemoryWriter({ memoryService, now });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
      now,
    });
    const lifeStore = new FileLifeStore({ dataDir, writeQueue });
    const homeSpace = new FileHomeSpace({ dataDir, writeQueue });
    await homeSpace.ensureLayout();
    await writeFile(
      join(dataDir, "home", "Books", "long.md"),
      "# 长书\n" + "这是一段很长的正文。".repeat(200),
      "utf8",
    );

    const startedSignal = vi.fn();
    const slowGateway = {
      name: "slow-fake",
      runLocal: <T,>(_lvl: "L0" | "L1", fn: () => T) => fn(),
      evaluateAccess: async () => ({ allowed: true, waterline: "normal" as const }),
      complete: (req: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          startedSignal();
          req.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
      getStatus: async () => ({} as never),
      getBudgetConfig: async () => ({} as never),
      updateBudgetConfig: async () => ({} as never),
      getModelRouting: () => ({} as never),
      updateModelRouting: async () => ({} as never),
    };

    const engine = new LifeEngineService({
      lifeStore,
      homeSpace,
      cognitionGateway: slowGateway,
      experienceService,
      memoryService,
      individualReader: {
        getSnapshot: async () =>
          ({ state: { identity: { individualId: "ind-1" } } }) as never,
      },
      now,
    });

    await lifeStore.saveState({
      ...createInitialLifeState(now()),
      energy: 0.9,
      needs: {
        ...createInitialLifeState(now()).needs,
        curiosity: 0.99,
        novelty: 0.9,
        order: 0.05,
        rest: 0.05,
      },
    });
    await engine.start();

    const tickPromise = engine.tick({ explorationSeed: 0.1 });
    await vi.waitFor(() => expect(startedSignal).toHaveBeenCalledTimes(1));

    await engine.beginUserInteraction();
    const result = await tickPromise;
    expect(result.activity?.status).toBe("interrupted");
    expect(result.activity?.interruptedBy).toBe("user_conversation");

    const checkpoint = await lifeStore.loadCheckpoint();
    expect(checkpoint?.reason).toBe("user_conversation");
    expect(checkpoint?.bookPath).toBe("Books/long.md");

    await engine.endUserInteraction({ succeeded: true });
    await engine.stop();
  });

  it("tryDeliverAmbientNotice：急停、对话中、免打扰、外联门禁与用户专注均可拦截，条件满足时正常投递", async () => {
    const delivered: string[] = [];
    const deferredFocus: string[] = [];
    let socialAllowed = true;
    let userPresence: "focused" | "active" | "idle" | "unknown" = "active";
    const sentRecords: string[] = [];

    const rig = await createTestRig({
      startTime: "2026-12-29T10:00:00+08:00",
    });
    const engine = new LifeEngineService({
      lifeStore: rig.lifeStore,
      homeSpace: rig.homeSpace,
      cognitionGateway: rig.cognitionGateway,
      experienceService: rig.experienceService,
      memoryService: rig.memoryService,
      individualReader: {
        getSnapshot: async () =>
          ({
            state: {
              identity: { individualId: "ind-test-001" },
              personality: { current: {} },
            },
          }) as never,
      },
      executionControl: rig.executionControl,
      proactiveDelivery: {
        deliver: async (text) => {
          delivered.push(text);
          return { delivered: true, channel: "local" } as never;
        },
      },
      socialOutreachGate: {
        evaluateOwnerShare: async () =>
          socialAllowed ? { allowed: true } : { allowed: false, reason: "已达今日上限" },
        recordOwnerShareSent: async (_nowIso, summary) => {
          sentRecords.push(summary);
        },
      },
      environmentObserver: {
        getDecisionHint: async () => ({
          userPresence,
          isUserMediaActive: false,
          collectorAvailable: true,
          suppressLightShareWhenOwnerFocused: true,
        }),
        onShareDeferredForFocus: (summary) => {
          deferredFocus.push(summary);
        },
      },
      now: rig.now,
    });
    await engine.start();

    // 1. 急停态拦截
    await engine.onRuntimePause("test");
    expect((await engine.tryDeliverAmbientNotice({ text: "测试通知" })).delivered).toBe(false);
    await engine.onRuntimeResume();

    // 2. 对话中拦截
    await engine.beginUserInteraction();
    expect((await engine.tryDeliverAmbientNotice({ text: "测试通知" })).delivered).toBe(false);
    await engine.endUserInteraction({ succeeded: true });

    // 3. 免打扰时段拦截（默认 23:00-08:00）
    expect(
      (
        await engine.tryDeliverAmbientNotice({
          text: "深夜通知",
          nowIso: "2026-12-29T23:30:00+08:00",
        })
      ).delivered,
    ).toBe(false);

    // 4. 外联门禁拦截
    socialAllowed = false;
    expect((await engine.tryDeliverAmbientNotice({ text: "超限通知" })).delivered).toBe(false);
    socialAllowed = true;

    // 5. 用户专注时暂缓并记录审计回调
    userPresence = "focused";
    expect((await engine.tryDeliverAmbientNotice({ text: "专注通知" })).delivered).toBe(false);
    expect(deferredFocus).toHaveLength(1);
    userPresence = "active";

    // 6. 正常放行投递
    const ok = await engine.tryDeliverAmbientNotice({
      text: "绑定窗口有变化",
      summary: "桌面变化",
    });
    expect(ok.delivered).toBe(true);
    expect(delivered).toEqual(["绑定窗口有变化"]);
    expect(sentRecords).toEqual(["桌面变化"]);

    await engine.stop();
  });

  it("深度文学阅读闭环：跨章节记忆档案传递、摘录落盘 Collection、整书读完写 Works 书评、优先/暂缓与敏感路径拦截", async () => {
    const prompts: string[] = [];
    const responses = [
      JSON.stringify({
        summary: "第一章介绍了老船夫和女孩在江边安静生活。",
        takeaway: "平静的开篇藏着人物之间的牵挂。",
        question: "女孩以后会遇到什么转折？",
        goalTitle: "边城故事走向",
        updatedRunningSummary: "老船夫在渡口抚养女孩长大。",
        characters: [{ name: "老船夫", note: "善良朴实" }],
        themes: ["乡愁", "等待"],
        openThreads: ["女孩的心事"],
        quote: "边城的水很清，撑船的老人每天看人来人往。",
        quoteReflection: "画面感很静。",
      }),
      JSON.stringify({
        summary: "第二章写了端午节河面上的热闹。",
        takeaway: "节日氛围反衬人物的期待。",
        question: "",
        goalTitle: "",
        updatedRunningSummary: "老船夫抚养女孩长大，端午节河面鼓声阵阵。",
        characters: [{ name: "女孩", note: "在人群里看龙舟" }],
        themes: ["等待", "节庆"],
        openThreads: [],
        quote: "河面上鼓声阵阵，年轻人们划着龙舟穿过桥洞。",
        quoteReflection: "热闹里带着青春气息。",
      }),
      "读完整本书后，我一直记得渡口那片安静的江水，以及端午节人群里的期待。",
    ];
    let respIdx = 0;

    const dataDir = await mkdtemp(join(tmpdir(), "kotana-lit-reading-"));
    tempDirs.push(dataDir);
    const nowMs = Date.parse("2027-01-02T10:00:00.000Z");
    let offsetMs = 0;
    const now = () => new Date(nowMs + offsetMs).toISOString();

    const writeQueue = new FileWriteQueue();
    const memoryStore = new FileMemoryStore({ dataDir, writeQueue });
    const memoryService = new MemoryService({ memoryStore, now });
    const memoryWriter = new MemoryWriter({ memoryService, now });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
      now,
    });
    const lifeStore = new FileLifeStore({ dataDir, writeQueue });
    const homeSpace = new FileHomeSpace({ dataDir, writeQueue });
    await homeSpace.ensureLayout();

    const bookPath = join(dataDir, "sample-novel.txt");
    const chapter1 = "作者：沈从文\n\n第一章 初见\n边城的水很清，撑船的老人每天看人来人往。" + "江风轻轻吹过渡口，木船缓缓靠岸。".repeat(160);
    const chapter2 = "\n\n第二章 端午\n河面上鼓声阵阵，年轻人们划着龙舟穿过桥洞。" + "两岸人们欢呼雀跃，阳光照在水面上。".repeat(80);
    await writeFile(bookPath, chapter1 + chapter2, "utf8");

    const gateway = {
      name: "fake-lit",
      runLocal: <T,>(_lvl: "L0" | "L1", fn: () => T) => fn(),
      evaluateAccess: async () => ({ allowed: true, waterline: "normal" as const }),
      complete: async (req: { messages: readonly { content: string }[] }) => {
        prompts.push(req.messages.map((m) => m.content).join("\n"));
        const content = responses[Math.min(respIdx, responses.length - 1)]!;
        respIdx += 1;
        return {
          content,
          model: "fake-lit",
          usage: { inputTokens: 100, outputTokens: 100, totalTokens: 200 },
        };
      },
      getStatus: async () => ({} as never),
      getBudgetConfig: async () => ({} as never),
      updateBudgetConfig: async () => ({} as never),
      getModelRouting: () => ({} as never),
      updateModelRouting: async () => ({} as never),
    };

    const engine = new LifeEngineService({
      lifeStore,
      homeSpace,
      cognitionGateway: gateway as never,
      experienceService,
      memoryService,
      individualReader: {
        getSnapshot: async () =>
          ({ state: { identity: { individualId: "ind-lit-1" } } }) as never,
      },
      now,
    });
    await engine.start();

    // 1. 敏感路径硬拦截
    await expect(
      engine.importBook({ sourcePath: "C:\\Windows\\System32\\drivers\\etc\\hosts" }),
    ).rejects.toThrow(/不允许|系统/u);
    await expect(
      engine.importBook({ sourcePath: join(dataDir, ".env") }),
    ).rejects.toThrow(/凭据|未找到/u);

    // 2. 正常导入并设为优先在读
    const imported = await engine.importBook({ sourcePath: bookPath });
    expect(imported.format).toBe("txt");
    expect(imported.author).toBe("沈从文");
    await engine.updateBookState({ relativePath: imported.relativePath, priority: true });

    // 3. 读第一节 -> 产生档案与摘录
    const r1 = await engine.readBookNow({ relativePath: imported.relativePath });
    expect(r1.activity?.status).toBe("completed");
    expect(r1.activity?.outputFiles.some((f) => f.startsWith("Collection/quotes-"))).toBe(true);
    expect(r1.activity?.outputFiles.some((f) => f.startsWith("Notes/book-dossier-"))).toBe(true);

    // 4. 读第二节 -> 提示词携带第一节档案（人物老船夫），读完自动写 Works/book-review-*.md
    offsetMs += 20 * 60_000;
    const r2 = await engine.readBookNow({ relativePath: imported.relativePath });
    expect(r2.activity?.status).toBe("completed");
    expect(prompts[1]).toContain("截至上次的已读记忆档案");
    expect(prompts[1]).toContain("老船夫");
    expect(r2.activity?.outputFiles.some((f) => f.startsWith("Works/book-review-"))).toBe(true);

    // 5. 核验书架与 PromptContext 注入
    const shelf = await engine.listBookshelf();
    expect(shelf.books).toHaveLength(1);
    expect(shelf.books[0]?.completed).toBe(true);
    expect(shelf.books[0]?.charactersCount).toBe(2);
    expect(shelf.books[0]?.quotesCount).toBe(2);
    expect(shelf.books[0]?.reviewWorkPath).toBeDefined();

    const promptCtx = await engine.getPromptContext();
    expect(promptCtx?.readingBooks?.length).toBe(1);
    expect(promptCtx?.readingBooks?.[0]?.completed).toBe(true);
    expect(promptCtx?.readingBooks?.[0]?.charactersSummary).toContain("老船夫");

    // 6. 暂缓与重置进度
    const reset = await engine.updateBookState({
      relativePath: imported.relativePath,
      resetProgress: true,
      paused: true,
    });
    expect(reset.completed).toBe(false);
    expect(reset.paused).toBe(true);
    expect(reset.chunksRead).toBe(0);

    await engine.stop();
  });

  it("审查回归：同名不同路径书籍档案互不覆写、并发 readBookNow 仅放行一次、手动阅读走非自主画像", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-lit-regress-"));
    tempDirs.push(dataDir);
    const now = () => "2027-01-02T12:00:00.000Z";
    const writeQueue = new FileWriteQueue();
    const memoryStore = new FileMemoryStore({ dataDir, writeQueue });
    const memoryService = new MemoryService({ memoryStore, now });
    const memoryWriter = new MemoryWriter({ memoryService, now });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
      now,
    });
    const lifeStore = new FileLifeStore({ dataDir, writeQueue });
    const homeSpace = new FileHomeSpace({ dataDir, writeQueue });
    await homeSpace.ensureLayout();
    await mkdir(join(dataDir, "home", "Books", "a"), { recursive: true });
    await mkdir(join(dataDir, "home", "Books", "b"), { recursive: true });
    await writeFile(join(dataDir, "home", "Books", "a", "story.txt"), "第一本书正文内容。", "utf8");
    await writeFile(join(dataDir, "home", "Books", "b", "story.txt"), "第二本书正文内容。", "utf8");

    const seenProfiles: { autonomous?: boolean; priority?: string }[] = [];
    let releaseFirst!: () => void;
    let firstEntered = false;
    const gatePromise = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const gateway = {
      name: "fake-regress",
      runLocal: <T,>(_lvl: "L0" | "L1", fn: () => T) => fn(),
      evaluateAccess: async (profile: { autonomous?: boolean; priority?: string }) => {
        seenProfiles.push(profile);
        return { allowed: true, waterline: "normal" as const };
      },
      complete: async () => {
        if (!firstEntered) {
          firstEntered = true;
          await gatePromise;
        }
        return {
          content: JSON.stringify({
            summary: "简短感想",
            takeaway: "一点收获",
            question: "",
            goalTitle: "",
          }),
          model: "fake-regress",
          usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
        };
      },
      getStatus: async () => ({} as never),
      getBudgetConfig: async () => ({} as never),
      updateBudgetConfig: async () => ({} as never),
      getModelRouting: () => ({} as never),
      updateModelRouting: async () => ({} as never),
    };

    const engine = new LifeEngineService({
      lifeStore,
      homeSpace,
      cognitionGateway: gateway as never,
      experienceService,
      memoryService,
      individualReader: {
        getSnapshot: async () =>
          ({ state: { identity: { individualId: "ind-regress" } } }) as never,
      },
      now,
    });
    await engine.start();

    // 1. 并发双击 readBookNow：第二个必须被原子槽位拦截
    const p1 = engine.readBookNow({ relativePath: "Books/a/story.txt" });
    const p2 = engine.readBookNow({ relativePath: "Books/b/story.txt" });
    const r2Skipped = await p2;
    expect(r2Skipped.skippedReason).toContain("已有在途自主活动");
    releaseFirst();
    const r1 = await p1;
    expect(r1.activity?.status).toBe("completed");
    expect(seenProfiles[0]?.autonomous).toBe(false);
    expect(seenProfiles[0]?.priority).toBe("realtime");

    // 2. 第二本同名不同路径书籍生成独立的 dossier 文件，不覆写第一本
    const r3 = await engine.readBookNow({ relativePath: "Books/b/story.txt" });
    expect(r3.activity?.status).toBe("completed");
    const shelf = await engine.listBookshelf();
    const bookA = shelf.books.find((b) => b.relativePath === "Books/a/story.txt");
    const bookB = shelf.books.find((b) => b.relativePath === "Books/b/story.txt");
    expect(bookA?.dossierPath).toBeDefined();
    expect(bookB?.dossierPath).toBeDefined();
    expect(bookA?.dossierPath).not.toBe(bookB?.dossierPath);

    await engine.stop();
  });
});
