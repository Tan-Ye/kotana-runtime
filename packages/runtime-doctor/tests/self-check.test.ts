import { describe, expect, it } from "vitest";
import {
  SelfCheckService,
  type ProbeResult,
  type SelfCheckEnvironment,
  type SelfCheckProbes,
  type SelfCheckResult,
} from "../src/index.js";
import { FsSelfCheckProbes } from "../src/adapters/fs-self-check-probes.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = new Date("2026-12-09T10:00:00.000Z");

function pass(summary = "ok"): ProbeResult {
  return { status: "pass", summary };
}

function environment(
  patch: Partial<SelfCheckEnvironment> = {},
): SelfCheckEnvironment {
  return {
    checkedAt: NOW.toISOString(),
    dataDir: "/data",
    installDir: "/install",
    environment: "development",
    appVersion: "0.1.0",
    shellVersion: "0.1.0",
    provider: { provider: "deepseek", model: "deepseek-chat", configured: true },
    agents: [
      { id: "dsh", name: "dsh", status: "available", version: "0.2.2" },
    ],
    modelDir: "/data/models",
    modelDirConfigured: false,
    platform: "win32",
    nodeVersion: "v22.0.0",
    ...patch,
  };
}

function probes(
  patch: Partial<SelfCheckProbes> = {},
): SelfCheckProbes {
  return {
    dataDirWritable: async () => pass("数据目录可写"),
    controlPort: async () => pass("控制面端口可用"),
    modelDirAccessible: async () => pass("模型目录可访问"),
    diskFree: async () => pass("磁盘空间充足"),
    ...patch,
  };
}

async function run(
  env: SelfCheckEnvironment,
  customProbes: SelfCheckProbes = probes(),
): Promise<SelfCheckResult> {
  return new SelfCheckService({
    probes: customProbes,
    environment: () => env,
    now: () => NOW,
  }).run();
}

describe("SelfCheckService", () => {
  it("全部通过时 overall=pass 且不阻塞", async () => {
    const result = await run(environment());

    expect(result.overall).toBe("pass");
    expect(result.blocking).toBe(false);
    expect(result.checks.map((check) => check.id)).toEqual([
      "data-dir-writable",
      "control-port",
      "versions",
      "provider",
      "agents",
      "model-dir",
      "disk-space",
    ]);
  });

  it("数据目录不可写是阻塞失败", async () => {
    const result = await run(
      environment(),
      probes({
        dataDirWritable: async () => ({
          status: "fail",
          summary: "不可写",
          remediation: "换个目录",
        }),
      }),
    );

    expect(result.overall).toBe("fail");
    expect(result.blocking).toBe(true);
    const check = result.checks.find((item) => item.id === "data-dir-writable");
    expect(check?.status).toBe("fail");
    expect(check?.blocking).toBe(true);
    expect(check?.remediation).toBe("换个目录");
  });

  it("控制面端口失败是阻塞失败", async () => {
    const result = await run(
      environment(),
      probes({
        controlPort: async () => ({
          status: "fail",
          summary: "端口不可用",
          remediation: "检查安全软件",
        }),
      }),
    );

    expect(result.overall).toBe("fail");
    expect(result.blocking).toBe(true);
  });

  it("Provider 未配置是非阻塞失败并给出修复建议", async () => {
    const result = await run(
      environment({
        provider: { provider: "deepseek", model: null, configured: false },
      }),
    );

    expect(result.overall).toBe("fail");
    expect(result.blocking).toBe(false);
    const check = result.checks.find((item) => item.id === "provider");
    expect(check?.status).toBe("fail");
    expect(check?.blocking).toBe(false);
    expect(check?.remediation).toContain("API Key");
  });

  it("版本不一致时警告而不是失败", async () => {
    const result = await run(environment({ shellVersion: "0.2.0" }));

    expect(result.overall).toBe("warn");
    expect(result.blocking).toBe(false);
    expect(result.checks.find((item) => item.id === "versions")?.status).toBe(
      "warn",
    );
  });

  it("壳版本缺失时警告并给出建议", async () => {
    const result = await run(environment({ shellVersion: null }));
    const check = result.checks.find((item) => item.id === "versions");

    expect(check?.status).toBe("warn");
    expect(check?.remediation).toBeDefined();
  });

  it("agent 未登录/未安装时警告，探测失败时失败", async () => {
    const warned = await run(
      environment({
        agents: [
          { id: "dsh", name: "dsh", status: "missing" },
          {
            id: "doubao",
            name: "豆包",
            status: "needs_login",
            loginHint: "doubao login",
          },
        ],
      }),
    );
    expect(warned.checks.find((item) => item.id === "agents")?.status).toBe(
      "warn",
    );

    const failed = await run(
      environment({
        agents: [{ id: "dsh", name: "dsh", status: "error" }],
      }),
    );
    const check = failed.checks.find((item) => item.id === "agents");
    expect(check?.status).toBe("fail");
    expect(check?.remediation).toBeDefined();
  });

  it("没有任何 agent 时警告", async () => {
    const result = await run(environment({ agents: [] }));
    expect(result.checks.find((item) => item.id === "agents")?.status).toBe(
      "warn",
    );
  });

  it("模型目录与磁盘探针结果原样进入检查项", async () => {
    const result = await run(
      environment({ modelDirConfigured: true }),
      probes({
        modelDirAccessible: async () => ({
          status: "fail",
          summary: "模型目录不存在",
          remediation: "检查路径",
        }),
        diskFree: async () => ({
          status: "warn",
          summary: "空间偏低",
          remediation: "清理磁盘",
        }),
      }),
    );

    expect(result.checks.find((item) => item.id === "model-dir")?.status).toBe(
      "fail",
    );
    expect(result.checks.find((item) => item.id === "disk-space")?.status).toBe(
      "warn",
    );
  });

  it("所有 warn/fail 都带可操作修复建议", async () => {
    const result = await run(
      environment({
        shellVersion: null,
        provider: { provider: "deepseek", model: null, configured: false },
        agents: [{ id: "dsh", name: "dsh", status: "error" }],
        modelDirConfigured: true,
      }),
      probes({
        modelDirAccessible: async () => ({
          status: "fail",
          summary: "模型目录不存在",
          remediation: "检查路径",
        }),
        diskFree: async () => ({
          status: "warn",
          summary: "空间偏低",
          remediation: "清理磁盘",
        }),
      }),
    );

    for (const check of result.checks) {
      if (check.status !== "pass") {
        expect(check.remediation, `${check.id} 缺少修复建议`).toBeTruthy();
      }
    }
  });

  it("默认探针能识别可写目录与缺失的模型目录", async () => {
    const dir = await mkdtemp(join(tmpdir(), "runtime-doctor-"));
    try {
      const adapter = new FsSelfCheckProbes();
      const writable = await adapter.dataDirWritable(join(dir, "nested"));
      expect(writable.status).toBe("pass");

      const defaultMissing = await adapter.modelDirAccessible(
        join(dir, "models"),
        false,
      );
      expect(defaultMissing.status).toBe("warn");

      const configuredMissing = await adapter.modelDirAccessible(
        join(dir, "models"),
        true,
      );
      expect(configuredMissing.status).toBe("fail");

      const port = await adapter.controlPort();
      expect(port.status).toBe("pass");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
