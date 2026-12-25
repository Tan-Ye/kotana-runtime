import { spawn } from "node:child_process";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 开发环境启动 Tauri 值班台（联调模式）。
 *
 * `tauri dev` 本身不会传 `--data-dir`，这里显式读取 `KOTANA_DATA_DIR`
 * 或仓库根目录 `.kotana-dev`（与启动器及 Kotana 开发环境约定一致）。
 * 若要脱离 Kotana 主程序独立启动并检视完整界面，请用 `pnpm console:standalone`
 * 或浏览器秒开 `pnpm console:preview`。
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envDataDir = process.env["KOTANA_DATA_DIR"]?.trim();
const dataDir = envDataDir
  ? isAbsolute(envDataDir)
    ? envDataDir
    : resolve(process.cwd(), envDataDir)
  : resolve(projectRoot, "..", "..", ".kotana-dev");

const tauriCli = resolve(
  projectRoot,
  "node_modules",
  "@tauri-apps",
  "cli",
  "tauri.js",
);

const child = spawn(
  process.execPath,
  [tauriCli, "dev", "--", "--data-dir", dataDir, ...process.argv.slice(2)],
  {
    cwd: projectRoot,
    stdio: "inherit",
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
