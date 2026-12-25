import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileControlAudit } from "../../../src/adapters/persistence/file-control-audit.js";
import type { ControlAuditEntry } from "../../../src/control-plane/audit.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function entry(
  overrides: Partial<ControlAuditEntry> = {},
): ControlAuditEntry {
  return {
    schemaVersion: 1,
    at: "2026-12-08T00:00:00.000Z",
    source: "web-console",
    method: "memory.update",
    target: "memory-1",
    risk: "write",
    outcome: "ok",
    params: '{"id":"memory-1"}',
    result: '{"ok":true}',
    durationMs: 3,
    ...overrides,
  };
}

describe("FileControlAudit", () => {
  it("追加 JSONL 并可按行读回", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-audit-"));
    dirs.push(dataDir);
    const audit = new FileControlAudit({ dataDir });

    await audit.append(entry());
    await audit.append(
      entry({ method: "data.clear", risk: "dangerous", outcome: "ok" }),
    );

    expect(await audit.readAll()).toEqual([
      entry(),
      entry({ method: "data.clear", risk: "dangerous", outcome: "ok" }),
    ]);

    const raw = await readFile(join(dataDir, "control", "audit.jsonl"), "utf8");
    expect(raw.trim().split(/\r?\n/u)).toHaveLength(2);
  });

  it("文件不存在时返回空列表", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-audit-"));
    dirs.push(dataDir);
    const audit = new FileControlAudit({ dataDir });

    expect(await audit.readAll()).toEqual([]);
  });

  it("损坏的 JSON 行直接报错，不静默跳过", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-audit-"));
    dirs.push(dataDir);
    const audit = new FileControlAudit({ dataDir });
    await mkdir(join(dataDir, "control"), { recursive: true });

    await writeFile(
      join(dataDir, "control", "audit.jsonl"),
      `${JSON.stringify(entry())}\n不是 JSON\n`,
      "utf8",
    );

    await expect(audit.readAll()).rejects.toThrow("不是有效 JSON");
  });

  it("格式无效的审计行直接报错", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-control-audit-"));
    dirs.push(dataDir);
    const audit = new FileControlAudit({ dataDir });
    await mkdir(join(dataDir, "control"), { recursive: true });

    await writeFile(
      join(dataDir, "control", "audit.jsonl"),
      `${JSON.stringify({ schemaVersion: 1 })}\n`,
      "utf8",
    );

    await expect(audit.readAll()).rejects.toThrow("格式无效");
  });
});
