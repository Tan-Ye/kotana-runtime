#!/usr/bin/env node
// V1.0 发版与实机联调前只读预检脚本。
// 零副作用库导出：import 本模块不读 argv、不写文件；直接执行时输出校验摘要或 JSON。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 版本号一致性校验涉及的全部 8 处清单（以根 package.json 为权威源）。 */
export const RELEASE_VERSION_FILES = Object.freeze([
  { path: "package.json", kind: "json", role: "根工作区（权威源）" },
  { path: "app/package.json", kind: "json", role: "核心运行时" },
  { path: "launcher/package.json", kind: "json", role: "启动器包清单" },
  { path: "surfaces/web-console/package.json", kind: "json", role: "主界面前端包清单" },
  { path: "surfaces/web-console/src-tauri/tauri.conf.json", kind: "json", role: "主界面 Tauri 配置" },
  { path: "launcher/Cargo.toml", kind: "cargo", role: "启动器原生工程" },
  { path: "surfaces/web-console/src-tauri/Cargo.toml", kind: "cargo", role: "主界面 Tauri 原生工程" },
  { path: "surfaces/kotana-pet/Cargo.toml", kind: "cargo", role: "原生桌宠工程" },
]);

/** 许可与素材声明必须存在且非空的文件清单。 */
const REQUIRED_LEGAL_FILES = Object.freeze([
  "LICENSE",
  "NOTICE.md",
  "surfaces/web-console/web/public/personas/CREDITS.md",
]);

/** 核心工具与出口源码入口清单。 */
const REQUIRED_SOURCE_ENTRIES = Object.freeze([
  "app/package.json",
  "tools/host-actions/src/main.ts",
  "tools/agent-scanner/src/main.ts",
  "tools/software-scanner/src/main.ts",
  "tools/butler/src/lib.js",
  "tools/task-analyzer/package.json",
  "tools/web-explorer/src/index.ts",
  "tools/desktop-observer/src/index.ts",
  "tools/desktop-operator/src/index.ts",
  "surfaces/qq-channel/package.json",
]);

/** 校验 semver 版本字符串格式。 */
function isValidSemver(value) {
  return (
    typeof value === "string" &&
    /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(value)
  );
}

/** 从 JSON 文件读取指定字符串字段。 */
function readJsonFile(filePath) {
  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

/** 从 Cargo.toml 的 [package] 段读取字符串字段（例如 version / license）。 */
function readCargoPackageField(filePath, fieldName) {
  const raw = readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/u);
  let inPackage = false;
  const fieldPattern = new RegExp(`^${fieldName}\\s*=\\s*"([^"]+)"`, "u");

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.*\]$/u.test(trimmed)) {
      inPackage = trimmed === "[package]";
      continue;
    }
    if (!inPackage || trimmed.startsWith("#")) continue;
    const match = trimmed.match(fieldPattern);
    if (match) return match[1];
  }

  return undefined;
}

/** 判断文件是否存在且内容非空。 */
function isNonEmptyFile(filePath) {
  if (!existsSync(filePath)) return false;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return false;
    return readFileSync(filePath, "utf8").trim().length > 0;
  } catch {
    return false;
  }
}

/** 按候选顺序查找第一个存在的路径。 */
function findFirstExisting(repoRoot, candidates) {
  for (const relative of candidates) {
    const fullPath = join(repoRoot, relative);
    if (existsSync(fullPath)) return relative;
  }
  return undefined;
}

/** 检查桌宠皮肤目录是否存在且含可用子目录。 */
function findUsablePetSkinsDir(repoRoot) {
  const candidates = [
    "surfaces/kotana-pet/skins-upstream/pets",
    "surfaces/kotana-pet/skins",
  ];
  for (const relative of candidates) {
    const fullDir = join(repoRoot, relative);
    if (!existsSync(fullDir)) continue;
    try {
      const hasSubDir = readdirSync(fullDir, { withFileTypes: true }).some(
        (entry) => entry.isDirectory() && !entry.name.startsWith("."),
      );
      if (hasSubDir) return relative;
    } catch {
      // 忽略无法读取的目录，继续检查下一个候选。
    }
  }
  return undefined;
}

