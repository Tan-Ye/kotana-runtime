import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore } from "persistent-memory/adapters";
import { ExperienceService } from "../../src/application/experience-service.js";
import { ControlPlaneService } from "../../src/control-plane/control-plane-service.js";
import type { ControlAuditEntry } from "../../src/control-plane/audit.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
  readExperienceMetadata,
} from "../../src/domain/experience.js";
import type { RuntimeComponents } from "../../src/runtime/create-runtime.js";
import { createWebConsoleService } from "../../src/runtime/web-console-service.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("WebConsoleService Stage 2 memory.* 经历治理接口", () => {
  it("支持冲突查询/裁决、降权、隐私切换、归档摘要与 confirm=true 确认删除", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kotana-wc-exp-"));
    mkdirSync(join(dir, "steward"), { recursive: true });
    tempDirs.push(dir);

    const auditEntries: ControlAuditEntry[] = [];
    const controlPlane = new ControlPlaneService({
      audit: {
        append: async (entry) => {
          auditEntries.push(entry);
        },
        readAll: async () => [...auditEntries],
      },
    });
    const memoryStore = new FileMemoryStore({ dataDir: dir });
    const memoryService = new MemoryService({ memoryStore });
    const memoryWriter = new MemoryWriter({
      memoryService,
      scopeKey: getExperienceScopeKey,
      resolveTopicConflict: createExperienceTopicConflictResolver(),
    });
    const experienceService = new ExperienceService({
      memoryService,
      memoryWriter,
    });
    const runtime = {
      config: { dataDir: dir },
      controlPlane,
      memoryService,
      memoryWriter,
      experienceService,
    } as unknown as RuntimeComponents;
    const service = createWebConsoleService(runtime);

    const a = await experienceService.recordExperience({
      type: "fact",
      content: "用户常住北京",
      topicKey: "user.city",
      subjectType: "owner",
      source: "conversation",
      verification: "confirmed",
      confidence: 0.9,
      evidenceIds: ["session:1"],
    });
    const b = await experienceService.recordExperience({
      type: "fact",
      content: "猜测用户可能去天津",
      topicKey: "user.city",
      subjectType: "owner",
      source: "inference",
      verification: "unverified",
      confidence: 0.4,
      evidenceIds: ["session:2"],
    });

    const conflicts = (await service.handle("memory.conflicts.list", null)) as readonly {
      id: string;
    }[];
    expect(conflicts).toHaveLength(2);

    await service.handle("memory.resolveConflict", {
      winnerId: a.writeResult.memory.id,
      loserIds: [b.writeResult.memory.id],
      reason: "用户确认",
    });
    expect(
      (await service.handle("memory.conflicts.list", null)) as readonly unknown[],
    ).toHaveLength(0);

    const demoted = (await service.handle("memory.demote", {
      id: a.writeResult.memory.id,
      reason: "临时降低权重",
    })) as Awaited<ReturnType<MemoryService["get"]>>;
    expect(readExperienceMetadata(demoted!).forgetting?.stage).toBe("demoted");

    const priv = (await service.handle("memory.privacy.set", {
      id: a.writeResult.memory.id,
      privacy: "local_only",
    })) as Awaited<ReturnType<MemoryService["get"]>>;
    expect(readExperienceMetadata(priv!).privacy).toBe("local_only");

    const summarized = (await service.handle("memory.summarizeArchive", {
      memoryIds: [a.writeResult.memory.id],
      reason: "归档整理",
    })) as { summary: { id: string }; privacy: string };
    expect(summarized.privacy).toBe("local_only");

    await expect(
      service.handle("memory.deleteConfirmed", {
        id: summarized.summary.id,
      }),
    ).rejects.toThrow("confirm=true");
    expect(auditEntries.at(-1)?.outcome).toBe("confirmation-required");

    await expect(
      service.handle("memory.deleteConfirmed", {
        id: summarized.summary.id,
        confirm: true,
      }),
    ).resolves.toBe(true);
    expect(await memoryService.get(summarized.summary.id)).toBeNull();
  });
});
