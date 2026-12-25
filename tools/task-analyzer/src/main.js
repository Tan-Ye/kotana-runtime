#!/usr/bin/env node
import { formatAnalysis } from "./analyze.js";
import { TaskAnalyzer } from "./index.js";

/** stdin 最大允许字节数（256 KiB），避免超大输入导致 OOM。 */
const MAX_STDIN_BYTES = 256 * 1024;

/**
 * task-analyzer 入口。
 *
 * 用法：
 * `task-analyzer analyze [--json] [--text <任务文本>]`
 *
 * 不传 `--text` 时从 stdin 读取；Kotana 固定用 `--json` 并通过 stdin 传文本。
 */
async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "analyze";

  if (command === "--help" || command === "-h" || command === "help") {
    printUsage();
    process.exitCode = 0;
    return;
  }

  if (command !== "analyze") {
    printUsage();
    process.exitCode = 2;
    return;
  }

  const parsed = parseAnalyzeArgs(args.slice(1));
  if (parsed === null) {
    printUsage();
    process.exitCode = 2;
    return;
  }

  if (parsed.text === undefined && process.stdin.isTTY) {
    printUsage();
    process.exitCode = 2;
    return;
  }

  try {
    const input = parsed.text === undefined ? await readStdin() : parsed.text;
    const result = new TaskAnalyzer().analyze(input);
    process.stdout.write(
      parsed.json ? `${JSON.stringify(result, null, 2)}\n` : `${formatAnalysis(result)}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `[task-analyzer] 分析失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

/** 严格解析 analyze 参数，拒绝未知参数和被吞掉的标志。 */
function parseAnalyzeArgs(argv) {
  let json = false;
  let text;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--text") {
      const value = argv[index + 1];
      if (value === undefined || value === "--json" || value === "--text") {
        process.stderr.write("[task-analyzer] --text 需要一个值\n");
        return null;
      }
      index += 1;
      text = value === "-" ? undefined : value;
      continue;
    }
    if (arg.startsWith("--text=")) {
      const value = arg.slice("--text=".length);
      text = value === "-" ? undefined : value;
      continue;
    }
    process.stderr.write(`[task-analyzer] 未知参数：${arg}\n`);
    return null;
  }

  return { json, text };
}

/** 读取 stdin，限制最大字节数防止 OOM。 */
async function readStdin() {
  const chunks = [];
  let total = 0;

  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_STDIN_BYTES) {
      throw new Error(`标准输入超过最大限制（${MAX_STDIN_BYTES} 字节）`);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks).toString("utf8");
}

/** 输出用法。 */
function printUsage() {
  process.stderr.write(
    "用法：task-analyzer analyze [--json] [--text <任务文本>]\n",
  );
}

await main();
