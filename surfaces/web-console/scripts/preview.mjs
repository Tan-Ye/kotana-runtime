import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 浏览器秒开离线界面检视模式。
 *
 * 自动注入 `VITE_KOTANA_STANDALONE=1` 启动 Vite 开发服务器（http://localhost:1420），
 * 无需编译 Rust 或拉起 Kotana 主程序即可实时热更新预览全部界面与交互。
 */
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const viteBin = resolve(projectRoot, "node_modules", "vite", "bin", "vite.js");

const child = spawn(
  process.execPath,
  [viteBin, "--config", "web/vite.config.ts", ...process.argv.slice(2)],
  {
    cwd: projectRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_KOTANA_STANDALONE: "1",
    },
  },
);

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
