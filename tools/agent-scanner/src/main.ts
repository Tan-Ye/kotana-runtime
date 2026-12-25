#!/usr/bin/env node
import { AgentScanner } from "./index.ts";
import {
  UnsupportedAgentError,
  formatInvokeResult,
} from "./invoke.ts";
import { formatAgentHealthReport } from "./health.ts";
import { formatScanReport } from "./scan.ts";

/**
 * agent-scanner 入口。
 *
 * 用法：
 * `agent-scanner scan [--json] [--no-services] [--timeout <毫秒>]`
 * `agent-scanner health [--json] [--timeout <毫秒>]`
 * `agent-scanner invoke --id <agent-id> [--text <文本>] [--json] [--timeout <毫秒>]`
 *
 * scan / health 都是安全探测，不会发起模型对话；invoke 是显式真实调用，会消耗
 * 额度或创建会话，只能由调用方在用户确认后触发。
 */
const args: string[] = process.argv.slice(2);
const command = args[0] ?? "scan";

if (command === "scan") {
  await runScan();
} else if (command === "health") {
  await runHealth();
} else if (command === "invoke") {
  await runInvoke();
} else {
  printUsage();
  process.exit(2);
}

/** 扫描本机 agent。 */
async function runScan(): Promise<void> {
  const json = args.includes("--json");
  const includeServices = !args.includes("--no-services");
  const timeoutMs = clampTimeout(readFlag("--timeout"), 200, 10_000, 2_000);

  try {
    const result = await new AgentScanner().scan({ includeServices, timeoutMs });
    process.stdout.write(
      json ? `${JSON.stringify(result, null, 2)}\n` : `${formatScanReport(result)}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `[agent-scanner] 检测失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

/** 巡检已接入 agent 的健康状态。 */
async function runHealth(): Promise<void> {
  const json = args.includes("--json");
  const timeoutMs = clampTimeout(readFlag("--timeout"), 200, 10_000, 2_000);

  try {
    const result = await new AgentScanner().health({ timeoutMs });
    process.stdout.write(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : `${formatAgentHealthReport(result)}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `[agent-scanner] 巡检失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

/** 真实调用一次 agent。 */
async function runInvoke(): Promise<void> {
  const json = args.includes("--json");
  const id = readFlag("--id");

  if (id === undefined || id.trim() === "") {
    printUsage();
    process.exit(2);
  }

  const timeoutMs = clampTimeout(readFlag("--timeout"), 5_000, 300_000, 120_000);
  const text = readFlag("--text");

  try {
    const result = await new AgentScanner().invoke(id, {
      ...(text === undefined ? {} : { text }),
      timeoutMs,
    });
    process.stdout.write(
      json ? `${JSON.stringify(result, null, 2)}\n` : `${formatInvokeResult(result)}\n`,
    );
  } catch (error) {
    if (error instanceof UnsupportedAgentError) {
      process.stderr.write(`[agent-scanner] ${error.message}\n`);
      process.exit(2);
    }

    process.stderr.write(
      `[agent-scanner] 调用失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

/** 解析数值参数并夹在区间内。 */
function clampTimeout(
  value: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  const parsed = Number.parseInt(value ?? String(fallback), 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, parsed));
}

function readFlag(name: string): string | undefined {
  const index = args.indexOf(name);

  if (index < 0) {
    return undefined;
  }

  return args[index + 1];
}

function printUsage(): void {
  process.stderr.write(
    [
      "用法：",
      "  agent-scanner scan [--json] [--no-services] [--timeout <毫秒>]",
      "  agent-scanner health [--json] [--timeout <毫秒>]",
      "  agent-scanner invoke --id <agent-id> [--text <文本>] [--json] [--timeout <毫秒>]",
      "",
    ].join("\n"),
  );
}
