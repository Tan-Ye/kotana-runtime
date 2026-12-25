// 开发模式启动器：先构建 debug 版 Rust 启动器，再复制到临时目录启动。
//
// 受限 IDE 终端会把工作区里的 exe 固定为 Low 完整性；Low IL 无法向 Explorer
// 发送托盘消息，Shell_NotifyIcon 会返回 ERROR_ACCESS_DENIED(5)。把 exe 复制到
// 临时目录再启动可以保持正常完整性，同时继续继承终端环境与输出。
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const launcherDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(launcherDir, "..");
const suffix = process.platform === "win32" ? ".exe" : "";
const executable = join(launcherDir, "target", "debug", `kotana-launcher${suffix}`);

const build = spawnSync(
  "cargo",
  ["build", "--manifest-path", join(launcherDir, "Cargo.toml")],
  { cwd: launcherDir, stdio: "inherit", shell: true },
);

if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

if (!existsSync(executable)) {
  console.error(`没有找到启动器构建产物：${executable}`);
  process.exit(1);
}

const tempDir = join(tmpdir(), "kotana-launcher-dev");
await mkdir(tempDir, { recursive: true });
const tempExe = join(
  tempDir,
  `kotana-launcher-${String(process.pid)}-${String(Date.now())}${suffix}`,
);
await copyFile(executable, tempExe);

// 清理旧副本；正在运行的副本被占用，删除失败可以忽略。
for (const name of await readdir(tempDir).catch(() => [])) {
  const path = join(tempDir, name);
  if (!name.startsWith("kotana-launcher-") || path === tempExe) continue;
  await rm(path, { force: true }).catch(() => undefined);
}

console.log(`已从临时目录启动：${tempExe}`);
console.log("（避开受限终端把工作区 exe 降为 Low 完整性，托盘才能正常显示。）");

const child = spawn(tempExe, [], {
  cwd: repoRoot,
  env: { ...process.env, KOTANA_LAUNCHER_ROOT: repoRoot },
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error(`启动失败：${error.message}`);
  void cleanupTempExe(tempExe).finally(() => process.exit(1));
});

child.on("exit", (code, signal) => {
  // 进程刚退出时 exe 可能仍被占用；重试删除，完成后再退出 dev 脚本。
  const exitCode = code ?? (signal ? 1 : 0);
  void cleanupTempExe(tempExe).finally(() => process.exit(exitCode));
});

/** 删除临时 exe；被占用时短暂重试。 */
async function cleanupTempExe(path) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(path, { force: true });
      return;
    } catch {
      await delay(300);
    }
  }
}

/** 延迟工具。 */
function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
