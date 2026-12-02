#!/usr/bin/env node
import { formatAnalysis } from "./analyze.js";
import { TaskAnalyzer } from "./index.js";

/**
 * task-analyzer 入口。
 *
 * 用法：
 * `task-analyzer analyze [--json] [--text <任务文本>]`
 *
 * 不传 `--text` 时从 stdin 读取；Kotana 固定用 `--json` 并通过 stdin 传文本。
 */
const args = process.argv.slice(2);
const command = args[0] ?? "analyze";

if (command !== "analyze") {
  printUsage();
  process.exit(2);
}

const json = args.includes("--json");
const text = readTextFlag(args);

if (text === undefined && process.stdin.isTTY) {
  printUsage();
  process.exit(2);
}

try {
  const input = text === undefined ? await readStdin() : text;
  const result = new TaskAnalyzer().analyze(input);
  process.stdout.write(
    json ? `${JSON.stringify(result, null, 2)}\n` : `${formatAnalysis(result)}\n`,
  );
} catch (error) {
  process.stderr.write(
    `[task-analyzer] 分析失败：${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

/** 读取 --text 的值；`-` 表示继续从 stdin 读取。 */
function readTextFlag(argv) {
  const index = argv.indexOf("--text");

  if (index < 0) {
    return undefined;
  }

  const value = argv[index + 1];

  if (value === undefined) {
    process.stderr.write("[task-analyzer] --text 需要一个值\n");
    process.exit(2);
  }

  return value === "-" ? undefined : value;
}

/** 读取全部 stdin。 */
async function readStdin() {
  const chunks = [];

  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString("utf8");
}

/** 输出用法。 */
function printUsage() {
  process.stderr.write(
    "用法：task-analyzer analyze [--json] [--text <任务文本>]\n",
  );
}
