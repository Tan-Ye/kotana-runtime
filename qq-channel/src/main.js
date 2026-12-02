#!/usr/bin/env node
import { QqChannelServer } from "./index.js";

/**
 * QQ 外接工具入口。
 *
 * 由 Kotana 以子进程方式拉起：
 * `node qq-channel/src/main.js serve --data-dir <绝对路径> [--outbox <绝对路径>]`
 * 通信走 stdin/stdout 的 JSONL 协议，stderr 只放诊断日志。
 */
const args = process.argv.slice(2);
const command = args[0];

if (command !== "serve") {
  process.stderr.write("用法：qq-channel serve --data-dir <绝对路径> [--outbox <绝对路径>]\n");
  process.exit(2);
}

const dataDir = readFlag("--data-dir");
const outboxPath = readFlag("--outbox");

if (!dataDir) {
  process.stderr.write("缺少 --data-dir\n");
  process.exit(2);
}

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

try {
  await new QqChannelServer({ dataDir, outboxPath }).start();
} catch (error) {
  process.stderr.write(
    `[qq-channel] 启动失败：${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

/** 读取 `--name value` 形式的参数。 */
function readFlag(name) {
  const index = args.indexOf(name);

  if (index < 0) {
    return undefined;
  }

  const value = args[index + 1];

  if (value === undefined || value.startsWith("--")) {
    throw new Error(`缺少 ${name} 的值`);
  }

  return value;
}
