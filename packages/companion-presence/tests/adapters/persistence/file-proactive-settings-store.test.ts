import { describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileProactiveSettingsStore } from "../../../src/adapters/persistence/file-proactive-settings-store.js";
import { DEFAULT_PROACTIVE_SETTINGS } from "../../../src/domain/proactive.js";

/** 创建临时数据目录。 */
async function makeDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "companion-proactive-"));
}

describe("FileProactiveSettingsStore", () => {
  it("文件不存在时默认关闭", async () => {
    const store = new FileProactiveSettingsStore({
      dataDir: await makeDataDir(),
    });

    await expect(store.load()).resolves.toEqual(DEFAULT_PROACTIVE_SETTINGS);
  });

  it("保存后重新读取开关、间隔、触发时间与投递记录", async () => {
    const dataDir = await makeDataDir();
    const store = new FileProactiveSettingsStore({ dataDir });
    const settings = {
      enabled: true,
      intervalMinutes: 45,
      lastTriggeredAt: "2026-12-08T08:00:00.000Z",
      lastDelivery: {
        deliveredAt: "2026-12-08T08:00:00.000Z",
        channel: "qq" as const,
        attempts: [
          { channel: "qq" as const, status: "sent" as const },
        ],
      },
    };

    await store.save(settings);

    await expect(store.load()).resolves.toEqual(settings);
  });

  it("文件损坏或字段越界时明确报错", async () => {
    const dataDir = await makeDataDir();
    await writeFile(join(dataDir, "proactive.json"), "[]", "utf8");
    const store = new FileProactiveSettingsStore({ dataDir });

    await expect(store.load()).rejects.toThrow("主动关心设置格式无效");

    await writeFile(
      join(dataDir, "proactive.json"),
      JSON.stringify({
        schemaVersion: 1,
        type: "proactive",
        settings: { enabled: true, intervalMinutes: 1 },
      }),
      "utf8",
    );
    await expect(store.load()).rejects.toThrow("主动关心设置格式无效");

    await writeFile(
      join(dataDir, "proactive.json"),
      JSON.stringify({
        schemaVersion: 1,
        type: "proactive",
        settings: {
          enabled: true,
          intervalMinutes: 30,
          lastTriggeredAt: "not-a-date",
        },
      }),
      "utf8",
    );
    await expect(store.load()).rejects.toThrow("主动关心设置格式无效");
  });
});
