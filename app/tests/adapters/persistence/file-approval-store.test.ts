import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileApprovalStore } from "../../../src/adapters/persistence/file-approval-store.js";

/** 测试期间的临时数据目录。 */
const tempDirs: string[] = [];

/** 创建临时数据目录。 */
function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kotana-approval-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("FileApprovalStore", () => {
  it("追加并按写入顺序读回审计事件", async () => {
    const dataDir = makeDataDir();
    const store = new FileApprovalStore({ dataDir });
    const request = {
      schemaVersion: 1 as const,
      id: "approval-1",
      origin: "qq" as const,
      requesterId: "user-1",
      title: "桌面写操作",
      detail: "{}",
      risk: "write" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:02:00.000Z",
      status: "pending" as const,
    };

    await store.append({
      schemaVersion: 1,
      kind: "requested",
      at: request.createdAt,
      request,
    });
    await store.append({
      schemaVersion: 1,
      kind: "resolved",
      at: "2026-01-01T00:00:10.000Z",
      id: request.id,
      status: "approved",
      responder: { origin: "web" },
    });

    const events = await store.readAll();

    expect(events.map((event) => event.kind)).toEqual(["requested", "resolved"]);
    expect(events[1]).toMatchObject({ responder: { origin: "web" } });
  });

  it("文件不存在时返回空数组", async () => {
    const store = new FileApprovalStore({ dataDir: makeDataDir() });

    await expect(store.readAll()).resolves.toEqual([]);
  });

  it("损坏的 JSONL 行给出可读错误而不是静默跳过", async () => {
    const dataDir = makeDataDir();
    mkdirSync(join(dataDir, "approvals"), { recursive: true });
    writeFileSync(
      join(dataDir, "approvals", "approvals.jsonl"),
      "不是 JSON\n",
      "utf8",
    );
    const store = new FileApprovalStore({ dataDir });

    await expect(store.readAll()).rejects.toThrow("审批审计不是有效 JSON");
  });
});
