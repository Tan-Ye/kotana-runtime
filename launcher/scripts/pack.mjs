// 组装可双击运行的便携包：
// node.exe + kotana-launcher.exe + app/{dist,node_modules,package.json}
// + pet/ + web-console/ + data/
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  --pet-dir <路径>         指定桌宠目录（包含 win-unpacked 与 version.json）`);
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

/** 打印错误并退出。 */
function fail(message) {
  console.error(`\n打包失败：${message}\n`);
  process.exit(1);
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

// 1. 构建 Runtime。
if (!options.skipBuild) {
  console.log("构建 Runtime……");
  run("pnpm", ["--dir", "app", "build"], repoRoot);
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
        "web-console",
        "src-tauri",
        "target",
        "release",
        "kotana-web-console.exe",
      ),
      join(
        repoRoot,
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

const petDir = options.petDir
  ? resolve(repoRoot, options.petDir)
  : join(appDir, "resources", "pet");

if (
  !existsSync(join(petDir, "win-unpacked", "dsh-pet.exe")) ||
  !existsSync(join(petDir, "version.json"))
) {
  fail(
    `桌宠目录不完整：${petDir}（需要 win-unpacked/dsh-pet.exe 和 version.json）。请先执行 \`pnpm pet:build\` 与 \`pnpm pet:stage\`，或通过 --pet-dir 指定。`,
  );
}

// 3. 把 Runtime 依赖部署到临时目录，再只取需要的部分。
const deployDir = join(outDir, `.deploy-${process.pid}-${Date.now()}`);
rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });

console.log("部署 Runtime 依赖……");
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

cpSync(petDir, join(outDir, "pet"), { recursive: true });
copyFileSync(webConsoleExe, join(outDir, "web-console", "kotana-web-console.exe"));
copyFileSync(launcherExe, join(outDir, "kotana-launcher.exe"));
copyFileSync(process.execPath, join(outDir, "node.exe"));

for (const name of ["LICENSE", "NOTICE.md"]) {
  const source = join(repoRoot, name);

  if (existsSync(source)) {
    copyFileSync(source, join(outDir, name));
  }
}

// 5. 输出清单。
const topLevel = readdirSync(outDir, { withFileTypes: true })
  .filter((entry) => !entry.name.startsWith("."))
  .map((entry) => `${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`);

console.log("\n便携包已生成：", outDir);
console.log(topLevel.map((line) => `  ${line}`).join("\n"));
console.log(`\n总大小：${formatBytes(directorySize(outDir))}`);
console.log(`Runtime 依赖：${formatBytes(directorySize(join(outDir, "app", "node_modules")))}`);
console.log("\n双击 kotana-launcher.exe 即可启动。首次运行会打开设置页。");
