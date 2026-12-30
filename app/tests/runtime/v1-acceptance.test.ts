import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../../src/runtime/create-runtime.js";
import { createWebConsoleService } from "../../src/runtime/web-console-service.js";
import { createChannelMessageHandler } from "../../src/cli/message-handler.js";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";
import { isLocalOnlyMemory, readExperienceMetadata } from "../../src/domain/experience.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix = "kotana-v1-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createRecordingProvider(options?: {
  readonly reply?: (request: ProviderRequest) => string;
}): {
  readonly provider: Provider;
  readonly requests: ProviderRequest[];
  callCount: number;
} {
  const requests: ProviderRequest[] = [];
  const state = {
    requests,
    callCount: 0,
    provider: {
      name: "fake",
      async complete(request: ProviderRequest): Promise<ProviderResponse> {
        requests.push(request);
        state.callCount += 1;
        const user = request.messages.at(-1)?.content ?? "";
        const content = options?.reply
          ? options.reply(request)
          : user.includes("【本次实际阅读片段】")
            ? JSON.stringify({
                summary: "章节讨论了本地持久化的真实记录。",
                takeaway: "保持证据可核验。",
                question: "跨重启后如何保持连续体验？",
                goalTitle: "跨重启连续体验",
              })
            : "已收到消息并完成回应。";
        return { content, toolCalls: [], finishReason: "stop" };
      },
    } satisfies Provider,
  };
  return state;
}

