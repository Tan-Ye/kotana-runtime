import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Provider, ProviderRequest, ProviderResponse } from "../../src/ports/provider.js";
import { createRuntime } from "../../src/runtime/create-runtime.js";
import { CallbackProactiveChannel } from "companion-presence/adapters";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("Stage 4 72 小时无人值守加速模拟", () => {
  it("连续 72 小时稳定运行、无死循环、预算 ≤ ¥100、证据链完整且对话回答完全可印证", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-life-72h-"));
    tempDirs.push(dataDir);

    let nowMs = new Date(2026, 11, 26, 9, 0, 0).getTime();
    const now = () => new Date(nowMs).toISOString();

    const sharedMessages: string[] = [];
    let chatSystemPrompt = "";
    const fakeProvider: Provider = {
      name: "fake",
      async complete(request: ProviderRequest): Promise<ProviderResponse> {
        if (request.metadata?.["purpose"] === "chat" && request.system) {
          chatSystemPrompt = request.system;
        }
        const user = request.messages.at(-1)?.content ?? "";
        let content: string;
        if (user.includes("【本次实际阅读片段】")) {
          content = JSON.stringify({
            summary: "这一段讨论了持续性与本地真实记录。",
            takeaway: "每一步进展都应当写入本地文件并关联证据。",
            question: "如何让跨日探索保持连续而不陷入重复？",
            goalTitle: "跨日探索连续性",
          });
        } else if (user.includes("当前探索目标")) {
          content =
            "思考笔记：可以通过活动冷却、滑动窗口重复惩罚与因果链目标来保持连续性。";
        } else if (user.includes("今日实际已完成的活动")) {
          content = "今日日记：基于真实活动记录，推进了阅读与笔记整理。";
        } else {
          content =
            "这几天我主要在个人空间里读了本地书、写了笔记和日记，也有好好休息。";
        }
        return { content, toolCalls: [], finishReason: "stop" };
      },
    };

    const runtime = createRuntime({
      config: {
        environment: "development",
        mode: "headless",
        dataDir,
        installDir: dataDir,
      },
      provider: fakeProvider,
      providerConfig: {
        provider: "fake",
        model: "fake-model",
        timeoutMs: 30_000,
      },
      proactiveChannels: [
        new CallbackProactiveChannel({
          id: "qq",
          isAvailable: () => true,
          send: async (text) => {
            sharedMessages.push(text);
          },
        }),
      ],
      now,
    });

    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();

    // 放入一本足够读几天的本地书
    const chapters = Array.from(
      { length: 8 },
      (_, idx) =>
        `## 第${idx + 1}章 持续演进\n\n` +
        `第 ${idx + 1} 章探讨独立数字个体如何在本地空间真实地积累经验、记录笔记与保持边界。`.repeat(12),
    ).join("\n\n");
    await writeFile(
      join(dataDir, "home", "Books", "kotana-journey.md"),
      `# 独立个体旅程\n\n${chapters}`,
      "utf8",
    );

    // 模拟 72 小时无人值守，每 30 分钟推进一个周期（共 144 个 tick）
    const totalTicks = 72 * 2;
    let pausedAtMidpoint = false;

    for (let step = 1; step <= totalTicks; step += 1) {
      nowMs += 30 * 60_000;

      // 第 24 小时模拟一次暂停与恢复
      if (step === 48 && !pausedAtMidpoint) {
        pausedAtMidpoint = true;
        await runtime.executionControlService.pause("巡检暂停");
        const pausedTick = await runtime.lifeEngine.tick({ allowActivity: true });
        expect(pausedTick.activity).toBeUndefined();
        await runtime.executionControlService.resume();
        continue;
      }

      // 第 48 小时模拟一次安全停机与重启
      if (step === 96) {
        await runtime.lifeEngine.stop();
        nowMs += 2 * 3_600_000; // 模拟停机离线 2 小时
        await runtime.lifeEngine.start();
        continue;
      }

      await runtime.lifeEngine.tick({
        allowActivity: true,
        explorationSeed: ((step * 37) % 100) / 100,
      });
    }

    const activities = await runtime.lifeEngine.listActivities({ limit: 200 });
    const completed = activities.filter((item) => item.status === "completed");
    const failed = activities.filter((item) => item.status === "failed");

    expect(completed.length).toBeGreaterThanOrEqual(8);
    expect(failed).toHaveLength(0);

    // 覆盖多类闭环活动（非单一活动死循环）
    const distinctKinds = new Set(completed.map((item) => item.kind));
    expect(distinctKinds.has("read_book")).toBe(true);
    expect(distinctKinds.has("write_note") || distinctKinds.has("write_diary")).toBe(true);
    expect(distinctKinds.has("rest")).toBe(true);

    // 每条产出文件的活动都真实落盘且具备证据 ID
    const homeFiles = await runtime.lifeEngine.listHomeSpace();
    const homeFileSet = new Set(homeFiles.map((file) => file.relativePath));
    for (const act of completed) {
      expect(act.evidenceIds.length).toBeGreaterThan(0);
      for (const file of act.outputFiles) {
        expect(homeFileSet.has(file)).toBe(true);
      }
    }

    // 预算严格受控（≤ ¥100）
    const budgetStatus = await runtime.budgetService.getStatus();
    expect(budgetStatus.effectiveSpent).toBeLessThanOrEqual(100);
    expect(budgetStatus.waterline).not.toBe("exhausted");

    // 72 小时后向她提问「这几天干了什么？」，验证系统提示注入的近期活动全部来自真实记录
    const reply = await runtime.runtimeService.run({
      content: "这几天你干了什么？",
      origin: "cli",
    });
    expect(reply.response.content).toBeTruthy();
    expect(chatSystemPrompt).toContain("近 72 小时真实已完成的自主活动");
    expect(chatSystemPrompt).toContain("Notes/");
    expect(chatSystemPrompt).toContain("绝不能说成已完成");
    expect(
      completed.some(
        (act) =>
          act.kind === "read_book" &&
          act.evidenceIds.some((id) => id.includes("kotana-journey")),
      ),
    ).toBe(true);

    // 轻分享遵守每日上限（3 天最多 9 次）
    expect(sharedMessages.length).toBeGreaterThan(0);
    expect(sharedMessages.length).toBeLessThanOrEqual(9);

    await runtime.lifeEngine.stop();
    await runtime.individualService.onRuntimeStop();
  }, 30_000);
});
