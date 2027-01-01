import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileOnboardingStateStore } from "../../../src/adapters/persistence/file-onboarding-state-store.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

/** 创建临时数据目录。 */
async function makeDataDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kotana-onboarding-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("FileOnboardingStateStore", () => {
  it("写入后可以读回，并在重启后保留跳过状态", async () => {
    const dataDir = await makeDataDir();
    const store = new FileOnboardingStateStore({ dataDir });
    const document = {
      schemaVersion: 1 as const,
      steps: {
        provider: "done" as const,
        agent: "skipped" as const,
        firstChat: "pending" as const,
      },
      dismissed: false,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    await store.write(document);

    const restarted = new FileOnboardingStateStore({ dataDir });
    await expect(restarted.read()).resolves.toEqual(document);

    const raw = await readFile(join(dataDir, "onboarding.json"), "utf8");
    expect(raw).toContain('"agent": "skipped"');
  });

  it("兼容读取磁盘上包含旧 qq 字段的 onboarding.json", async () => {
    const dataDir = await makeDataDir();
    const store = new FileOnboardingStateStore({ dataDir });
    await writeFile(
      join(dataDir, "onboarding.json"),
      JSON.stringify({
        schemaVersion: 1,
        steps: {
          provider: "done",
          agent: "skipped",
          qq: "skipped",
          firstChat: "pending",
        },
        dismissed: false,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );

    const loaded = await store.read();
    expect(loaded).not.toBeNull();
    expect(loaded?.steps.provider).toBe("done");
    expect(loaded?.steps.agent).toBe("skipped");
    expect(loaded?.steps.firstChat).toBe("pending");
  });

  it("文件不存在时返回 null", async () => {
    const dataDir = await makeDataDir();
    const store = new FileOnboardingStateStore({ dataDir });

    await expect(store.read()).resolves.toBeNull();
  });

  it("损坏的 JSON 与无效结构都会显式报错", async () => {
    const dataDir = await makeDataDir();
    const store = new FileOnboardingStateStore({ dataDir });

    await writeFile(join(dataDir, "onboarding.json"), "{", "utf8");
    await expect(store.read()).rejects.toThrow("不是有效 JSON");

    await writeFile(
      join(dataDir, "onboarding.json"),
      JSON.stringify({ schemaVersion: 1, steps: {}, dismissed: false }),
      "utf8",
    );
    await expect(store.read()).rejects.toThrow("格式无效");
  });
});
