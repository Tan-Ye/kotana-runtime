import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureDataDirectory,
  loadRuntimeConfig,

  resolveCommandApprovalMode,
  resolveDataDirectory,
  resolveRuntimeEnvironment,
} from "../../src/runtime/config.js";

// 记录测试创建的临时目录，确保测试结束后不残留文件。
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("运行时数据目录", () => {
  it("使用优先级最高的 KOTANA_DATA_DIR", () => {
    expect(
      resolveDataDirectory({
        cwd: "C:/workspace/kotana-runtime",
        environment: "production",
        installDir: "C:/Program Files/Kotana",
        env: { KOTANA_DATA_DIR: "./custom-data" },
      }),
    ).toBe("C:\\workspace\\kotana-runtime\\custom-data");
  });

  it("开发环境默认使用 .kotana-dev", () => {
    expect(
      resolveDataDirectory({
        cwd: "C:/workspace/kotana-runtime",
        environment: "development",
        env: {},
      }),
    ).toBe("C:\\workspace\\kotana-runtime\\.kotana-dev");
  });

  it("正式环境使用安装目录下的 data", () => {
    expect(
      resolveDataDirectory({
        environment: "production",
        installDir: "C:/Apps/Kotana",
        env: {},
      }),
    ).toBe("C:\\Apps\\Kotana\\data");
  });

  it("拒绝未知的运行环境", () => {
    expect(() => resolveRuntimeEnvironment({ KOTANA_ENV: "staging" })).toThrow(
      /Invalid KOTANA_ENV value/,
    );
  });

  it("创建解析出的数据目录", async () => {
    const parent = await mkdtemp(join(tmpdir(), "kotana-runtime-"));
    temporaryDirectories.push(parent);

    const dataDir = await ensureDataDirectory({
      cwd: parent,
      environment: "development",
      env: {},
    });

    await writeFile(join(dataDir, "probe.txt"), "ok", "utf8");
    await expect(readFile(join(dataDir, "probe.txt"), "utf8")).resolves.toBe(
      "ok",
    );
  });
});

describe("运行时配置", () => {
  it("同时返回选定的环境和数据目录", () => {
    expect(
      loadRuntimeConfig({
        cwd: "C:/workspace/kotana-runtime",
        env: { KOTANA_ENV: "production" },
        installDir: "C:/Apps/Kotana",
      }),
    ).toEqual({
      environment: "production",
      dataDir: "C:\\Apps\\Kotana\\data",
      commandApprovalMode: "reject-all",
    });
  });
});



