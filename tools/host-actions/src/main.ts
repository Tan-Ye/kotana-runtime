#!/usr/bin/env node
/**
 * host-actions 进程入口。
 *
 * 只接受结构化 JSON 动作，执行结果以 JSON 写到 stdout；
 * 失败时同样输出结构化结果，并用非零退出码告知调用方。
 */
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { HostActionExecutor } from "./executor.ts";
import { parseHostAction } from "./actions.ts";
import { listHostTargets } from "./targets.ts";

/** 命令行用法。 */
const USAGE = `host-actions 宿主机动作执行器

用法：
  host-actions run --json '<动作 JSON>'
  host-actions run --file <动作文件>
  host-actions list-targets

动作示例：
  {"action":"browser.open","target":"chrome","url":"https://example.com"}
  {"action":"app.launch","target":"chrome","args":{"url":"https://example.com"}}
`;

/** 解析 run 子命令。 */
interface RunArguments {
  readonly json?: string;
  readonly file?: string;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }

  if (command === "list-targets") {
    process.stdout.write(
      `${JSON.stringify({ schemaVersion: 1, targets: listHostTargets() }, null, 2)}\n`,
    );
    return 0;
  }

  if (command !== "run") {
    process.stderr.write(`未知命令：${command}\n${USAGE}`);
    return 2;
  }

  const parsed = parseRunArguments(rest);

  if (parsed === null) {
    process.stderr.write(USAGE);
    return 2;
  }

  let text: string | undefined;
  if (parsed.file !== undefined) {
    if (!isAbsolute(parsed.file)) {
      process.stderr.write(`--file 必须是绝对路径：${parsed.file}\n`);
      return 2;
    }
    try {
      text = await readFile(parsed.file, "utf8");
    } catch (error) {
      process.stderr.write(`无法读取动作文件：${messageOf(error)}\n`);
      return 2;
    }
  } else {
    text = parsed.json;
  }

  if (text === undefined || text.trim() === "") {
    process.stderr.write("缺少动作 JSON\n");
    return 2;
  }

  let action: ReturnType<typeof parseHostAction>;

  try {
    action = parseHostAction(JSON.parse(text));
  } catch (error) {
    process.stderr.write(`动作无效：${messageOf(error)}\n`);
    return 2;
  }

  const executor = new HostActionExecutor();
  const result = await executor.run(action);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

/** 解析 --json / --file；两种形式只能出现一个。 */
function parseRunArguments(args: readonly string[]): RunArguments | null {
  let json: string | undefined;
  let file: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (argument === "--json") {
      if (json !== undefined) return null;
      json = args[++index];

      if (!json) return null;
      continue;
    }

    if (argument === "--file") {
      if (file !== undefined) return null;
      file = args[++index];

      if (!file) return null;
      continue;
    }

    return null;
  }

  if (json !== undefined && file !== undefined) {
    return null;
  }

  if (json === undefined && file === undefined) {
    return null;
  }

  return {
    ...(json === undefined ? {} : { json }),
    ...(file === undefined ? {} : { file }),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMainModule(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)).toLowerCase() ===
      realpathSync(process.argv[1]).toLowerCase()
    );
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`执行失败：${messageOf(error)}\n`);
      process.exitCode = 1;
    });
}
