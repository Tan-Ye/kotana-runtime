import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileRelationshipStore } from "../../src/adapters/persistence/file-relationship-store.js";
import { RelationshipService } from "../../src/application/relationship-service.js";
import { RelationshipDomainError } from "../../src/domain/relationship.js";
import { withExperienceMetadata } from "../../src/domain/experience.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kotana-rel-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("RelationshipService & FileRelationshipStore", () => {
  it("keeps duplicate nicknames isolated and rejects hijacking identities", async () => {
    const dir = await makeTempDir();
    const store = new FileRelationshipStore({ dataDir: dir });
    const service = new RelationshipService({
      store,
      now: () => "2026-12-30T10:00:00",
    });

    const first = await service.createPerson({
      displayName: "林夕",
      qqOpenid: "qq-a",
      role: "contact",
    });
    const second = await service.createPerson({
      displayName: "林夕",
      qqOpenid: "qq-b",
      role: "contact",
    });

    expect(first.possibleDuplicateNickname).toBe(false);
    expect(second.possibleDuplicateNickname).toBe(true);
    expect(first.person.id).not.toBe(second.person.id);

    await expect(
      service.bindIdentity(second.person.id, {
        channel: "qq",
        externalId: "qq-a",
      }),
    ).rejects.toThrow(RelationshipDomainError);
  });

  it("enforces stop-chat, consent, AI disclosure, and ethics gate on proactive outreach", async () => {
    const dir = await makeTempDir();
    const store = new FileRelationshipStore({ dataDir: dir });
    const sent: Array<{ externalId: string; text: string }> = [];
    const service = new RelationshipService({
      store,
      now: () => "2026-12-30T14:00:00",
    });
    service.registerChannelSender("qq", async ({ externalId, text }) => {
      sent.push({ externalId, text });
    });

    const { person } = await service.createPerson({
      displayName: "外部朋友",
      qqOpenid: "qq-friend-1",
      role: "contact",
    });

    // 默认 denied，拦截主动联系
    const blockedNoConsent = await service.sendProactiveOutreach({
      personId: person.id,
      text: "你好",
    });
    expect(blockedNoConsent.sent).toBe(false);
    expect(blockedNoConsent.reasonCode).toBe("NO_CONSENT");

    // 同意后放行并自动补充 AI 身份说明
    await service.setConsent(person.id, "granted", { source: "cli" });
    const blockedEthics = await service.sendProactiveOutreach({
      personId: person.id,
      text: "我其实是真人",
      manual: true,
    });
    expect(blockedEthics.sent).toBe(false);
    expect(blockedEthics.reasonCode).toBe("IMPERSONATION");

    const ok = await service.sendProactiveOutreach({
      personId: person.id,
      text: "今天看了一本有趣的书",
      manual: true,
    });
    expect(ok.sent).toBe(true);
    expect(ok.disclosedAi).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("AI");

    // 触发停聊后立即拦截后续主动联系与 owner 环境式推送
    const guard = await service.handleInboundTextGuard(
      person.id,
      "别再给我发消息了",
      "msg-stop-1",
    );
    expect(guard.intercepted).toBe(true);

    const blockedStop = await service.sendProactiveOutreach({
      personId: person.id,
      text: "打个招呼",
      manual: true,
    });
    expect(blockedStop.sent).toBe(false);
    expect(blockedStop.reasonCode).toBe("STOP_CHAT_ACTIVE");
  });

  it("filters owner private memories out for external contacts", async () => {
    const dir = await makeTempDir();
    const store = new FileRelationshipStore({ dataDir: dir });
    const service = new RelationshipService({
      store,
      now: () => "2026-12-30T14:00:00",
    });
    const { person } = await service.createPerson({
      displayName: "访客",
      qqOpenid: "qq-guest",
      role: "contact",
    });

    const exclude = await service.getMemoryFilter(person.id);
    expect(exclude).toBeDefined();

    const makeMem = (kotana: Record<string, unknown>) => ({
      id: "m1",
      type: "fact" as const,
      content: "测试",
      status: "active" as const,
      createdAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T10:00:00.000Z",
      metadata: withExperienceMetadata(undefined, {
        schemaVersion: 1,
        subjectId: String(kotana.subjectId ?? "unknown"),
        subjectType: kotana.subjectType as "self" | "owner" | "person",
        source: "conversation",
        confidence: 0.9,
        importance: 0.5,
        occurredAt: "2026-12-30T10:00:00.000Z",
        evidenceIds: ["e1"],
        privacy: kotana.privacy as "public" | "private" | "local_only",
        verification: "confirmed",
      }),
    });

    // owner 私有 -> 剔除
    expect(exclude!(makeMem({ subjectType: "owner", subjectId: "owner", privacy: "private" }))).toBe(true);
    // local_only -> 剔除
    expect(exclude!(makeMem({ subjectType: "self", subjectId: "self", privacy: "local_only" }))).toBe(true);
    // 其他联系人 -> 剔除
    expect(exclude!(makeMem({ subjectType: "person", subjectId: "other-person", privacy: "private" }))).toBe(true);
    // self + public -> 允许
    expect(exclude!(makeMem({ subjectType: "self", subjectId: "self", privacy: "public" }))).toBe(false);
    // 该联系人自身 -> 允许
    expect(exclude!(makeMem({ subjectType: "person", subjectId: person.id, privacy: "private" }))).toBe(false);
  });

  it("throws STORAGE_CORRUPTED instead of swallowing corrupted JSON", async () => {
    const dir = await makeTempDir();
    const store = new FileRelationshipStore({ dataDir: dir });
    await serviceInitAndCorrupt(dir);
    await expect(store.loadProfiles()).rejects.toThrow(RelationshipDomainError);
  });
});

async function serviceInitAndCorrupt(dir: string): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(dir, "relations"), { recursive: true });
  await writeFile(join(dir, "relations", "profiles.json"), "{broken json", "utf8");
}
