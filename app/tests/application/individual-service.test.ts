import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LEGACY_DAFEIYU_PERSONA, type Persona } from "companion-presence";
import { FilePersonaStore } from "companion-presence/adapters";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../../src/adapters/persistence/file-individual-store.js";
import {
  IndividualBackedPersonaService,
  IndividualService,
} from "../../src/application/individual-service.js";
import { IndividualDomainError } from "../../src/domain/individual.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-individual-svc-"));
  tempDirs.push(dir);
  return dir;
}

function createClock(startIso: string) {
  let currentMs = Date.parse(startIso);
  return {
    now: () => new Date(currentMs).toISOString(),
    advanceMs: (delta: number) => {
      currentMs += delta;
    },
  };
}

describe("IndividualService", () => {
  it("首次全新诞生幂等：多次重启 individualId 与 bornAt 不变且只写一次出生记忆", async () => {
    const dataDir = await makeTempDir();
    const clock = createClock("2026-12-01T08:00:00.000Z");
    const createMemory = vi.fn(async () => ({
      id: "mem-birth-1",
      type: "event" as const,
      content: "birth",
      status: "active" as const,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    }));

    const svc1 = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      memoryService: { create: createMemory },
      now: clock.now,
      heartbeatIntervalMs: 0,
    });
    const started1 = await svc1.onRuntimeStart();
    expect(started1.identity.name).toBeNull();
    expect(started1.identity.originMode).toBe("fresh_birth");
    expect(started1.birth.firstExperienceMemoryId).toBe("mem-birth-1");
    expect(createMemory).toHaveBeenCalledTimes(1);

    clock.advanceMs(60_000);
    await svc1.onRuntimeStop();

    // 重启并推进离线时间 2 小时
    clock.advanceMs(2 * 3_600_000);
    const svc2 = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      memoryService: { create: createMemory },
      now: clock.now,
      heartbeatIntervalMs: 0,
    });
    const started2 = await svc2.onRuntimeStart();
    expect(started2.identity.individualId).toBe(started1.identity.individualId);
    expect(started2.birth.bornAt).toBe(started1.birth.bornAt);
    expect(started2.timeline.accumulatedActiveMs).toBe(60_000);
    expect(started2.timeline.lastOfflineGapMs).toBe(2 * 3_600_000);
    expect(started2.timeline.totalBootCount).toBe(2);
    expect(createMemory).toHaveBeenCalledTimes(1);
    await svc2.onRuntimeStop();
  });

  it("崩溃未正常 stop 时只结算至 lastHeartbeatAt，不把停机时间算入活跃时长", async () => {
    const dataDir = await makeTempDir();
    const clock = createClock("2026-12-01T10:00:00.000Z");

    const svc1 = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      now: clock.now,
      heartbeatIntervalMs: 0,
    });
    await svc1.onRuntimeStart();
    clock.advanceMs(30_000);
    await svc1.onRuntimeHeartbeat();

    // 模拟崩溃：未调用 onRuntimeStop，停机 1 小时
    clock.advanceMs(3_600_000);

    const svc2 = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      now: clock.now,
      heartbeatIntervalMs: 0,
    });
    const restarted = await svc2.onRuntimeStart();
    expect(restarted.timeline.accumulatedActiveMs).toBe(30_000);
    expect(restarted.timeline.lastOfflineGapMs).toBe(3_600_000);

    // 暂停期间不累加活跃时长
    clock.advanceMs(10_000);
    await svc2.onRuntimePause();
    clock.advanceMs(50_000);
    const viewDuringPause = await svc2.getTimeView();
    expect(viewDuringPause.activeMs).toBe(40_000);
    expect(viewDuringPause.isActive).toBe(false);

    await svc2.onRuntimeResume();
    clock.advanceMs(5_000);
    const stopped = await svc2.onRuntimeStop();
    expect(stopped.timeline.accumulatedActiveMs).toBe(45_000);
  });

  it("检测旧 persona.json 自动兼容引导，且不覆盖原文件", async () => {
    const dataDir = await makeTempDir();
    const legacyStore = new FilePersonaStore({ dataDir });
    const legacy: Persona = {
      ...LEGACY_DAFEIYU_PERSONA,
      name: "阿橘",
      summary: "老用户定制的人格",
      updatedAt: "2026-11-01T00:00:00.000Z",
    };
    await legacyStore.save(legacy);

    const svc = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      legacyPersonaLoader: () => legacyStore.loadRaw(),
      heartbeatIntervalMs: 0,
    });
    const state = await svc.getState();

    expect(state.identity.originMode).toBe("legacy_imported");
    expect(state.identity.name).toBe("阿橘");
    expect(state.compatOverlay?.summary).toBe("老用户定制的人格");
    // 原文件保持不变
    await expect(legacyStore.loadRaw()).resolves.toEqual(legacy);
  });

  it("旧 persona.json 损坏时初始化明确报错，不静默忽略", async () => {
    const dataDir = await makeTempDir();
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, "persona.json"), "{invalid", "utf8");
    const legacyStore = new FilePersonaStore({ dataDir });

    const svc = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      legacyPersonaLoader: () => legacyStore.loadRaw(),
      heartbeatIntervalMs: 0,
    });
    await expect(svc.getState()).rejects.toThrow("人格文件不是有效 JSON");
  });

  it("后天人格演化拦截普通对话来源，合法演化写审计并可回滚", async () => {
    const dataDir = await makeTempDir();
    const clock = createClock("2026-12-01T00:00:00.000Z");
    const svc = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      now: clock.now,
      heartbeatIntervalMs: 0,
    });
    const initial = await svc.getState();

    await expect(
      svc.evolvePersonality({
        actor: "conversation_direct",
        reason: "聊天指令",
        evidenceIds: ["msg-1"],
        deltas: { humor: -0.02 },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN_PERSONALITY_SOURCE" });

    const evolved = await svc.evolvePersonality({
      actor: "experience_reflection",
      reason: "多次阅读科普后好奇心微升",
      evidenceIds: ["mem-read-1"],
      deltas: { curiosity: 0.02 },
    });
    expect(evolved.state.personality.current.curiosity).toBeCloseTo(
      initial.personality.baseline.curiosity + 0.02,
      4,
    );
    expect(evolved.state.personality.baseline).toEqual(initial.personality.baseline);

    const auditsBeforeRollback = await svc.listPersonalityAudits();
    expect(auditsBeforeRollback).toHaveLength(1);

    const rolled = await svc.rollbackPersonality({
      targetChangeId: evolved.audit.changeId,
      reason: "撤销误判反思",
    });
    expect(rolled.state.personality.current).toEqual(initial.personality.baseline);
    expect(rolled.audit.kind).toBe("rollback");

    const auditsAfterRollback = await svc.listPersonalityAudits();
    expect(auditsAfterRollback).toHaveLength(2);
    await expect(
      svc.rollbackPersonality({ targetChangeId: "not-exist", reason: "test" }),
    ).rejects.toBeInstanceOf(IndividualDomainError);
  });

  it("兼容 PersonaService 修改 summary/description 不影响数值 baseline/current", async () => {
    const dataDir = await makeTempDir();
    const svc = new IndividualService({
      stateStore: new FileIndividualStateStore({ dataDir }),
      auditStore: new FilePersonalityAuditStore({ dataDir }),
      heartbeatIntervalMs: 0,
    });
    const before = await svc.getState();
    const compat = new IndividualBackedPersonaService(svc);

    const updated = await compat.update({
      name: "青灯",
      summary: "安静观察者",
      description: "兼容文案正文",
    });
    expect(updated.name).toBe("青灯");
    expect(updated.summary).toBe("安静观察者");

    const after = await svc.getState();
    expect(after.identity.name).toBe("青灯");
    expect(after.personality.baseline).toEqual(before.personality.baseline);
    expect(after.personality.current).toEqual(before.personality.current);
  });
});
