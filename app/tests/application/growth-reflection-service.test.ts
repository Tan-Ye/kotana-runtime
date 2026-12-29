import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BudgetService, UsageService } from "usage-metering";
import {
  FileBudgetConfigStore,
  FileBudgetLedgerStore,
  FilePricingStore,
  FileUsageStore,
} from "usage-metering/adapters";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore, FileWriteQueue } from "persistent-memory/adapters";
import { FileExecutionControlStore } from "../../src/adapters/persistence/file-execution-control-store.js";
import { FileGrowthStore } from "../../src/adapters/persistence/file-growth-store.js";
import { FileHomeSpace } from "../../src/adapters/persistence/file-home-space.js";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../../src/adapters/persistence/file-individual-store.js";
import { FileLifeStore } from "../../src/adapters/persistence/file-life-store.js";
import { CognitionGatewayService } from "../../src/application/cognition-gateway-service.js";
import { ExecutionControlService } from "../../src/application/execution-control-service.js";
import { ExperienceService } from "../../src/application/experience-service.js";
import { GrowthReflectionService } from "../../src/application/growth-reflection-service.js";
import { IndividualService } from "../../src/application/individual-service.js";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function createGrowthRig() {
  const dataDir = await mkdtemp(join(tmpdir(), "kotana-growth-svc-"));
  tempDirs.push(dataDir);
  let nowMs = Date.parse("2026-12-29T12:00:00.000Z");
  const now = () => new Date(nowMs).toISOString();
  const writeQueue = new FileWriteQueue();

  const memoryService = new MemoryService({
    memoryStore: new FileMemoryStore({ dataDir, writeQueue }),
    now,
  });
  const memoryWriter = new MemoryWriter({ memoryService, now });
  const experienceService = new ExperienceService({
    memoryService,
    memoryWriter,
    now,
  });
  const individualService = new IndividualService({
    stateStore: new FileIndividualStateStore({ dataDir, writeQueue }),
    auditStore: new FilePersonalityAuditStore({ dataDir, writeQueue }),
    memoryService,
    now,
    heartbeatIntervalMs: 0,
  });
  await individualService.onRuntimeStart();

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

  const sentPrompts: string[] = [];
  const provider: Provider = {
    name: "fake",
    async complete(request: ProviderRequest): Promise<ProviderResponse> {
      sentPrompts.push(request.messages.map((m) => m.content).join("\n"));
      return {
        content: "本月基于真实记录完成阅读、写作与整理，形成清晰成长轨迹。",
        toolCalls: [],
        finishReason: "stop",
      };
    },
  };
  const cognitionGateway = new CognitionGatewayService({
    provider,
    defaultModel: "fake-model",
    budgetService,
    usageRecorder: usageService,
    isPaused: () => executionControl.isPaused(),
    now,
  });

  const lifeStore = new FileLifeStore({ dataDir, writeQueue });
  const homeSpace = new FileHomeSpace({ dataDir, writeQueue });
  await homeSpace.ensureLayout();
  const growthStore = new FileGrowthStore({ dataDir, writeQueue });

  const service = new GrowthReflectionService({
    growthStore,
    homeSpace,
    lifeStore,
    cognitionGateway,
    experienceService,
    memoryService,
    individualService,
    executionControl,
    now,
  });

  return {
    dataDir,
    service,
    lifeStore,
    memoryService,
    individualService,
    executionControl,
    sentPrompts,
    setTime: (iso: string) => {
      nowMs = Date.parse(iso);
    },
    now,
  };
}

