import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilePersonaStore } from "../../src/adapters/persistence/file-persona-store.js";
import { PersonaService } from "../../src/application/persona-service.js";
import { DEFAULT_PERSONA } from "../../src/domain/persona.js";

/** 创建临时数据目录。 */
async function makeDataDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "companion-persona-"));
}

describe("FilePersonaStore", () => {
  it("文件不存在时返回默认人格，loadRaw 返回 null", async () => {
    const store = new FilePersonaStore({ dataDir: await makeDataDir() });

    await expect(store.loadRaw()).resolves.toBeNull();
    await expect(store.load()).resolves.toEqual(DEFAULT_PERSONA);
  });

  it("保存后可以重新读取，并写入 schemaVersion", async () => {
    const dataDir = await makeDataDir();
    const store = new FilePersonaStore({ dataDir });
    const persona = {
      ...DEFAULT_PERSONA,
      name: "小肥鱼",
      updatedAt: "2026-12-08T08:00:00.000Z",
    };

    await store.save(persona);

    await expect(store.loadRaw()).resolves.toEqual(persona);
    await expect(store.load()).resolves.toEqual(persona);
    const document = JSON.parse(
      await readFile(join(dataDir, "persona.json"), "utf8"),
    );
    expect(document).toMatchObject({ schemaVersion: 1, type: "persona" });
  });

  it("人格文件损坏或字段不合法时明确报错，不静默回退", async () => {
    const dataDir = await makeDataDir();
    await writeFile(join(dataDir, "persona.json"), "{", "utf8");
    const store = new FilePersonaStore({ dataDir });

    await expect(store.load()).rejects.toThrow("人格文件不是有效 JSON");

    await writeFile(
      join(dataDir, "persona.json"),
      JSON.stringify({
        schemaVersion: 1,
        type: "persona",
        persona: {
          name: "   ",
          summary: "介绍",
          description: "描述",
          updatedAt: "2026-12-08T08:00:00.000Z",
        },
      }),
      "utf8",
    );
    await expect(store.load()).rejects.toThrow("人格文件格式无效");
  });
});

describe("PersonaService", () => {
  it("updatePersona 有真实调用方：修改后立即持久化并在下一轮生效", async () => {
    const store = new FilePersonaStore({ dataDir: await makeDataDir() });
    const service = new PersonaService({
      store,
      now: () => "2026-12-08T08:00:00.000Z",
    });

    const updated = await service.update({
      name: "小肥鱼",
      summary: "会记得你的管家",
    });

    expect(updated).toMatchObject({
      name: "小肥鱼",
      summary: "会记得你的管家",
      updatedAt: "2026-12-08T08:00:00.000Z",
    });
    await expect(service.get()).resolves.toMatchObject({ name: "小肥鱼" });

    // 新服务实例从同一个文件读取，证明不是内存缓存。
    const reloaded = new PersonaService({ store });
    await expect(reloaded.get()).resolves.toMatchObject({ name: "小肥鱼" });
  });

  it("重置恢复默认人格", async () => {
    const service = new PersonaService({
      store: new FilePersonaStore({ dataDir: await makeDataDir() }),
      now: () => "2026-12-08T08:00:00.000Z",
    });
    await service.update({ name: "临时人格" });

    await expect(service.reset()).resolves.toMatchObject({
      name: DEFAULT_PERSONA.name,
    });
  });
});