/** 扫描可选的 behavior-collector 可执行文件。 */
function findBehaviorCollectorExe(repoRoot) {
  const fixedCandidates = [
    "tools/behavior-collector/artifacts-review/bin/BehaviorCollector.App/release/BehaviorCollector.exe",
    "tools/behavior-collector/artifacts-review/bin/BehaviorCollector.App/debug/BehaviorCollector.exe",
    "tools/collector/BehaviorCollector.exe",
  ];
  const fixed = findFirstExisting(repoRoot, fixedCandidates);
  if (fixed) return fixed;

  const binRoot = join(
    repoRoot,
    "tools",
    "behavior-collector",
    "src",
    "BehaviorCollector.App",
    "bin",
  );
  if (!existsSync(binRoot)) return undefined;

  for (const configuration of ["Release", "Debug"]) {
    const configDir = join(binRoot, configuration);
    if (!existsSync(configDir)) continue;
    let frameworks = [];
    try {
      frameworks = readdirSync(configDir).sort();
    } catch {
      continue;
    }
    for (const framework of frameworks) {
      if (!framework.startsWith("net")) continue;
      const relative = join(
        "tools",
        "behavior-collector",
        "src",
        "BehaviorCollector.App",
        "bin",
        configuration,
        framework,
        "BehaviorCollector.exe",
      ).replaceAll("\\", "/");
      if (existsSync(join(repoRoot, relative))) return relative;
    }
  }
  return undefined;
}

/**
 * 执行发版前只读预检。
 * 硬校验（version / license / legal / entries）失败会导致 ok = false；
 * 构建产物就绪度（artifacts）仅作只读报告，不因尚未构建判失败。
 */
