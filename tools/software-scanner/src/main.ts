#!/usr/bin/env node
import { SoftwareScanner } from "./index.ts";
import { formatScanReport } from "./scan.ts";

/**
 * software-scanner 入口。
 *
 * 用法：
 * `software-scanner scan [--json] [--timeout <毫秒>] [--drives C,D] [--include-uncallable | --all]`
 *
 * 默认只返回可调用软件；`--include-uncallable` 追加目录内的不可调用条目，
 * `--all` 再追加注册表里未收录的其他已安装程序。
 * Kotana 调用时固定 `--json`，读取结构化结果；终端里直接运行则输出易读清单。
 */
const args: string[] = process.argv.slice(2);
const command = args[0] ?? "scan";

if (command !== "scan") {
  printUsage();
  process.exit(2);
}

const json = args.includes("--json");
const timeoutMs = clampTimeout(readFlag("--timeout"));
const drives = readDrives();
const includeAll = args.includes("--all");
const includeUncallable = includeAll || args.includes("--include-uncallable");
const registeredExecutors = readListFlag("--registered-executors");

try {
  const result = await new SoftwareScanner().scan({
    timeoutMs,
    ...(drives === undefined ? {} : { drives }),
    includeUncallable,
    includeAll,
    ...(registeredExecutors === undefined ? {} : { registeredExecutors }),
  });
  process.stdout.write(
    json ? `${JSON.stringify(result, null, 2)}\n` : `${formatScanReport(result)}\n`,
  );
} catch (error) {
  process.stderr.write(
    `[software-scanner] 检测失败：${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

/** 默认 5 秒，限制在 500 毫秒到 15 秒之间。 */
function clampTimeout(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "5000", 10);

  if (!Number.isFinite(parsed)) {
    return 5_000;
  }

  return Math.min(15_000, Math.max(500, parsed));
}

function readFlag(name: string): string | undefined {
  const index = args.indexOf(name);

  if (index < 0) {
    return undefined;
  }

  return args[index + 1];
}

/** 读取逗号分隔的列表参数。 */
function readListFlag(name: string): string[] | undefined {
  const value = readFlag(name);
  const values = (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

  return values.length === 0 ? undefined : values;
}

/** 读取 `--drives C,D`，也兼容被空格拆开的 `--drives C D`。 */
function readDrives(): string[] | undefined {
  const values: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--drives") {
      continue;
    }

    let cursor = index + 1;

    while (cursor < args.length && !args[cursor].startsWith("--")) {
      values.push(
        ...args[cursor]
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part !== ""),
      );
      cursor += 1;
    }

    index = cursor - 1;
  }

  return values.length === 0 ? undefined : values;
}

function printUsage(): void {
  process.stderr.write(
    "用法：software-scanner scan [--json] [--timeout <毫秒>] [--drives C,D] [--registered-executors a,b] [--include-uncallable | --all]\n",
  );
}
