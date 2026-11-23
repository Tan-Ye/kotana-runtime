import { copyFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execPath } from "node:process";

/** 将当前构建环境的 Node.js 复制为 Tauri 随包 Runtime。 */
const destination = resolve(
  "src-tauri",
  "resources",
  "node",
  process.platform === "win32" ? "node.exe" : "node",
);
await mkdir(dirname(destination), { recursive: true });
await copyFile(execPath, destination);
console.log(`已准备 Tauri Node Runtime：${destination}`);