export function checkReleasePreflight(repoRoot) {
  const root = resolve(repoRoot);
  const errors = [];

  // 1. 版本号一致性（8 处硬校验）
  let expectedVersion;
  const versionResults = [];

  for (const item of RELEASE_VERSION_FILES) {
    const fullPath = join(root, item.path);
    if (!existsSync(fullPath)) {
      const msg = `版本文件缺失：${item.path}`;
      errors.push(msg);
      versionResults.push({ path: item.path, ok: false, version: null, error: msg });
      continue;
    }

    let version;
    try {
      version =
        item.kind === "json"
          ? readJsonFile(fullPath)?.version
          : readCargoPackageField(fullPath, "version");
    } catch (error) {
      const msg = `无法解析版本文件 ${item.path}：${error instanceof Error ? error.message : String(error)}`;
      errors.push(msg);
      versionResults.push({ path: item.path, ok: false, version: null, error: msg });
      continue;
    }

    if (item.path === "package.json") {
      if (!isValidSemver(version)) {
        const msg = `根 package.json 版本号非法：${String(version)}`;
        errors.push(msg);
        versionResults.push({ path: item.path, ok: false, version: version ?? null, error: msg });
      } else {
        expectedVersion = version;
        versionResults.push({ path: item.path, ok: true, version });
      }
      continue;
    }

    if (!isValidSemver(version)) {
      const msg = `版本号缺失或格式非法：${item.path}（${String(version)}）`;
      errors.push(msg);
      versionResults.push({ path: item.path, ok: false, version: version ?? null, error: msg });
      continue;
    }

    if (expectedVersion !== undefined && version !== expectedVersion) {
      const msg = `版本号不一致：${item.path} 为 ${version}，权威源 package.json 为 ${expectedVersion}`;
      errors.push(msg);
      versionResults.push({ path: item.path, ok: false, version, error: msg });
      continue;
    }

    versionResults.push({ path: item.path, ok: true, version });
  }

  // 2. 许可与素材合规（硬校验）
  const legalFiles = [];
  for (const relPath of REQUIRED_LEGAL_FILES) {
    const ok = isNonEmptyFile(join(root, relPath));
    if (!ok) {
      errors.push(`许可或素材声明文件缺失或为空：${relPath}`);
    }
    legalFiles.push({ path: relPath, ok });
  }

  const licenseChecks = [];
  // app/package.json
  try {
    const appPkg = readJsonFile(join(root, "app/package.json"));
    const license = typeof appPkg?.license === "string" ? appPkg.license : null;
    const ok = license === "MIT";
    if (!ok) {
      errors.push(`许可声明不一致：app/package.json 为 ${String(license)}，预期为 MIT`);
    }
    licenseChecks.push({ path: "app/package.json", license, ok });
  } catch (error) {
    const msg = `无法读取许可声明 app/package.json：${error instanceof Error ? error.message : String(error)}`;
    errors.push(msg);
    licenseChecks.push({ path: "app/package.json", license: null, ok: false, error: msg });
  }

  // surfaces/web-console/src-tauri/Cargo.toml
  try {
    const cargoPath = join(root, "surfaces/web-console/src-tauri/Cargo.toml");
    if (!existsSync(cargoPath)) {
      const msg = "许可声明文件缺失：surfaces/web-console/src-tauri/Cargo.toml";
      errors.push(msg);
      licenseChecks.push({
        path: "surfaces/web-console/src-tauri/Cargo.toml",
        license: null,
        ok: false,
        error: msg,
      });
    } else {
      const license = readCargoPackageField(cargoPath, "license") ?? null;
      const ok = license === "MIT";
      if (!ok) {
        errors.push(
          `许可声明不一致：surfaces/web-console/src-tauri/Cargo.toml 为 ${String(license)}，预期为 MIT`,
        );
      }
      licenseChecks.push({
        path: "surfaces/web-console/src-tauri/Cargo.toml",
        license,
        ok,
      });
    }
  } catch (error) {
    const msg = `无法读取许可声明 surfaces/web-console/src-tauri/Cargo.toml：${error instanceof Error ? error.message : String(error)}`;
    errors.push(msg);
    licenseChecks.push({
      path: "surfaces/web-console/src-tauri/Cargo.toml",
      license: null,
      ok: false,
      error: msg,
    });
  }

  // 3. 核心工具与出口源码入口完整性（硬校验）
  const sourceEntries = [];
  for (const relPath of REQUIRED_SOURCE_ENTRIES) {
    const ok = existsSync(join(root, relPath));
    if (!ok) {
      errors.push(`核心入口缺失：${relPath}`);
    }
    sourceEntries.push({ path: relPath, ok });
  }

  // 4. 构建产物就绪度扫描（只读报告，不影响 ok）
  const artifacts = [
    {
      name: "app-dist",
      label: "核心运行时构建产物",
      requiredForPack: true,
      path: findFirstExisting(root, ["app/dist/cli/entry.js"]) ?? null,
    },
    {
      name: "launcher-exe",
      label: "启动器可执行文件",
      requiredForPack: true,
      path:
        findFirstExisting(root, [
          "launcher/target/release/kotana-launcher.exe",
          "launcher/target/debug/kotana-launcher.exe",
        ]) ?? null,
    },
    {
      name: "web-console-exe",
      label: "主界面可执行文件",
      requiredForPack: true,
      path:
        findFirstExisting(root, [
          "surfaces/web-console/src-tauri/target/release/kotana-web-console.exe",
          "surfaces/web-console/src-tauri/target/debug/kotana-web-console.exe",
        ]) ?? null,
    },
    {
      name: "kotana-pet-exe",
      label: "原生桌宠可执行文件",
      requiredForPack: true,
      path:
        findFirstExisting(root, [
          "surfaces/kotana-pet/target/release/kotana-pet.exe",
          "surfaces/kotana-pet/target/debug/kotana-pet.exe",
        ]) ?? null,
    },
    {
      name: "kotana-pet-skins",
      label: "桌宠皮肤素材目录",
      requiredForPack: true,
      path: findUsablePetSkinsDir(root) ?? null,
    },
    {
      name: "desktop-observer-helper-exe",
      label: "桌面感知原生辅助程序",
      requiredForPack: true,
      path:
        findFirstExisting(root, [
          "tools/desktop-observer/native/target/release/desktop-observer-helper.exe",
          "tools/desktop-observer/native/target/debug/desktop-observer-helper.exe",
        ]) ?? null,
    },
    {
      name: "desktop-operator-helper-exe",
      label: "受控桌面操作原生辅助程序",
      requiredForPack: true,
      path:
        findFirstExisting(root, [
          "tools/desktop-operator/native/target/release/desktop-operator-helper.exe",
          "tools/desktop-operator/native/target/debug/desktop-operator-helper.exe",
        ]) ?? null,
    },
    {
      name: "behavior-collector-exe",
      label: "行为采集器（可选，未默认打入便携包）",
      requiredForPack: false,
      path: findBehaviorCollectorExe(root) ?? null,
    },
  ].map((entry) => ({
    ...entry,
    status: entry.path === null ? "missing" : "ready",
  }));

  return {
    ok: errors.length === 0,
    repoRoot: root,
    expectedVersion: expectedVersion ?? null,
    versions: versionResults,
    licenses: {
      legalFiles,
      declarations: licenseChecks,
    },
    sourceEntries,
    artifacts,
    errors,
  };
}

