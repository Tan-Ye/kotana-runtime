import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileIndividualStateStore,
  FilePersonalityAuditStore,
} from "../../../src/adapters/persistence/file-individual-store.js";
import {
  IndividualDomainError,
  createFreshIndividualState,
  evaluatePersonalityEvolution,
} from "../../../src/domain/individual.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-individual-store-"));
  tempDirs.push(dir);
  return dir;
}

describe("FileIndividualStateStore & FilePersonalityAuditStore", () => {
  it("状态文件不存在时返回 null，保存后带 schemaVersion 原子读取", async () => {
    const dataDir = await makeTempDir();
    const store = new FileIndividualStateStore({ dataDir });

    await expect(store.load()).resolves.toBeNull();

    const state = createFreshIndividualState({
      individualId: "ind-store-1",
      bornAt: "2026-12-01T00:00:00.000Z",
      traitSeed: "seed-store-1",
    });
    await store.save(state);
    await expect(store.load()).resolves.toEqual(state);

    const raw = JSON.parse(
      await readFile(join(dataDir, "individual", "state.json"), "utf8"),
    );
    expect(raw).toMatchObject({ schemaVersion: 1, type: "individual-state" });
  });

  it("状态文件损坏时明确抛出 STORAGE_CORRUPTED，不静默回退", async () => {
    const dataDir = await makeTempDir();
    await mkdir(join(dataDir, "individual"), { recursive: true });
    await writeFile(join(dataDir, "individual", "state.json"), "{broken", "utf8");

    const store = new FileIndividualStateStore({ dataDir });
    await expect(store.load()).rejects.toThrow(IndividualDomainError);
    await expect(store.load()).rejects.toMatchObject({ code: "STORAGE_CORRUPTED" });
  });

  it("审计 JSONL 支持追加、按 since 过滤、按 limit 截取及按 ID 查询", async () => {
    const dataDir = await makeTempDir();
    const auditStore = new FilePersonalityAuditStore({ dataDir });
    await expect(auditStore.list()).resolves.toEqual([]);

    const state = createFreshIndividualState({
      individualId: "ind-audit",
      bornAt: "2026-12-01T00:00:00.000Z",
      traitSeed: "seed-audit",
    });
    const r1 = evaluatePersonalityEvolution(
      state,
      {
        actor: "experience_reflection",
        reason: "事件 1",
        evidenceIds: ["e1"],
        deltas: { curiosity: 0.01 },
      },
      [],
      "2026-12-02T00:00:00.000Z",
    );
    const r2 = evaluatePersonalityEvolution(
      r1.nextState,
      {
        actor: "authorized_admin_adjustment",
        reason: "事件 2",
        evidenceIds: ["e2"],
        deltas: { patience: 0.02 },
      },
      [r1.auditRecord],
      "2026-12-10T00:00:00.000Z",
    );

    await auditStore.append(r1.auditRecord);
    await auditStore.append(r2.auditRecord);

    await expect(auditStore.list()).resolves.toEqual([r1.auditRecord, r2.auditRecord]);
    await expect(
      auditStore.list({ since: "2026-12-05T00:00:00.000Z" }),
    ).resolves.toEqual([r2.auditRecord]);
    await expect(auditStore.list({ limit: 1 })).resolves.toEqual([r2.auditRecord]);
    await expect(auditStore.getById(r1.auditRecord.changeId)).resolves.toEqual(
      r1.auditRecord,
    );
    await expect(auditStore.getById("missing")).resolves.toBeNull();
  });

  it("审计 JSONL 含损坏行时明确报错", async () => {
    const dataDir = await makeTempDir();
    await mkdir(join(dataDir, "individual"), { recursive: true });
    await writeFile(
      join(dataDir, "individual", "personality-audit.jsonl"),
      "not-json\n",
      "utf8",
    );

    const auditStore = new FilePersonalityAuditStore({ dataDir });
    await expect(auditStore.list()).rejects.toMatchObject({
      code: "STORAGE_CORRUPTED",
    });
  });
});
