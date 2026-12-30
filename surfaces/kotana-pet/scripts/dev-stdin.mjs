/**
 * 独立调试脚本：按 `TOOLS_API.md` 显式传入 `--runtime-dir`、`--skins-dir` 与 `--stdio`
 * 拉起 `kotana-pet.exe`，打印 stdout 事件流并允许通过终端测试常用命令。
 *
 * 用法：
 *   node scripts/dev-stdin.mjs [--test-skins] [--runtime-dir <路径>] [--skins-dir <路径>]
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { hasUsableLocalAssets } from "./sync-skins.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const petRoot = resolve(here, "..");
const args = process.argv.slice(2);
const readFlag = (flag) => {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new Error(`参数 ${flag} 缺少取值`);
  }
  return resolve(val);
};
const useTestSkins = args.includes("--test-skins");
const runtimeDirOverride = readFlag("--runtime-dir");
const skinsDirOverride = readFlag("--skins-dir");

const releaseExe = join(petRoot, "target", "release", "kotana-pet.exe");
const debugExe = join(petRoot, "target", "debug", "kotana-pet.exe");
const exePath = existsSync(releaseExe) ? releaseExe : debugExe;
if (!existsSync(exePath)) {
  console.error(`找不到调试二进制：${exePath}\n请先构建 surfaces/kotana-pet。`);
  process.exit(1);
}

const runtimeDir = runtimeDirOverride ?? join(tmpdir(), "kotana-pet-dev");
const upstreamPets = join(petRoot, "skins-upstream", "pets");
const legacySkinsDir = join(petRoot, "skins");
const defaultSkinsDir = existsSync(upstreamPets)
  ? upstreamPets
  : existsSync(legacySkinsDir)
    ? legacySkinsDir
    : upstreamPets;
const skinsDir =
  skinsDirOverride ?? (useTestSkins ? join(petRoot, "test-skins") : defaultSkinsDir);

if (!hasUsableLocalAssets(skinsDir)) {
  console.log(
    `[dev-stdin] 未在 ${skinsDir} 找到可用桌宠素材，已跳过启动。\n请先运行 node scripts/sync-skins.mjs（或 pnpm sync:skins）拉取素材，或加 --test-skins 使用占位皮肤测试。`,
  );
  process.exit(0);
}

const child = spawn(
  exePath,
  ["--runtime-dir", runtimeDir, "--skins-dir", skinsDir, "--stdio"],
  { stdio: ["pipe", "pipe", "inherit"] },
);

const send = (cmd, payload = {}) => {
  child.stdin.write(`${JSON.stringify({ cmd, payload })}\n`);
};

const outRl = createInterface({ input: child.stdout });
outRl.on("line", (line) => {
  console.log("[pet -> host]", line);
  try {
    const parsed = JSON.parse(line);
    if (parsed.event === "ready") {
      send("menu.set", {
        items: [
          {
            id: "toggle-console",
            label: "打开主界面",
            event: "console.toggle",
            payload: { source: "pet-dev" },
          },
        ],
      });
      send("bubble.show", { text: "Kotana 自研桌宠已就绪！右键试试自定义菜单～", durationMs: 5000 });
    }
  } catch {
    // 忽略非 JSON 行
  }
});

console.log("已启动 kotana-pet。可输入：bubble <文本> | state <idle|busy|waiting|error> | skin <id> | play <动作名> | quit");
const inRl = createInterface({ input: process.stdin });
inRl.on("line", (raw) => {
  const line = raw.trim();
  if (!line) return;
  if (line === "quit" || line === "exit") {
    send("shutdown");
    inRl.close();
    return;
  }
  const [verb, ...rest] = line.split(" ");
  const arg = rest.join(" ").trim();
  if (verb === "bubble") send("bubble.show", { text: arg || "测试气泡" });
  else if (verb === "state") send("state.set", { state: arg || "idle" });
  else if (verb === "skin") send("settings.apply", { skinId: arg });
  else if (verb === "play") send("action.play", { actionId: arg, loop: false });
  else console.log("未知指令，支持：bubble / state / skin / play / quit");
});

child.on("exit", (code) => {
  console.log(`kotana-pet 已退出（code=${String(code)}）`);
  process.exit(code ?? 0);
});
