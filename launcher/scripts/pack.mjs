// 组装可双击运行的便携包：
// node.exe + kotana-launcher.exe + app/{dist,node_modules,package.json}
// + pet/ + web-console/ + data/
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAndWritePortableManifest,
  readAndValidatePortableManifest,
} from "./portable-manifest.mjs";

const launcherDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(launcherDir, "..");

/** 解析命令行参数。 */
function parseArgs(argv) {
  const options = {
    out: "dist-portable",
    skipBuild: false,
    launcherExe: undefined,
    webConsoleExe: undefined,
    petDir: undefined,
    agentDesktopExe: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    switch (argument) {
      case "--skip-build":
        options.skipBuild = true;
        break;
      case "--launcher-exe":
        options.launcherExe = argv[++index];
        break;
      case "--web-console-exe":
        options.webConsoleExe = argv[++index];
        break;
      case "--pet-dir":
        options.petDir = argv[++index];
        break;
      case "--agent-desktop-exe":
        options.agentDesktopExe = argv[++index];
        break;
      case "--out":
        options.out = argv[++index];
        break;
      case "--help":
      case "-h":
        console.log(`用法：node launcher/scripts/pack.mjs [选项]

  --out <目录>             输出目录，默认 dist-portable
  --skip-build             跳过 pnpm build
  --launcher-exe <路径>    指定启动器 exe
  --web-console-exe <路径> 指定值班台 exe
  --pet-dir <路径>         指定桌宠目录（包含 kotana-pet.exe 与 skins/）
  --agent-desktop-exe <路径>
                           指定 agent-desktop 原生可执行文件（必须与
                           agent-desktop.source.json 的 sha256 一致）`);
        process.exit(0);
        break;
      default:
        console.error(`未知参数：${argument}`);
        process.exit(1);
    }
  }

  if (!options.out) {
    console.error("--out 需要一个目录");
    process.exit(1);
  }

  return options;
}

const options = parseArgs(process.argv.slice(2));
const outDir = resolve(repoRoot, options.out);
const appDir = join(repoRoot, "app");
const productVersion = readProductVersion();

/** 打印错误并退出。 */
function fail(message) {
  console.error(`\n打包失败：${message}\n`);
  process.exit(1);
}

if (outDir === repoRoot || outDir === launcherDir || outDir === appDir) {
  fail(`禁止把便携包输出到源码目录：${outDir}`);
}

/** 执行命令，失败时退出。 */
function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: true,
  });

  if (result.status !== 0) {
    fail(`命令失败：${command} ${args.join(" ")}`);
  }
}

/** 返回第一个存在的文件。 */
function firstFile(candidates) {
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

/** 读取发布版本；根 package.json 是唯一权威版本来源，其它包必须一致。 */
function readProductVersion() {
  const rootPackagePath = join(repoRoot, "package.json");
  let rootPackage;

  try {
    rootPackage = JSON.parse(readFileSync(rootPackagePath, "utf8"));
  } catch (error) {
    fail(`无法读取根 package.json：${error instanceof Error ? error.message : String(error)}`);
  }

  const version = rootPackage?.version;
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(version)
  ) {
    fail(`根 package.json 的 version 无效：${String(version)}`);
  }

  const packagePaths = [
    join(appDir, "package.json"),
    join(launcherDir, "package.json"),
    join(repoRoot, "surfaces", "web-console", "package.json"),
  ];
  for (const packagePath of packagePaths) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(packagePath, "utf8"));
    } catch (error) {
      fail(`无法读取版本文件 ${packagePath}：${error instanceof Error ? error.message : String(error)}`);
    }
    if (parsed.version !== version) {
      fail(`版本不一致：${packagePath} 为 ${String(parsed.version)}，根版本为 ${version}`);
    }
  }

  const cargoPaths = [
    join(launcherDir, "Cargo.toml"),
    join(repoRoot, "surfaces", "web-console", "src-tauri", "Cargo.toml"),
  ];
  for (const cargoPath of cargoPaths) {
    const cargo = readFileSync(cargoPath, "utf8");
    const match = cargo.match(/^version\s*=\s*"([^"]+)"/mu);
    if (!match || match[1] !== version) {
      fail(`版本不一致：${cargoPath} 为 ${match?.[1] ?? "缺失"}，根版本为 ${version}`);
    }
  }

  return version;
}

