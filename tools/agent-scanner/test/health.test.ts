import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AGENT_HEALTH_LABELS,
  compareVersions,
  deriveAgentHealth,
  formatAgentHealthReport,
  type AgentHealthState,
} from "../src/health.ts";
import type { AgentScanItem } from "../src/scan.ts";

const CHECKED_AT = "2026-12-08T08:00:00.000Z";

/** 构造一条 CLI 扫描结果。 */
function item(
  id: string,
  patch: Partial<AgentScanItem> = {},
): AgentScanItem {
  return {
    id,
    name: id,
    kind: "cli",
    available: true,
    invokable: true,
    connection: { status: "ok" },
    ...patch,
  };
}

/** 取指定 id 的健康状态。 */
function stateOf(items: readonly AgentScanItem[], id: string): AgentHealthState {
  const result = deriveAgentHealth({ scannedAt: CHECKED_AT, items });
  const found = result.items.find((entry) => entry.id === id);

  assert.ok(found, `应当有 ${id} 的巡检结果`);
  return found.state;
}

describe("deriveAgentHealth", () => {
  it("识别未安装、未登录、不可调用与版本不兼容", () => {
    const items = [
      item("dsh", {
        available: false,
        invokable: false,
        connection: { status: "skipped" },
      }),
      item("doubao", {
        connection: { status: "failed", error: "401 unauthorized: please login" },
      }),
      item("claude", { invokable: false }),
      item("antigravity", { version: "0.9.0" }),
      item("healthy-agent", { version: "1.2.3" }),
    ];

    assert.equal(stateOf(items, "dsh"), "not-installed");
    assert.equal(stateOf(items, "doubao"), "needs-login");
    assert.equal(stateOf(items, "claude"), "not-invokable");
    assert.equal(
      stateOf(items, "antigravity"),
      "version-incompatible",
    );
    assert.equal(stateOf(items, "healthy-agent"), "healthy");
  });

  it("已安装但探测失败时标成 error，而不是未安装", () => {
    const items = [
      item("dsh", {
        connection: { status: "failed", error: "spawn ETIMEDOUT" },
      }),
    ];
    const result = deriveAgentHealth({ scannedAt: CHECKED_AT, items });
    const dsh = result.items[0];

    assert.equal(dsh?.state, "error");
    assert.equal(dsh?.healthy, false);
    assert.equal(AGENT_HEALTH_LABELS[dsh?.state ?? "healthy"], "探测失败");
    assert.match(dsh?.detail ?? "", /ETIMEDOUT/u);
  });

  it("版本未知时不做兼容性判断", () => {
    const items = [item("dsh", { version: undefined })];
    assert.equal(stateOf(items, "dsh"), "healthy");
  });

  it("只巡检 CLI 条目，带上巡检时间", () => {
    const result = deriveAgentHealth({
      scannedAt: CHECKED_AT,
      items: [
        item("dsh"),
        {
          id: "ollama",
          name: "Ollama",
          kind: "service",
          available: true,
          connection: { status: "ok" },
        },
      ],
    });

    assert.deepEqual(
      result.items.map((entry) => entry.id),
      ["dsh"],
    );
    assert.equal(result.checkedAt, CHECKED_AT);
    assert.equal(result.items[0]?.checkedAt, CHECKED_AT);
  });

  it("允许显式覆盖最低版本要求", () => {
    const result = deriveAgentHealth(
      {
        scannedAt: CHECKED_AT,
        items: [item("dsh", { version: "0.9.0" })],
      },
      { dsh: { minVersion: "1.0.0" } },
    );

    assert.equal(result.items[0]?.state, "version-incompatible");
    assert.match(result.items[0]?.detail ?? "", /0\.9\.0/u);
  });
});

describe("compareVersions", () => {
  it("逐段比较数字并忽略前缀", () => {
    assert.equal(compareVersions("v1.2.3", "1.2.3"), 0);
    assert.equal(compareVersions("1.2.3", "1.10.0"), -1);
    assert.equal(compareVersions("2.0", "1.9.9"), 1);
  });
});

describe("formatAgentHealthReport", () => {
  it("汇总健康数量并标注状态", () => {
    const items = [item("dsh"), item("doubao", { invokable: false })];
    const text = formatAgentHealthReport(
      deriveAgentHealth({ scannedAt: CHECKED_AT, items }),
    );

    assert.match(text, /1 \/ 2 个 agent 健康/u);
    assert.match(text, /\[可用\] dsh/u);
    assert.match(text, /\[不可真实调用\] doubao/u);
  });
});
