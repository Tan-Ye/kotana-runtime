#!/usr/bin/env node
/**
 * retrieval-evaluator 独立进程入口（./entry）。
 *
 * 支持子命令：
 *   validate --dataset <绝对路径> [--json]
 *   run      --dataset <绝对路径> [--k 1,3,5] [--label <名称>] [--out <绝对路径>] [--json]
 *   compare  --before <绝对路径> --after <绝对路径> [--json]
 *
 * 所有路径参数必须是绝对路径；退出码：0 成功，2 参数错误，3 文件或运行失败。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RetrievalEvaluatorError } from "./errors.ts";
import { RetrievalEvaluator, type RetrievalStrategy } from "./evaluator.ts";

function printHelp(): void {
  console.log(`用法：node src/main.ts <子命令> [选项]

子命令：
  validate --dataset <绝对路径> [--json]
      校验数据集 JSON 结构

  run --dataset <绝对路径> [--k 1,3,5] [--label <名称>] [--out <绝对路径>] [--json]
      运行离线词法基线（若数据集提供 strategyRuns 则一并评测并对比）

  compare --before <绝对路径> --after <绝对路径> [--json]
      对比两份检索评测报告 JSON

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
        throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `参数 ${name} 缺少取值`);
      }
      return next;
    }
    if (token.startsWith(prefix)) {
      const value = token.slice(prefix.length);
      if (!value) {
        throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `参数 ${name} 不能为空`);
      }
      return value;
    }
  }
  return undefined;
}

function assertAllowedFlags(args: readonly string[], allowed: ReadonlySet<string>): void {
  const valueFlags = new Set(["--dataset", "--k", "--label", "--out", "--before", "--after"]);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (!token.startsWith("-")) {
      throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `未知位置参数：${token}`);
    }
    const flagName = token.includes("=") ? token.slice(0, token.indexOf("=")) : token;
    if (!allowed.has(flagName)) {
      throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `未知参数：${token}`);
    }
    if (valueFlags.has(flagName) && !token.includes("=")) {
      i += 1;
    }
  }
}

function requireAbsolutePath(value: string | undefined, flagName: string): string {
  if (!value || !value.trim()) {
    throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `缺少必需参数 ${flagName}`);
  }
  if (!isAbsolute(value)) {
    throw new RetrievalEvaluatorError(
      "PATH_NOT_ABSOLUTE",
      `${flagName} 必须是绝对路径：${value}`,
    );
  }
  return value;
}

function parseKsFlag(raw: string | undefined): number[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => Number(p));
  if (parts.length === 0 || parts.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `--k 必须是逗号分隔的正整数：${raw}`);
  }
  return parts;
}

function readJsonFile(filePath: string): unknown {
  if (!existsSync(filePath)) {
    throw new RetrievalEvaluatorError("FILE_NOT_FOUND", `文件不存在：${filePath}`);
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new RetrievalEvaluatorError(
      "INVALID_DATASET",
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
  if (error instanceof RetrievalEvaluatorError) {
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

  const jsonMode = rest.includes("--json");

  if (command === "validate") {
    assertAllowedFlags(rest, new Set(["--dataset", "--json"]));
    const datasetPath = requireAbsolutePath(readFlagValue(rest, "--dataset"), "--dataset");
    const evaluator = new RetrievalEvaluator();
    const dataset = evaluator.validateDataset(readJsonFile(datasetPath));
    if (jsonMode) {
      console.log(
        JSON.stringify(
          {
            schemaVersion: 1,
            ok: true,
            corpusSize: dataset.documents.length,
            queryCount: dataset.queries.length,
            strategyRunNames: Object.keys(dataset.strategyRuns ?? {}),
            datasetPath,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `校验通过：语料 ${dataset.documents.length} 条，查询 ${dataset.queries.length} 条（${datasetPath}）`,
      );
    }
    return;
  }

  if (command === "run") {
    assertAllowedFlags(rest, new Set(["--dataset", "--k", "--label", "--out", "--json"]));
    const datasetPath = requireAbsolutePath(readFlagValue(rest, "--dataset"), "--dataset");
    const ks = parseKsFlag(readFlagValue(rest, "--k"));
    const label = readFlagValue(rest, "--label") ?? "current";
    const outRaw = readFlagValue(rest, "--out");
    const outPath = outRaw === undefined ? undefined : requireAbsolutePath(outRaw, "--out");

    const evaluator = new RetrievalEvaluator(ks === undefined ? {} : { ks });
    const dataset = evaluator.validateDataset(readJsonFile(datasetPath));
    const strategies: RetrievalStrategy[] = [evaluator.createLexicalBaselineStrategy()];

    for (const [name, runMap] of Object.entries(dataset.strategyRuns ?? {})) {
      if (name === "lexical-baseline") continue;
      strategies.push({
        name,
        retrieve: (query) => runMap[query.id] ?? [],
      });
    }

    const report = await evaluator.evaluate(dataset, strategies, {
      label,
      baselineStrategy: "lexical-baseline",
    });
    if (outPath !== undefined) {
      writeJsonFile(outPath, report);
    }
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(evaluator.formatReport(report));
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
    const evaluator = new RetrievalEvaluator();
    const diff = evaluator.compareReports(
      evaluator.validateReport(readJsonFile(beforePath)),
      evaluator.validateReport(readJsonFile(afterPath)),
    );
    if (jsonMode) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      console.log(evaluator.formatComparison(diff));
    }
    return;
  }

  throw new RetrievalEvaluatorError("INVALID_ARGUMENT", `未知子命令：${command}`);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectExecution()) {
  main(process.argv.slice(2)).catch((error) => {
    const code = error instanceof RetrievalEvaluatorError ? error.code : "STRATEGY_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${code}] ${message}`);
    process.exitCode = exitCodeForError(error);
  });
}
