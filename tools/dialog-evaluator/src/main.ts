#!/usr/bin/env node
/**
 * dialog-evaluator 独立进程入口（./entry）。
 *
 * 支持子命令：
 *   validate --scenarios <绝对路径> [--json]
 *   run      --scenarios <绝对路径> [--label <名称>] [--out <绝对路径>] [--json]
 *   compare  --before <绝对路径> --after <绝对路径> [--json]
 *
 * 所有路径参数必须是绝对路径；退出码：0 成功，2 参数错误，3 文件或运行失败。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DialogEvaluatorError } from "./errors.ts";
import { DialogEvaluator } from "./evaluator.ts";

function printHelp(): void {
  console.log(`用法：node src/main.ts <子命令> [选项]

子命令：
  validate --scenarios <绝对路径> [--json]
      校验场景 JSON 结构与 ID 唯一性

  run --scenarios <绝对路径> [--label <名称>] [--out <绝对路径>] [--json]
      运行提示词检查与预计算回答断言（不访问网络）

  compare --before <绝对路径> --after <绝对路径> [--json]
      对比两份评测报告 JSON

  --help, -h
      显示帮助信息`);
}

function readFlagValue(args: readonly string[], name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === name) {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        throw new DialogEvaluatorError("INVALID_ARGUMENT", `参数 ${name} 缺少取值`);
      }
      return next;
    }
    if (token.startsWith(prefix)) {
      const value = token.slice(prefix.length);
      if (!value) {
        throw new DialogEvaluatorError("INVALID_ARGUMENT", `参数 ${name} 不能为空`);
      }
      return value;
    }
  }
  return undefined;
}

function assertAllowedFlags(args: readonly string[], allowed: ReadonlySet<string>): void {
  const valueFlags = new Set(["--scenarios", "--label", "--out", "--before", "--after"]);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!token.startsWith("-")) {
      throw new DialogEvaluatorError("INVALID_ARGUMENT", `未知位置参数：${token}`);
    }
    const flagName = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (!allowed.has(flagName)) {
      throw new DialogEvaluatorError("INVALID_ARGUMENT", `未知参数：${token}`);
    }
    if (valueFlags.has(flagName) && !token.includes("=")) {
      i += 1;
    }
  }
}

function requireAbsolutePath(value: string | undefined, flagName: string): string {
  if (!value || !value.trim()) {
    throw new DialogEvaluatorError("INVALID_ARGUMENT", `缺少必需参数 ${flagName}`);
  }
  if (!isAbsolute(value)) {
    throw new DialogEvaluatorError(
      "PATH_NOT_ABSOLUTE",
      `${flagName} 必须是绝对路径：${value}`,
    );
  }
  return value;
}

function readJsonFile(filePath: string): unknown {
  if (!existsSync(filePath)) {
    throw new DialogEvaluatorError("FILE_NOT_FOUND", `文件不存在：${filePath}`);
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new DialogEvaluatorError(
      "RUN_FAILED",
      `无法解析 JSON 文件 ${filePath}：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function writeJsonFile(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function exitCodeForError(error: unknown): number {
  if (error instanceof DialogEvaluatorError) {
    if (error.code === "INVALID_ARGUMENT" || error.code === "PATH_NOT_ABSOLUTE") {
      return 2;
    }
    return 3;
  }
  return 3;
}

async function main(argv: readonly string[]): Promise<void> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    printHelp();
    return;
  }

  const command = argv[0];
  const rest = argv.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) {
    printHelp();
    return;
  }

  const evaluator = new DialogEvaluator();
  const jsonMode = rest.includes("--json");

  if (command === "validate") {
    assertAllowedFlags(rest, new Set(["--scenarios", "--json"]));
    const scenariosPath = requireAbsolutePath(readFlagValue(rest, "--scenarios"), "--scenarios");
    const scenarios = evaluator.validateScenarios(readJsonFile(scenariosPath));
    if (jsonMode) {
      console.log(
        JSON.stringify(
          { schemaVersion: 1, ok: true, scenarioCount: scenarios.length, scenariosPath },
          null,
          2,
        ),
      );
    } else {
      console.log(`校验通过：共 ${scenarios.length} 个场景（${scenariosPath}）`);
    }
    return;
  }

  if (command === "run") {
    assertAllowedFlags(rest, new Set(["--scenarios", "--label", "--out", "--json"]));
    const scenariosPath = requireAbsolutePath(readFlagValue(rest, "--scenarios"), "--scenarios");
    const label = readFlagValue(rest, "--label") ?? "current";
    const outRaw = readFlagValue(rest, "--out");
    const outPath = outRaw === undefined ? undefined : requireAbsolutePath(outRaw, "--out");

    const scenarios = evaluator.validateScenarios(readJsonFile(scenariosPath));
    const report = await evaluator.evaluate(scenarios, {
      label,
      skipReason: "CLI 模式只执行提示词与预计算回答断言；在线模型调用请通过库 API 注入 complete 回调。",
    });
    if (outPath !== undefined) {
      writeJsonFile(outPath, report);
    }
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(evaluator.formatSummary(report));
      if (outPath !== undefined) {
        console.log(`结果已写入：${outPath}`);
      }
    }
    return;
  }

  if (command === "compare") {
    assertAllowedFlags(rest, new Set(["--before", "--after", "--json"]));
    const beforePath = requireAbsolutePath(readFlagValue(rest, "--before"), "--before");
    const afterPath = requireAbsolutePath(readFlagValue(rest, "--after"), "--after");
    const before = evaluator.validateReport(readJsonFile(beforePath));
    const after = evaluator.validateReport(readJsonFile(afterPath));
    const diff = evaluator.compareReports(before, after);
    if (jsonMode) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      console.log(evaluator.formatComparison(diff));
    }
    return;
  }

  throw new DialogEvaluatorError("INVALID_ARGUMENT", `未知子命令：${command}`);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  main(process.argv.slice(2)).catch((error) => {
    const code = error instanceof DialogEvaluatorError ? error.code : "RUN_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${code}] ${message}`);
    process.exitCode = exitCodeForError(error);
  });
}
