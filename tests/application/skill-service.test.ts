import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileSkillStore } from "../../src/adapters/persistence/file-skill-store.js";
import { InMemorySkillRegistry } from "../../src/adapters/skills/in-memory-skill-registry.js";
import { SkillService } from "../../src/application/skill-service.js";
import { LocalPromptAssembler } from "../../src/application/prompt-assembler.js";

describe("SkillService 与 FileSkillStore", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "kotana-skill-"));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("创建后写入文件，重启后重新装载", async () => {
    const service = new SkillService({
      store: new FileSkillStore({ dataDir }),
      registry: new InMemorySkillRegistry(),
    });
    service.initialize();

    await service.create({
      name: "读代码",
      instructions: "先看目录结构，再读入口文件。",
      modes: ["leisure"],
    });

    const files = await readdir(join(dataDir, "skills"));
    expect(files).toHaveLength(1);

    const document = JSON.parse(
      await readFile(join(dataDir, "skills", files[0]!), "utf8"),
    );
    expect(document.schemaVersion).toBe(1);
    expect(document.type).toBe("skill");
    expect(document.skill.instructions).toBe("先看目录结构，再读入口文件。");

    const registry = new InMemorySkillRegistry();
    new SkillService({
      store: new FileSkillStore({ dataDir }),
      registry,
    }).initialize();

    expect(registry.get("读代码")?.instructions).toBe("先看目录结构，再读入口文件。");
  });

  it("重名技能被拒绝", async () => {
    const service = new SkillService({
      store: new FileSkillStore({ dataDir }),
      registry: new InMemorySkillRegistry(),
    });

    await service.create({ name: "读代码" });

    await expect(service.create({ name: "读代码" })).rejects.toThrow("技能已存在");
  });

  it("删除后注册表与文件同时清理，重复删除返回 false", async () => {
    const registry = new InMemorySkillRegistry();
    const service = new SkillService({
      store: new FileSkillStore({ dataDir }),
      registry,
    });

    await service.create({ name: "读代码" });
    expect(await service.remove("读代码")).toBe(true);
    expect(registry.get("读代码")).toBeNull();
    expect(await service.remove("读代码")).toBe(false);
  });

  it("损坏的技能文件直接报错，不静默跳过", async () => {
    await mkdir(join(dataDir, "skills"), { recursive: true });
    await writeFile(join(dataDir, "skills", "broken.json"), "{ 不是 JSON", "utf8");

    expect(() => new FileSkillStore({ dataDir }).loadAll()).toThrow("不是有效 JSON");
  });

  it("文件技能不能声明可执行工具", async () => {
    const store = new FileSkillStore({ dataDir });
    await store.save({
      name: "带工具",
      version: "1.0.0",
      tools: [],
    });

    const files = await readdir(join(dataDir, "skills"));
    const filePath = join(dataDir, "skills", files[0]!);
    const document = JSON.parse(await readFile(filePath, "utf8"));
    document.skill.tools = [{ name: "run" }];
    await writeFile(filePath, JSON.stringify(document), "utf8");

    expect(() => new FileSkillStore({ dataDir }).loadAll()).toThrow(
      "不能声明可执行工具",
    );
  });

  it("按模式过滤后才进入系统提示", async () => {
    const registry = new InMemorySkillRegistry();
    const service = new SkillService({
      store: new FileSkillStore({ dataDir }),
      registry,
    });

    await service.create({ name: "读代码", instructions: "先看目录结构。", modes: ["leisure"] });

    const assembler = new LocalPromptAssembler();
    const leisure = assembler.assemble({ mode: "leisure", skills: registry.list() });
    const work = assembler.assemble({ mode: "work", skills: registry.list() });

    expect(leisure).toContain("先看目录结构。");
    expect(work).not.toContain("先看目录结构。");
  });
});
