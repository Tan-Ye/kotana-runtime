import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileBlockedActionAudit } from "../../../src/adapters/persistence/file-blocked-action-audit.js";
import type { BlockedActionAuditEvent } from "../../../src/domain/risk-policy.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function event(
  overrides: Partial<BlockedActionAuditEvent> = {},
): BlockedActionAuditEvent {
  return {
    schemaVersion: 1,
    at: "2026-12-08T00:00:00.000Z",
    source: "rule",
    action: "删除临时目录",
    category: "delete",
    title: "删除或清空数据",
    reason: "删除后无法恢复。",
    matched: "删除临时目录",
    channel: "cli",
    ...overrides,
  };
}

describe("FileBlockedActionAudit", () => {
  it("追加独立审计文件并可按行读回", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-blocked-audit-"));
    dirs.push(dataDir);
    const audit = new FileBlockedActionAudit({ dataDir });

    await audit.append(event());
    await audit.append(event({ channel: "qq", category: "payment" }));

    expect(await audit.readAll()).toEqual([
      event(),
      event({ channel: "qq", category: "payment" }),
    ]);

    const raw = await readFile(
      join(dataDir, "risk", "blocked-actions.jsonl"),
      "utf8",
    );

    expect(raw.trim().split(/\r?\n/u)).toHaveLength(2);
  });

  it("文件不存在时返回空列表", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "kotana-blocked-audit-"));
    dirs.push(dataDir);
    const audit = new FileBlockedActionAudit({ dataDir });

    expect(await audit.readAll()).toEqual([]);
  });
});
