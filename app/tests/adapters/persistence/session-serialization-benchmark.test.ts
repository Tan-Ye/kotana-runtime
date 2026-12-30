import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { FileSessionStore } from "../../../src/adapters/persistence/file-session-store.js";
import { createMessage } from "../../../src/domain/message.js";
import { createSession, type Session } from "../../../src/domain/session.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** 构造包含指定条数真实结构消息的会话。 */
function buildSessionWithMessages(count: number): Session {
  const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
  const base = createSession({
    id: `bench-${count}`,
    title: `基准会话 ${count}`,
    createdAt: new Date(baseMs).toISOString(),
  });
  const messages = Array.from({ length: count }, (_, index) =>
    createMessage({
      id: `msg-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content:
        index % 2 === 0
          ? `第 ${index} 轮用户输入：请帮我回顾刚才讨论的实现要点和下一步计划。`
          : `第 ${index} 轮回复：已记录当前要点，建议按模块拆解并补充自动化回归测试。`,
      ...(index % 2 === 0 ? { metadata: { origin: "cli" } } : {}),
      createdAt: new Date(baseMs + index * 1000).toISOString(),
    }),
  );
  return {
    ...base,
    messages,
    updatedAt: new Date(baseMs + count * 1000).toISOString(),
  };
}

describe("KRT-205 会话 JSON 全量序列化基准", () => {
  it.each([500, 2000, 5000])(
    "实测 %i 条消息的落盘体积、save() 与 get() 耗时",
    async (count) => {
      const dataDir = await mkdtemp(join(tmpdir(), `kotana-krt205-${count}-`));
      tempDirs.push(dataDir);
      const store = new FileSessionStore({ dataDir });
      const session = buildSessionWithMessages(count);

      const saveStart = performance.now();
      await store.save(session);
      const saveMs = performance.now() - saveStart;

      const filePath = join(dataDir, "sessions", `${session.id}.json`);
      const fileStat = await stat(filePath);

      const readStart = performance.now();
      const loaded = await store.get(session.id);
      const readMs = performance.now() - readStart;

      expect(loaded?.messages).toHaveLength(count);
      expect(loaded?.id).toBe(session.id);

      console.info(
        `[KRT-205] messages=${count} sizeBytes=${fileStat.size} saveMs=${saveMs.toFixed(2)} getMs=${readMs.toFixed(2)}`,
      );
    },
  );
});
