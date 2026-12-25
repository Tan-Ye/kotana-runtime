import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatScanReport, scan } from "../src/scan.ts";

test("formatScanReport 正确把真实连接失败项归入 failed，不误标仅 GUI，且 program 不重复统计", () => {
  const report = formatScanReport({
    scannedAt: "2026-12-25T10:00:00.000Z",
    items: [
      {
        id: "docker",
        name: "Docker",
        kind: "cli",
        available: true,
        installed: true,
        callable: false,
        probeable: true,
        automationSupported: false,
        executorRegistered: false,
        actions: [],
        capabilities: ["容器工具"],
        tasks: [],
        methods: [],
        alternatives: [],
        error: "permission denied",
        connection: { status: "failed", error: "permission denied" },
      },
      {
        id: "installed:0",
        name: "Foo App",
        kind: "program",
        available: true,
        installed: true,
        callable: false,
        probeable: true,
        automationSupported: false,
        executorRegistered: false,
        actions: [],
        capabilities: ["已安装程序"],
        tasks: [],
        methods: [],
        alternatives: [],
        connection: { status: "skipped", reason: "未收录" },
      },
    ],
  });

  assert.match(report, /1 个已安装但连接失败/u);
  assert.match(report, /1 个其他已安装软件未收录调用方式/u);
  assert.doesNotMatch(report, /已安装但仅 GUI/u);
  assert.doesNotMatch(report, /\[仅 GUI\] Foo App/u);
  assert.doesNotMatch(report, /\[仅 GUI\] Docker/u);
});

test("纯 displayIcon 带双引号与负图标序号（如 \"path\",-101）时能正确剥离引号定位", async () => {
  const dir = await mkdtemp(join(tmpdir(), "soft-scan-icon-"));
  try {
    const exePath = join(dir, "QQ.exe");
    await writeFile(exePath, "fake", "utf8");

    const result = await scan({
      platform: "win32",
      env: { PATH: "", SystemDrive: "Z:" },
      includeUncallable: true,
      catalog: [
        {
          id: "qq",
          name: "QQ",
          kind: "app",
          windowsDisplayNames: ["QQ"],
          windowsExeNames: ["QQ.exe"],
          capabilities: ["聊天"],
          tasks: [],
          methods: [],
          alternatives: [],
        },
      ],
      readWindowsApps: async () => [
        {
          displayName: "QQ",
          displayIcon: `"${exePath}",-101`,
        },
      ],
    });

    assert.equal(result.items[0]?.installed, true);
    assert.equal(result.items[0]?.path, exePath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("scan 拒绝非法 timeoutMs", async () => {
  await assert.rejects(scan({ timeoutMs: 0 }), /timeoutMs/u);
  await assert.rejects(scan({ timeoutMs: Number.NaN }), /timeoutMs/u);
});
