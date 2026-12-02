#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runHeadless } from "./headless.js";
import { runCli } from "./main.js";

/** Kotana CLI 的顶层子命令。 */
export type KotanaCommand = "cli" | "run" | "help";

/** 解析 kotana 的顶层命令，并保留子命令参数。 */
export function parseKotanaCommand(
  argv: readonly string[],
): { readonly command: KotanaCommand; readonly args: readonly string[] } {
  const [first, ...rest] = argv;

  if (!first || first === "cli") {
    return { command: "cli", args: first ? rest : [] };
  }

  if (first === "run") {
    return { command: "run", args: rest };
  }

  if (first === "help" || first === "--help" || first === "-h") {
    return { command: "help", args: rest };
  }

  throw new Error(`未知 kotana 子命令：${first}`);
}

/** 顶层命令帮助文本。 */
export const KOTANA_HELP = `Kotana 本地运行时

用法：
  kotana cli [选项]
  kotana run [选项]
  kotana help

当前子命令：
  cli                   启动本地交互式 Runtime
  run                   启动无头常驻 Runtime（供启动器使用）
  help                  显示帮助
`;

/** 启动 Kotana 顶层 CLI。 */
export async function runKotana(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parseKotanaCommand(argv);

  if (parsed.command === "help") {
    process.stdout.write(KOTANA_HELP);
    return;
  }

  if (parsed.command === "run") {
    await runHeadless(parsed.args);
    return;
  }

  await runCli(parsed.args);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runKotana().catch((error: unknown) => {
    process.stderr.write(`启动失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