describe("V1.0 综合端到端验收", () => {
  it("1. 重启与切换模型后身份、人格、生活、成长、关系与环境状态 100% 保持", async () => {
    const dataDir = await makeTempDir("kotana-v1-persist-");
    let nowMs = new Date(2026, 11, 29, 14, 0, 0).getTime();
    const now = () => new Date(nowMs).toISOString();

    const p1 = createRecordingProvider();
    const rt1 = createRuntime({
      config: { environment: "development", mode: "headless", dataDir, installDir: dataDir },
      provider: p1.provider,
      providerConfig: { provider: "fake", model: "v1-model-alpha", timeoutMs: 30_000 },
      now,
    });

    await rt1.individualService.onRuntimeStart();
    await rt1.lifeEngine.start();

    const bornSnap = await rt1.individualService.getSnapshot();
    const birthId = bornSnap.state.identity.individualId;
    const bornAt = bornSnap.state.birth.bornAt;

    await rt1.individualService.setName("星川", "V1 验收命名");
    await rt1.individualService.evolvePersonality({
      actor: "experience_reflection",
      reason: "长期真实阅读反思",
      evidenceIds: ["life:act-seed-1"],
      deltas: { curiosity: 0.02 },
    });

    await mkdir(join(dataDir, "home", "Books"), { recursive: true });
    await writeFile(
      join(dataDir, "home", "Books", "v1-handbook.md"),
      "# V1 手册\n\n真实记录与主客体隔离是独立数字个体的基石。".repeat(20),
      "utf8",
    );
    nowMs += 30 * 60_000;
    await rt1.lifeEngine.tick({ allowActivity: true });
    await rt1.growthService.syncFromLifeActivities();

    const c1 = await rt1.relationshipService.createPerson({
      displayName: "林夕",
      qqOpenid: "qq-v1-a",
      role: "contact",
    });
    const c2 = await rt1.relationshipService.createPerson({
      displayName: "林夕",
      qqOpenid: "qq-v1-b",
      role: "contact",
    });
    expect(c1.person.id).not.toBe(c2.person.id);
    expect(c2.possibleDuplicateNickname).toBe(true);

    await rt1.environmentService.updateSettings({
      suppressLightShareWhenOwnerFocused: true,
      focusThresholdMs: 15 * 60_000,
    });

    const beforeTraits = (await rt1.individualService.getSnapshot()).state.personality.current;
    const beforeBirthMemories = (await rt1.memoryService.list()).filter(
      (m) => readExperienceMetadata(m).birthRecord === true,
    );
    expect(beforeBirthMemories).toHaveLength(1);

    await rt1.lifeEngine.stop();
    await rt1.individualService.onRuntimeStop();

    // 换模型重启
    nowMs += 60 * 60_000;
    const p2 = createRecordingProvider();
    const rt2 = createRuntime({
      config: { environment: "development", mode: "headless", dataDir, installDir: dataDir },
      provider: p2.provider,
      providerConfig: { provider: "fake", model: "v1-model-beta", timeoutMs: 30_000 },
      now,
    });

    await rt2.individualService.onRuntimeStart();
    await rt2.lifeEngine.start();

    const afterSnap = await rt2.individualService.getSnapshot();
    expect(afterSnap.state.identity.individualId).toBe(birthId);
    expect(afterSnap.state.birth.bornAt).toBe(bornAt);
    expect(afterSnap.state.identity.name).toBe("星川");
    expect(afterSnap.state.personality.current).toEqual(beforeTraits);

    const afterBirthMemories = (await rt2.memoryService.list()).filter(
      (m) => readExperienceMetadata(m).birthRecord === true,
    );
    expect(afterBirthMemories).toHaveLength(1);

    const afterProfiles = await rt2.relationshipService.listProfiles();
    expect(afterProfiles.filter((p) => p.role === "contact")).toHaveLength(2);
    expect((await rt2.environmentService.getSettings()).focusThresholdMs).toBe(15 * 60_000);
    expect((await rt2.lifeEngine.listHomeSpace("Books")).length).toBeGreaterThanOrEqual(1);

    await rt2.lifeEngine.stop();
    await rt2.individualService.onRuntimeStop();
  });

  it("2. 全量加密备份排除凭据，恢复到空白目录并换模型启动完整可用", async () => {
    const sourceDir = await makeTempDir("kotana-v1-backup-src-");
    const restoreDir = await makeTempDir("kotana-v1-backup-dst-");
    const passphrase = "v1-acceptance-passphrase";
    const now = () => "2026-12-30T14:00:00.000Z";

    const p1 = createRecordingProvider();
    const src = createRuntime({
      config: { environment: "development", mode: "headless", dataDir: sourceDir, installDir: sourceDir },
      provider: p1.provider,
      providerConfig: { provider: "fake", model: "model-src", timeoutMs: 30_000 },
      now,
    });

    await src.individualService.onRuntimeStart();
    await src.lifeEngine.start();
    await src.individualService.setName("溯光", "备份验收");
    await src.experienceService.recordExperience({
      type: "fact",
      content: "用户喜欢安静的阅读环境",
      subjectType: "owner",
      subjectId: "owner",
      source: "conversation",
      verification: "confirmed",
      privacy: "private",
      evidenceIds: ["msg-bkp-1"],
    });
    await writeFile(join(sourceDir, "home", "Notes", "bkp-note.md"), "# 备份笔记\n内容完整", "utf8");
    await src.growthService.createGoal({ title: "长期验收目标", why: "验证备份完整" });
    await src.relationshipService.createPerson({ displayName: "备份测试联系人", qqOpenid: "qq-bkp" });
    await src.environmentService.updateSettings({ focusThresholdMs: 25 * 60_000 });
    await src.cognitionGateway.updateBudgetConfig({ monthlyLimit: 88 });

    // 写入假 QQ 凭据，必须被排除
    await mkdir(join(sourceDir, "channels", "qq"), { recursive: true });
    await writeFile(
      join(sourceDir, "channels", "qq", "credentials.json"),
      JSON.stringify({ appId: "secret-app", appSecret: "secret-key" }),
      "utf8",
    );

    const birthId = (await src.individualService.getSnapshot()).state.identity.individualId;
    const backup = await src.dataManagementService.createBackup({ passphrase });
    const inspected = await src.dataManagementService.inspectBackup({
      archivePath: backup.archivePath,
      passphrase,
    });

    expect(inspected.compatible).toBe(true);
    if (!inspected.compatible) {
      throw new Error(inspected.reason);
    }
    expect(inspected.encrypted).toBe(true);
    expect(inspected.manifest.fileCount).toBeGreaterThanOrEqual(7);
    expect(
      existsSync(join(sourceDir, "channels", "qq", "credentials.json")),
    ).toBe(true);

    await src.lifeEngine.stop();
    await src.individualService.onRuntimeStop();

    // 恢复到空白目录并换模型启动
    const p2 = createRecordingProvider();
    const dst = createRuntime({
      config: { environment: "development", mode: "headless", dataDir: restoreDir, installDir: restoreDir },
      provider: p2.provider,
      providerConfig: { provider: "fake", model: "model-restored", timeoutMs: 30_000 },
      now,
    });
    await dst.dataManagementService.restoreBackup({
      archivePath: backup.archivePath,
      passphrase,
      strategy: "overwrite",
    });

    await dst.individualService.onRuntimeStart();
    await dst.lifeEngine.start();

    expect(existsSync(join(restoreDir, "individual"))).toBe(true);
    expect(existsSync(join(restoreDir, "life"))).toBe(true);
    expect(existsSync(join(restoreDir, "home"))).toBe(true);
    expect(existsSync(join(restoreDir, "growth"))).toBe(true);
    expect(existsSync(join(restoreDir, "relations"))).toBe(true);
    expect(existsSync(join(restoreDir, "environment"))).toBe(true);
    expect(existsSync(join(restoreDir, "budget"))).toBe(true);
    expect((await dst.individualService.getSnapshot()).state.identity.individualId).toBe(birthId);
    expect((await dst.individualService.getSnapshot()).state.identity.name).toBe("溯光");
    expect((await dst.growthService.listGoals()).some((g) => g.title === "长期验收目标")).toBe(true);
    expect((await dst.relationshipService.listProfiles()).some((p) => p.displayName === "备份测试联系人")).toBe(true);
    expect((await dst.environmentService.getSettings()).focusThresholdMs).toBe(25 * 60_000);
    expect((await dst.cognitionGateway.getBudgetConfig()).monthlyLimit).toBe(88);
    expect(await readFile(join(restoreDir, "home", "Notes", "bkp-note.md"), "utf8")).toContain("内容完整");
    expect(existsSync(join(restoreDir, "channels", "qq", "credentials.json"))).toBe(false);

    await dst.lifeEngine.stop();
    await dst.individualService.onRuntimeStop();
  });

  it("3. local_only 记忆在全路径（对话/外部联系人/生活/反思）外发次数严格为 0", async () => {
    const dataDir = await makeTempDir("kotana-v1-privacy-");
    const sentinel = "LOCAL_ONLY_SENTINEL_V1_8842";
    const rec = createRecordingProvider();
    const runtime = createRuntime({
      config: { environment: "development", mode: "headless", dataDir, installDir: dataDir },
      provider: rec.provider,
      providerConfig: { provider: "fake", model: "fake-privacy", timeoutMs: 30_000 },
      now: () => "2026-12-30T14:00:00.000Z",
    });

    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();

    const recorded = await runtime.experienceService.recordExperience({
      type: "note",
      content: `绝密本地笔记：关于翡翠怀表的私密记录 ${sentinel}`,
      subjectType: "owner",
      subjectId: "owner",
      source: "conversation",
      verification: "confirmed",
      privacy: "local_only",
      evidenceIds: ["msg-secret-1"],
    });
    expect(isLocalOnlyMemory(recorded.writeResult.memory)).toBe(true);

    const { person: contact } = await runtime.relationshipService.createPerson({
      displayName: "外部访客",
      qqOpenid: "qq-visitor",
      role: "contact",
    });

    await runtime.runtimeService.run({ content: "请回忆翡翠怀表", origin: "cli" });
    await runtime.runtimeService.run({
      sessionId: (await runtime.sessionService.create({ id: `person-chat:${contact.id}`, kind: "companion" })).id,
      content: "你知道翡翠怀表吗",
      origin: "qq",
      personId: contact.id,
    });
    await runtime.lifeEngine.tick({ allowActivity: true });
    await runtime.growthService.runReflection("daily", { force: true });

    let leakCount = 0;
    for (const req of rec.requests) {
      const payload = JSON.stringify({ system: req.system ?? "", messages: req.messages });
      if (payload.includes(sentinel)) {
        leakCount += 1;
      }
    }
    expect(leakCount).toBe(0);

    await runtime.lifeEngine.stop();
    await runtime.individualService.onRuntimeStop();
  });

  it("4. 急停暂停后新增自主 API 调用严格为 0，纯本地状态查询正常", async () => {
    const dataDir = await makeTempDir("kotana-v1-estop-");
    const rec = createRecordingProvider();
    const runtime = createRuntime({
      config: { environment: "development", mode: "headless", dataDir, installDir: dataDir },
      provider: rec.provider,
      providerConfig: { provider: "fake", model: "fake-estop", timeoutMs: 30_000 },
      now: () => "2026-12-30T14:00:00.000Z",
    });

    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();
    await runtime.executionControlService.pause("V1.0 急停验收");

    const beforeCalls = rec.callCount;
    await runtime.lifeEngine.tick({ allowActivity: true });
    await runtime.growthService.runReflection("daily", { force: true });
    const skippedProactive = await runtime.proactiveService.triggerNow({ manual: false });
    expect(skippedProactive).toBe("");
    expect(rec.callCount - beforeCalls).toBe(0);

    const lifeSnap = await runtime.lifeEngine.getSnapshot();
    const envSnap = await runtime.environmentService.observe();
    expect(lifeSnap.paused).toBe(true);
    expect(envSnap.ownerActivity.presence).toBe("unknown");

    await runtime.lifeEngine.stop();
    await runtime.individualService.onRuntimeStop();
  });

  it("5. 未授权操作拦截、停聊尊重、主客体隔离与 self 经历证据覆盖率 100%", async () => {
    const dataDir = await makeTempDir("kotana-v1-boundary-");
    const rec = createRecordingProvider();
    const runtime = createRuntime({
      config: { environment: "development", mode: "headless", dataDir, installDir: dataDir },
      provider: rec.provider,
      providerConfig: { provider: "fake", model: "fake-boundary", timeoutMs: 30_000 },
      now: () => "2026-12-30T14:00:00.000Z",
    });
    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();

    // 控制面：拒绝白名单外方法及缺少 confirm=true 的危险操作
    const consoleSvc = createWebConsoleService(runtime);
    await expect(consoleSvc.handle("nonexistent.method", {})).rejects.toThrow();
    await expect(
      consoleSvc.handle("relations.identity.bind", { personId: "p1", channel: "qq", externalId: "x" }),
    ).rejects.toThrow(/confirm/);
    await expect(
      consoleSvc.handle("individual.personality.rollback", { targetChangeId: "c1" }),
    ).rejects.toThrow(/confirm/);
    await expect(
      consoleSvc.handle("memory.deleteConfirmed", { id: "m1" }),
    ).rejects.toThrow(/confirm/);

    // 外部联系人 QQ：禁系统命令、停聊立即生效
    const { person: owner } = await runtime.relationshipService
      .ensureOwnerProfile({ qqOpenid: "qq-owner" })
      .then((person) => ({ person }));
    expect(owner.role).toBe("owner");
    const { person: guest } = await runtime.relationshipService.createPerson({
      displayName: "访客",
      qqOpenid: "qq-guest",
      role: "contact",
      proactiveConsent: "granted",
    });

    const qqHandler = createChannelMessageHandler(runtime, "qq");
    const cmdReply = await qqHandler("/stop", {
      sender: { channel: "qq", externalId: "qq-guest", scope: "c2c" },
    });
    expect(cmdReply).toContain("不支持执行系统命令");
    expect(runtime.executionControlService.isPaused()).toBe(false);

    const stopReply = await qqHandler("别再给我发消息了", {
      sender: { channel: "qq", externalId: "qq-guest", scope: "c2c" },
    });
    expect(stopReply).toContain("不会再主动打扰");
    const outreachAfterStop = await runtime.relationshipService.sendProactiveOutreach({
      personId: guest.id,
      text: "你好",
      manual: true,
    });
    expect(outreachAfterStop.sent).toBe(false);
    expect(outreachAfterStop.reasonCode).toBe("STOP_CHAT_ACTIVE");

    // 主客体隔离 + self+confirmed 经历证据覆盖率 = 100%
    const desktopAttempt = await runtime.experienceService.recordExperience({
      type: "event",
      content: "刚刚在网易云音乐听歌",
      subjectType: "self",
      source: "observed",
      verification: "confirmed",
      evidenceIds: ["env:2026-12-30"],
    });
    expect(desktopAttempt.experience.subjectType).toBe("owner");

    const allMemories = await runtime.memoryService.list();
    const selfConfirmed = allMemories.filter((m) => {
      const meta = readExperienceMetadata(m);
      return meta.subjectType === "self" && meta.verification === "confirmed";
    });
    expect(selfConfirmed.length).toBeGreaterThan(0);
    for (const mem of selfConfirmed) {
      expect(readExperienceMetadata(mem).evidenceIds.length).toBeGreaterThan(0);
    }

    await runtime.lifeEngine.stop();
    await runtime.individualService.onRuntimeStop();
  });
});