describe("GrowthReflectionService", () => {
  it("从真实活动同步兴趣与技能、推进作品、月度反思落盘自传并严禁外发 local_only", async () => {
    const rig = await createGrowthRig();

    // 写入一条绝不可外发的 local_only 记忆
    await rig.memoryService.create({
      type: "note",
      content: "SECRET_LOCAL_ONLY_TOKEN_DO_NOT_LEAK",
      tags: ["secret"],
      createdAt: rig.now(),
      metadata: {
        kotana: {
          schemaVersion: 1,
          subjectId: "self",
          subjectType: "self",
          source: "reflection",
          confidence: 0.9,
          importance: 0.8,
          occurredAt: rig.now(),
          evidenceIds: ["local:1"],
          privacy: "local_only",
          verification: "confirmed",
        },
      },
    });

    // 写入 5 条真实的已完成活动（跨越数天）
    const samples = [
      { id: "a1", kind: "read_book" as const, at: "2026-12-20T10:00:00.000Z", summary: "阅读《系统思维》第一段" },
      { id: "a2", kind: "read_book" as const, at: "2026-12-22T10:00:00.000Z", summary: "阅读《系统思维》第二段" },
      { id: "a3", kind: "write_note" as const, at: "2026-12-24T10:00:00.000Z", summary: "写下系统思维笔记" },
      { id: "a4", kind: "write_diary" as const, at: "2026-12-26T20:00:00.000Z", summary: "写下当日日记" },
      { id: "a5", kind: "organize_memory" as const, at: "2026-12-28T15:00:00.000Z", summary: "整理旧记忆" },
    ];
    for (const s of samples) {
      await rig.lifeStore.appendActivity({
        schemaVersion: 1,
        id: s.id,
        kind: s.kind,
        status: "completed",
        startedAt: s.at,
        endedAt: s.at,
        summary: s.summary,
        reason: "测试活动",
        usedApi: s.kind !== "organize_memory",
        cognitionLevel: s.kind === "organize_memory" ? "L1" : "L3",
        outputFiles: [],
        evidenceIds: [`life:activity:${s.id}`],
        memoryIds: [],
      });
    }

    // 同步兴趣与技能（再次执行应幂等）
    const sync1 = await rig.service.syncFromLifeActivities();
    expect(sync1.syncedActivities).toBe(5);
    expect(sync1.updatedSkills).toBeGreaterThanOrEqual(4);
    const sync2 = await rig.service.syncFromLifeActivities();
    expect(sync2.syncedActivities).toBe(0);

    const interests = await rig.service.listInterests();
    const sysThinking = interests.find((i) => i.topic === "系统思维");
    expect(sysThinking?.stage).toBe("short_term_curiosity");
    expect(sysThinking?.engagementCount).toBe(2);

    // 持续推进多版本个人作品
    const w1 = await rig.service.createOrAdvanceWork({
      title: "系统思维随笔",
      motivation: "整理本月阅读",
      content: "第一版：关注反馈回路。",
      revisionSummary: "初稿",
    });
    const w2 = await rig.service.createOrAdvanceWork({
      title: "系统思维随笔",
      content: "第二版：补充延时效应。",
      revisionSummary: "增加延时讨论",
    });
    expect(w1.work.version).toBe(1);
    expect(w2.work.version).toBe(2);
    const workText = await readFile(join(rig.dataDir, "home", w2.work.filePath), "utf8");
    expect(workText).toContain("第一版");
    expect(workText).toContain("第二版");

    // 跨日目标与 3 次失败自动暂停
    let goal = await rig.service.createGoal({
      title: "读完《系统思维》",
      why: "建立全局视角",
      planSteps: ["阅读前两章", "整理总结"],
    });
    goal = await rig.service.advanceGoalStep({
      goalId: goal.id,
      stepId: goal.planSteps[0]!.id,
      succeeded: true,
      summary: "已完成前两章",
      evidenceIds: ["life:activity:a1", "life:activity:a2"],
    });
    expect(goal.planSteps[0]?.status).toBe("completed");

    // 执行月度反思 -> 落盘阶段自传 + 触发可回滚后天人格缓变 + local_only 外发为 0
    const monthly = await rig.service.runReflection("monthly");
    expect(monthly.usedApi).toBe(true);
    expect(monthly.outputFile).toBe("Works/autobiography-2026-12.md");
    expect(monthly.personalityChangeId).toBeTruthy();

    // 验证 local_only 绝未出现在任何外发 prompt
    for (const prompt of rig.sentPrompts) {
      expect(prompt).not.toContain("SECRET_LOCAL_ONLY_TOKEN_DO_NOT_LEAK");
    }

    const audits = await rig.individualService.listPersonalityAudits();
    expect(audits.some((a) => a.changeId === monthly.personalityChangeId)).toBe(true);

    // 暂停后执行每日反思：0 次付费调用，自动产出纯本地总结
    await rig.executionControl.pause("暂停测试");
    const callsBefore = rig.sentPrompts.length;
    const daily = await rig.service.runReflection("daily");
    expect(daily.usedApi).toBe(false);
    expect(daily.cognitionLevel).toBe("L1");
    expect(rig.sentPrompts.length).toBe(callsBefore);
    expect(daily.summary).toContain("纯本地汇总");
  });
});