/** 读取 agent-desktop 的锁定版本、平台与 sha256。 */
function readAgentDesktopSource() {
  const file = join(repoRoot, "agent-desktop.source.json");

  if (!existsSync(file)) {
    fail(`缺少 agent-desktop 版本锁定文件：${file}`);
  }

  let parsed;

  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`无法解析 ${file}：${error instanceof Error ? error.message : String(error)}`);
  }

  const required = ["repo", "tag", "asset", "platform", "binary", "sha256"];

  for (const key of required) {
    if (typeof parsed[key] !== "string" || parsed[key].trim() === "") {
      fail(`agent-desktop.source.json 缺少字段：${key}`);
    }
  }

  const sha256 = parsed.sha256.trim().toLowerCase();

  if (!/^[a-f0-9]{64}$/u.test(sha256)) {
    fail("agent-desktop.source.json 的 sha256 不是有效的 64 位十六进制字符串。");
  }

  return {
    repo: parsed.repo.trim(),
    tag: parsed.tag.trim(),
    asset: parsed.asset.trim(),
    platform: parsed.platform.trim(),
    binary: parsed.binary.trim(),
    sha256,
  };
}

/** 递归计算目录大小。 */
function directorySize(directory) {
  let total = 0;

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);

    if (entry.isDirectory()) {
      total += directorySize(fullPath);
    } else if (entry.isFile()) {
      total += statSync(fullPath).size;
    }
  }

  return total;
}

/** 格式化大小。 */
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 1. 构建 packages 领域库与 Runtime。
if (!options.skipBuild) {
  console.log("构建领域库与 Runtime……");
  run("pnpm", ["build"], repoRoot);
}

// 2. 定位并校验启动器、值班台与桌宠产物。
const launcherExe = options.launcherExe
  ? resolve(repoRoot, options.launcherExe)
  : firstFile([
      join(launcherDir, "target", "release", "kotana-launcher.exe"),
      join(launcherDir, "target", "debug", "kotana-launcher.exe"),
    ]);

if (!launcherExe || !existsSync(launcherExe)) {
  fail(
    "没有找到启动器 exe。请先执行 `pnpm launcher:build` 或 `pnpm launcher:build:debug`，或通过 --launcher-exe 指定。",
  );
}

const webConsoleExe = options.webConsoleExe
  ? resolve(repoRoot, options.webConsoleExe)
  : firstFile([
      join(
        repoRoot,
        "surfaces",
        "web-console",
        "src-tauri",
        "target",
        "release",
        "kotana-web-console.exe",
      ),
      join(
        repoRoot,
        "surfaces",
        "web-console",
        "src-tauri",
        "target",
        "debug",
        "kotana-web-console.exe",
      ),
    ]);

if (!webConsoleExe || !existsSync(webConsoleExe)) {
  fail(
    "没有找到值班台 exe。请先执行 `pnpm console:build` 或 `pnpm console:build:debug`，或通过 --web-console-exe 指定。",
  );
}

const petSurfaceDir = join(repoRoot, "surfaces", "kotana-pet");
let petExePath;
let petSkinsDir;

if (options.petDir) {
  const customPetDir = resolve(repoRoot, options.petDir);
  petExePath = join(customPetDir, "kotana-pet.exe");
  petSkinsDir = join(customPetDir, "skins");
} else {
  const releaseExe = join(petSurfaceDir, "target", "release", "kotana-pet.exe");
  const debugExe = join(petSurfaceDir, "target", "debug", "kotana-pet.exe");
  petExePath = existsSync(releaseExe) ? releaseExe : debugExe;
  const upstreamPets = join(petSurfaceDir, "skins-upstream", "pets");
  petSkinsDir = existsSync(upstreamPets)
    ? upstreamPets
    : join(petSurfaceDir, "skins");
}