/** 格式化人类可读摘要。 */
function formatSummary(report) {
  const lines = [];
  lines.push("Kotana 发版前静态预检");
  lines.push("=".repeat(60));
  lines.push(`仓库根目录：${report.repoRoot}`);
  lines.push(`权威版本号：${report.expectedVersion ?? "缺失"}`);
  lines.push("");

  const versionOkCount = report.versions.filter((item) => item.ok).length;
  lines.push(`[版本一致性] ${versionOkCount}/${report.versions.length}`);
  for (const item of report.versions) {
    lines.push(
      `  ${item.ok ? "OK  " : "FAIL"} ${item.path} -> ${item.version ?? "缺失"}`,
    );
  }
  lines.push("");

  const legalOkCount = report.licenses.legalFiles.filter((item) => item.ok).length;
  const declOkCount = report.licenses.declarations.filter((item) => item.ok).length;
  lines.push(
    `[许可与素材] 文件 ${legalOkCount}/${report.licenses.legalFiles.length}，MIT 声明 ${declOkCount}/${report.licenses.declarations.length}`,
  );
  for (const item of report.licenses.legalFiles) {
    lines.push(`  ${item.ok ? "OK  " : "FAIL"} ${item.path}`);
  }
  for (const item of report.licenses.declarations) {
    lines.push(
      `  ${item.ok ? "OK  " : "FAIL"} ${item.path} -> ${item.license ?? "缺失"}`,
    );
  }
  lines.push("");

  const entryOkCount = report.sourceEntries.filter((item) => item.ok).length;
  lines.push(`[核心源码入口] ${entryOkCount}/${report.sourceEntries.length}`);
  for (const item of report.sourceEntries) {
    lines.push(`  ${item.ok ? "OK  " : "FAIL"} ${item.path}`);
  }
  lines.push("");

  const readyCount = report.artifacts.filter((item) => item.status === "ready").length;
  lines.push(`[构建产物就绪度（只读报告）] ${readyCount}/${report.artifacts.length}`);
  for (const item of report.artifacts) {
    const tag = item.status === "ready" ? "READY  " : "MISSING";
    lines.push(`  ${tag} ${item.label}: ${item.path ?? "未找到"}`);
  }
  lines.push("");

  if (report.ok) {
    lines.push("结论：全部硬校验通过（退出码 0）。");
  } else {
    lines.push(`结论：存在 ${report.errors.length} 项硬校验失败（退出码 1）：`);
    for (const error of report.errors) {
      lines.push(`  - ${error}`);
    }
  }
  return lines.join("\n");
}

/** 判断当前模块是否作为 CLI 入口直接执行。 */
function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  const args = process.argv.slice(2);
  let jsonMode = false;
  let targetRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") {
      jsonMode = true;
    } else if (arg === "--repo-root") {
      const value = args[++i];
      if (!value) {
        console.error("用法：node launcher/scripts/release-preflight.mjs [--json] [--repo-root <目录>]");
        process.exit(1);
      }
      targetRoot = resolve(value);
    } else if (arg === "--help" || arg === "-h") {
      console.log("用法：node launcher/scripts/release-preflight.mjs [--json] [--repo-root <目录>]");
      process.exit(0);
    } else {
      console.error(`未知参数：${arg}`);
      process.exit(1);
    }
  }

  const report = checkReleasePreflight(targetRoot);
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatSummary(report));
  }
  process.exitCode = report.ok ? 0 : 1;
}
