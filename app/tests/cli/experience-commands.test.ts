import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryService, MemoryWriter } from "persistent-memory";
import { FileMemoryStore } from "persistent-memory/adapters";
import { ExperienceService } from "../../src/application/experience-service.js";
import { handleMessage, type MessageHandlerRuntime } from "../../src/cli/message-handler.js";
import {
  createExperienceTopicConflictResolver,
  getExperienceScopeKey,
  readExperienceMetadata,
} from "../../src/domain/experience.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(line: string, runtime: MessageHandlerRuntime): Promise<string> {
  const chunks: string[] = [];
  await handleMessage({
    line,
    runtime,
    sessionId: "kotana-companion",
    write: (text) => chunks.push(text),
  });
  return chunks.join("");
}

describe("CLI /memory Stage 2 子命令", () => {
  it("支持 --local-only、privacy、demote、conflicts 与 summarize", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kotana-cli-exp-"));
    tempDirs.push(dir);

    const memoryStore = new FileMemoryStore({ dataDir: dir });
    const memoryService = new MemoryService({ memoryStore });
    const memoryWriter = new MemoryWriter({
      memoryService,
      scopeKey: getExperienceScopeKey,
      resolveTopicConflict: createExperienceTopicConflictResolver(),
    });
    const experienceService = new ExperienceService({ memoryService, memoryWriter });
    const runtime = {
      memoryService,
      memoryWriter,
      experienceService,
    } as unknown as MessageHandlerRuntime;

    const addOut = await runCli("/memory add --local-only 仅限本地的私人备注", runtime);
    expect(addOut).toContain("已写入仅本地记忆");
    const [secretMem] = await memoryService.list();
    expect(readExperienceMetadata(secretMem!).privacy).toBe("local_only");

    const demoteOut = await runCli(`/memory demote ${secretMem!.id} 暂缓`, runtime);
    expect(demoteOut).toContain("已降低记忆检索权重");

    const conflictsOut = await runCli("/memory conflicts", runtime);
    expect(conflictsOut).toContain("没有待处理的冲突记忆");

    const sumOut = await runCli(`/memory summarize ${secretMem!.id}`, runtime);
    expect(sumOut).toContain("已生成归档摘要");

    const privOut = await runCli(`/memory privacy ${secretMem!.id} private`, runtime);
    expect(privOut).toContain("private");
  });
});