function hasUsablePetSkins(dir) {
  if (!existsSync(dir)) return false;
  const mediaExts = [".webp", ".webm", ".png", ".jpg", ".jpeg", ".gif", ".svg"];
  const hasFile = (sub, exts) => {
    if (!existsSync(sub)) return false;
    return readdirSync(sub, { withFileTypes: true }).some(
      (e) => e.isFile() && exts.some((ext) => e.name.toLowerCase().endsWith(ext)),
    );
  };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const petDir = join(dir, entry.name);
    if (existsSync(join(petDir, "manifest.json"))) {
      if (hasFile(join(petDir, "spritesheet"), [".webp"])) return true;
    } else if (existsSync(join(petDir, "skin.json"))) {
      if (
        hasFile(petDir, mediaExts) ||
        hasFile(join(petDir, "webm"), mediaExts) ||
        hasFile(join(petDir, "images"), mediaExts)
      ) {
        return true;
      }
    }
  }
  return false;
}

if (!existsSync(petExePath) || !hasUsablePetSkins(petSkinsDir)) {
  fail(
    `自研桌宠产物不完整或无可用素材（exe=${petExePath}，skins=${petSkinsDir}）。请先执行 \`pnpm pet:sync-skins\` 与 \`pnpm pet:build\`（或 \`pnpm pet:build:debug\`），或通过 --pet-dir 指定。`,
  );
}

// 3. 把 Runtime 依赖部署到临时目录，再只取需要的部分。
const deployDir = join(outDir, `.deploy-${process.pid}-${Date.now()}`);
rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });

console.log("部署 Runtime 依赖……");
try {
  run(
    "pnpm",
    [
      "--filter",
      "kotana-runtime",
      "deploy",
      "--prod",
      "--legacy",
      "--config.node-linker=hoisted",
      deployDir,
    ],
    repoRoot,
  );
} catch (error) {
  rmSync(deployDir, { recursive: true, force: true });
  throw error;
}

if (
  !existsSync(join(deployDir, "dist")) ||
  !existsSync(join(deployDir, "node_modules")) ||
  !existsSync(join(deployDir, "package.json"))
) {
  rmSync(deployDir, { recursive: true, force: true });
  fail("pnpm deploy 的产物缺少 dist、node_modules 或 package.json。");
}

// 4. 组装输出目录；data/ 与根目录其它文件保留。
rmSync(join(outDir, "app"), { recursive: true, force: true });
rmSync(join(outDir, "pet"), { recursive: true, force: true });
rmSync(join(outDir, "web-console"), { recursive: true, force: true });
mkdirSync(join(outDir, "app"), { recursive: true });
mkdirSync(join(outDir, "web-console"), { recursive: true });
mkdirSync(join(outDir, "data"), { recursive: true });

cpSync(join(deployDir, "dist"), join(outDir, "app", "dist"), { recursive: true });
cpSync(join(deployDir, "node_modules"), join(outDir, "app", "node_modules"), {
  recursive: true,
});
copyFileSync(join(deployDir, "package.json"), join(outDir, "app", "package.json"));
rmSync(deployDir, { recursive: true, force: true });

// host-actions 是独立工具，按源码目录整体复制到 tools/；Node 直接运行 .ts。
rmSync(join(outDir, "tools", "host-actions"), { recursive: true, force: true });
mkdirSync(join(outDir, "tools", "host-actions"), { recursive: true });
cpSync(
  join(repoRoot, "tools", "host-actions", "src"),
  join(outDir, "tools", "host-actions"),
  { recursive: true },
);

// Node 24 不允许在 node_modules/ 下直接剥离 .ts 类型；将依赖原生 TS 剥离的
// 独立工具复制到 tools/<name>/{package.json,src}，由 formal layout 的 tool-paths 指向。
for (const toolName of ["agent-scanner", "software-scanner"]) {
  const srcToolDir = join(repoRoot, "tools", toolName);
  const dstToolDir = join(outDir, "tools", toolName);
  rmSync(dstToolDir, { recursive: true, force: true });
  mkdirSync(dstToolDir, { recursive: true });
  copyFileSync(join(srcToolDir, "package.json"), join(dstToolDir, "package.json"));
  cpSync(join(srcToolDir, "src"), join(dstToolDir, "src"), { recursive: true });
}

