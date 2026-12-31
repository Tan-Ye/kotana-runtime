import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/runtime/config.js";
import { resolveToolPaths } from "../../src/runtime/tool-paths.js";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "kotana-tool-paths-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** 构造一个只用于路径解析的配置。 */
function config(
  environment: RuntimeConfig["environment"],
  installDir = tempDir,
): RuntimeConfig {
  return {
    environment,
    mode: environment === "production" ? "desktop" : "development",
    dataDir: path.join(installDir, environment === "development" ? ".kotana-dev" : "data"),
    installDir,
  };
}

/** 写入占位文件（要求父目录可创建）。 */
function touch(filePath: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, "fake", "utf8");
}

const collectorExe = path.join(
  "tools",
  "behavior-collector",
  "src",
  "BehaviorCollector.App",
  "bin",
  "Debug",
  "net10.0-windows",
  "BehaviorCollector.exe",
);

describe("resolveToolPaths", () => {
  it("开发环境从仓库根的 tools/ 目录解析工具", () => {
    const butlerLib = path.join(tempDir, "tools", "butler", "src", "lib.js");
    touch(butlerLib);
    touch(path.join(tempDir, collectorExe));

    const paths = resolveToolPaths(config("development"), {});

    expect(paths.butlerLib).toBe(butlerLib);
    expect(paths.collectorExe).toBe(path.join(tempDir, collectorExe));
    expect(paths.collectorDataDir).toBe(
      path.join(tempDir, ".kotana-dev", "collector"),
    );
    expect(paths.agentScannerEntry).toBe(
      path.join(tempDir, "tools", "agent-scanner", "src", "main.ts"),
    );
    expect(paths.softwareScannerEntry).toBe(
      path.join(tempDir, "tools", "software-scanner", "src", "main.ts"),
    );
    expect(paths.webExplorerLib).toBe(
      path.join(tempDir, "tools", "web-explorer", "src", "index.ts"),
    );
    expect(paths.webExplorerCacheDir).toBe(
      path.join(tempDir, ".kotana-dev", "cache", "web-explorer"),
    );
    expect(paths.desktopObserverLib).toBe(
      path.join(tempDir, "tools", "desktop-observer", "src", "index.ts"),
    );
    expect(paths.desktopObserverCacheDir).toBe(
      path.join(tempDir, ".kotana-dev", "cache", "desktop-observer"),
    );
    expect(paths.desktopOperatorLib).toBe(
      path.join(tempDir, "tools", "desktop-operator", "src", "index.ts"),
    );
    expect(paths.desktopOperatorHelperExe).toBeUndefined();
  });

  it("开发环境从 app/ 启动时向上找到仓库根", () => {
    const butlerLib = path.join(tempDir, "tools", "butler", "src", "lib.js");
    touch(butlerLib);
    touch(path.join(tempDir, collectorExe));

    const paths = resolveToolPaths(
      config("development", path.join(tempDir, "app")),
      {},
    );

    expect(paths.butlerLib).toBe(butlerLib);
    expect(paths.collectorExe).toBe(path.join(tempDir, collectorExe));
  });

  it("开发环境优先使用 artifacts-review 构建", () => {
    touch(path.join(tempDir, "tools", "butler", "src", "lib.js"));
    touch(path.join(tempDir, collectorExe));

    const artifactExe = path.join(
      tempDir,
      "tools",
      "behavior-collector",
      "artifacts-review",
      "bin",
      "BehaviorCollector.App",
      "debug",
      "BehaviorCollector.exe",
    );
    touch(artifactExe);

    const paths = resolveToolPaths(config("development"), {});

    expect(paths.collectorExe).toBe(artifactExe);
  });

  it("开发环境没有 artifacts-review 时优先使用 src 的 Release 输出", () => {
    touch(path.join(tempDir, "tools", "butler", "src", "lib.js"));
    touch(path.join(tempDir, collectorExe));
    const release = path.join(
      tempDir,
      "tools",
      "behavior-collector",
      "src",
      "BehaviorCollector.App",
      "bin",
      "Release",
      "net10.0-windows",
      "BehaviorCollector.exe",
    );
    touch(release);

    const paths = resolveToolPaths(config("development"), {});

    expect(paths.collectorExe).toBe(release);
  });

  it("正式环境按 <installDir>/tools 解析", () => {
    const paths = resolveToolPaths(config("production"), {});

    expect(paths.butlerLib).toBe(path.join(tempDir, "tools", "butler", "lib.js"));
    expect(paths.collectorExe).toBe(
      path.join(tempDir, "tools", "collector", "BehaviorCollector.exe"),
    );
    expect(paths.collectorDataDir).toBe(path.join(tempDir, "data", "collector"));
    expect(paths.agentScannerEntry).toBe(
      path.join(tempDir, "tools", "agent-scanner", "src", "main.ts"),
    );
    expect(paths.softwareScannerEntry).toBe(
      path.join(tempDir, "tools", "software-scanner", "src", "main.ts"),
    );
    expect(paths.webExplorerLib).toBe(
      path.join(tempDir, "tools", "web-explorer", "src", "index.ts"),
    );
    expect(paths.webExplorerCacheDir).toBe(
      path.join(tempDir, "data", "cache", "web-explorer"),
    );
    expect(paths.desktopObserverLib).toBe(
      path.join(tempDir, "tools", "desktop-observer", "src", "index.ts"),
    );
    expect(paths.desktopObserverHelperExe).toBe(
      path.join(tempDir, "tools", "desktop-observer", "desktop-observer-helper.exe"),
    );
    expect(paths.desktopObserverCacheDir).toBe(
      path.join(tempDir, "data", "cache", "desktop-observer"),
    );
    expect(paths.desktopOperatorLib).toBe(
      path.join(tempDir, "tools", "desktop-operator", "src", "index.ts"),
    );
    expect(paths.desktopOperatorHelperExe).toBe(
      path.join(tempDir, "tools", "desktop-operator", "desktop-operator-helper.exe"),
    );
  });

  it("环境变量覆盖默认布局，相对路径转成绝对路径", () => {
    const paths = resolveToolPaths(config("development"), {
      KOTANA_BUTLER_LIB: path.join("relative", "butler", "lib.js"),
      KOTANA_COLLECTOR_EXE: path.join("relative", "collector.exe"),
      KOTANA_COLLECTOR_DATA_DIR: path.join("relative", "collector-data"),
      KOTANA_AGENT_SCANNER_ENTRY: path.join("relative", "agent-scanner", "main.ts"),
      KOTANA_SOFTWARE_SCANNER_ENTRY: path.join("relative", "software-scanner", "main.ts"),
      KOTANA_WEB_EXPLORER_LIB: path.join("relative", "web-explorer", "index.ts"),
      KOTANA_WEB_EXPLORER_CACHE_DIR: path.join("relative", "web-cache"),
      KOTANA_DESKTOP_OBSERVER_LIB: path.join("relative", "desktop-observer", "index.ts"),
      KOTANA_DESKTOP_OBSERVER_HELPER: path.join("relative", "desktop-observer-helper.exe"),
      KOTANA_DESKTOP_OBSERVER_CACHE_DIR: path.join("relative", "desktop-cache"),
      KOTANA_DESKTOP_OPERATOR_LIB: path.join("relative", "desktop-operator", "index.ts"),
      KOTANA_DESKTOP_OPERATOR_HELPER: path.join("relative", "desktop-operator-helper.exe"),
    });

    expect(paths.butlerLib).toBe(path.resolve("relative", "butler", "lib.js"));
    expect(paths.collectorExe).toBe(path.resolve("relative", "collector.exe"));
    expect(paths.collectorDataDir).toBe(
      path.resolve("relative", "collector-data"),
    );
    expect(paths.agentScannerEntry).toBe(
      path.resolve("relative", "agent-scanner", "main.ts"),
    );
    expect(paths.softwareScannerEntry).toBe(
      path.resolve("relative", "software-scanner", "main.ts"),
    );
    expect(paths.webExplorerLib).toBe(
      path.resolve("relative", "web-explorer", "index.ts"),
    );
    expect(paths.webExplorerCacheDir).toBe(path.resolve("relative", "web-cache"));
    expect(paths.desktopObserverLib).toBe(
      path.resolve("relative", "desktop-observer", "index.ts"),
    );
    expect(paths.desktopObserverHelperExe).toBe(
      path.resolve("relative", "desktop-observer-helper.exe"),
    );
    expect(paths.desktopObserverCacheDir).toBe(
      path.resolve("relative", "desktop-cache"),
    );
    expect(paths.desktopOperatorLib).toBe(
      path.resolve("relative", "desktop-operator", "index.ts"),
    );
    expect(paths.desktopOperatorHelperExe).toBe(
      path.resolve("relative", "desktop-operator-helper.exe"),
    );
  });
});
