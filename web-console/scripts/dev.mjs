import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * 开发环境启动值班台。
 *
 * `tauri dev` 不会自动传 `--data-dir`，而值班台要求显式数据目录；
 * 这里统一指向 `app/.kotana-dev`，与 Runtime 的开发数据目录保持一致。
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(projectRoot, "..", "app", ".kotana-dev");
const command = `pnpm exec tauri dev -- --data-dir "${dataDir}"`;

const child = spawn(command, {
  cwd: projectRoot,
  stdio: "inherit",
  shell: true,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
