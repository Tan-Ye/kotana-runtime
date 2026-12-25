import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileProactiveActivityStore } from "../../../src/adapters/persistence/file-proactive-activity-store.js";

/** 创建临时数据目录。 */
async function makeDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "companion-activity-"));
}

describe("FileProactiveActivityStore", () => {
  it("没有记录时返回 null", async () => {
    const store = new FileProactiveActivityStore({
      dataDir: await makeDataDir(),
    });

    await expect(store.load()).resolves.toBeNull();
  });

  it("后一次活跃覆盖前一次，并持久化渠道与时间", async () => {
    const dataDir = await makeDataDir();
    const store = new FileProactiveActivityStore({ dataDir });

    await store.touch("qq", "2026-12-08T08:00:00.000Z");
    await store.touch("web", "2026-12-08T09:00:00.000Z");

    await expect(store.load()).resolves.toEqual({
      channel: "web",
      at: "2026-12-08T09:00:00.000Z",
    });
    const reloaded = new FileProactiveActivityStore({ dataDir });
    await expect(reloaded.load()).resolves.toMatchObject({ channel: "web" });
  });

  it("写入非法时间时直接报错，不把损坏数据落盘", async () => {
    const store = new FileProactiveActivityStore({
      dataDir: await makeDataDir(),
    });

    await expect(store.touch("qq", "not-a-date")).rejects.toThrow(
      "活跃时间必须是有效的 ISO 时间",
    );
    await expect(store.load()).resolves.toBeNull();
  });
});