// agent-desktop 是随包内置的私有原生工具：只使用 agent-desktop.source.json
// 锁定的官方 win-x64 release 二进制，逐字节校验 sha256 后复制到 tools/。
// 缺失或哈希不一致都直接失败，避免打出没有桌面能力或版本不明的包。
const agentDesktopSource = readAgentDesktopSource();

if (process.platform !== "win32" || process.arch !== "x64") {
  fail(
    `agent-desktop 只锁定了 win-x64 官方二进制，当前平台 ${process.platform}-${process.arch} 无法打包。`,
  );
}

const agentDesktopExe = options.agentDesktopExe
  ? resolve(repoRoot, options.agentDesktopExe)
  : join(repoRoot, "tools", "agent-desktop", agentDesktopSource.binary);

if (!existsSync(agentDesktopExe)) {
  fail(
    `缺少 agent-desktop 二进制：${agentDesktopExe}。请按 agent-desktop.source.json 放入官方 ${agentDesktopSource.tag} 的 win-x64 release 文件。`,
  );
}

const executable = readFileSync(agentDesktopExe);
const sha256 = createHash("sha256").update(executable).digest("hex");

if (sha256 !== agentDesktopSource.sha256) {
  fail(
    `agent-desktop 校验失败：${agentDesktopExe} 的 sha256 为 ${sha256}，与 agent-desktop.source.json 的 ${agentDesktopSource.sha256} 不一致。`,
  );
}

const agentDesktopToolDir = join(outDir, "tools", "agent-desktop");
rmSync(agentDesktopToolDir, { recursive: true, force: true });
mkdirSync(agentDesktopToolDir, { recursive: true });
copyFileSync(agentDesktopExe, join(agentDesktopToolDir, agentDesktopSource.binary));
writeFileSync(
  join(agentDesktopToolDir, "version.json"),
  `${JSON.stringify(
    {
      name: "agent-desktop",
      version: agentDesktopSource.tag.replace(/^v/iu, ""),
      platform: agentDesktopSource.platform,
      executable: agentDesktopSource.binary,
      sha256,
    },
    null,
    2,
  )}\n`,
  "utf8",
);

mkdirSync(join(outDir, "pet"), { recursive: true });
copyFileSync(petExePath, join(outDir, "pet", "kotana-pet.exe"));
cpSync(petSkinsDir, join(outDir, "pet", "skins"), { recursive: true });
copyFileSync(webConsoleExe, join(outDir, "web-console", "kotana-web-console.exe"));
copyFileSync(launcherExe, join(outDir, "kotana-launcher.exe"));
copyFileSync(process.execPath, join(outDir, "node.exe"));

for (const name of ["LICENSE", "NOTICE.md"]) {
  const source = join(repoRoot, name);

  if (existsSync(source)) {
    copyFileSync(source, join(outDir, name));
  }
}

// 安装入口随便携包分发；它只负责把当前包安全落到新的目标目录，
// 不参与 Runtime 启动，也不把自动更新逻辑混入包内。
for (const name of ["install-portable.mjs", "install-kotana.cmd", "portable-manifest.mjs"]) {
  copyFileSync(join(launcherDir, "scripts", name), join(outDir, name));
}
// 5. 输出并立即回读校验清单。data/ 不纳入清单，因为它是运行时可变目录。
try {
  const result = createAndWritePortableManifest(outDir, {
    version: productVersion,
  });
  readAndValidatePortableManifest(outDir, { version: productVersion });
  console.log(
    `\n完整性清单已生成并校验：${result.path}（${result.manifest.files.length} 个固定文件）`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

// 6. 输出清单。
const topLevel = readdirSync(outDir, { withFileTypes: true })
  .filter((entry) => !entry.name.startsWith("."))
  .map((entry) => `${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`);

console.log("\n便携包已生成：", outDir);
console.log(topLevel.map((line) => `  ${line}`).join("\n"));
console.log(`\n总大小：${formatBytes(directorySize(outDir))}`);
console.log(`Runtime 依赖：${formatBytes(directorySize(join(outDir, "app", "node_modules")))}`);
console.log("\n双击 kotana-launcher.exe 即可启动。首次运行会打开设置页。");
