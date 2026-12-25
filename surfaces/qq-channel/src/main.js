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

let parsed;
try {
  parsed = parseServeArgs(args.slice(1));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

const shutdownController = new AbortController();
const requestShutdown = () => shutdownController.abort();
process.once("SIGTERM", requestShutdown);
process.once("SIGINT", requestShutdown);

try {
  await new QqChannelServer({
    dataDir: parsed.dataDir,
    ...(parsed.outboxPath === undefined ? {} : { outboxPath: parsed.outboxPath }),
    signal: shutdownController.signal,
  }).start();
} catch (error) {
  process.stderr.write(
    `[qq-channel] 启动失败：${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}

/** 解析 serve 子命令参数，支持 --flag=value 并拒绝未知参数。 */
function parseServeArgs(rest) {
  /** @type {string | undefined} */
  let dataDir;
  /** @type {string | undefined} */
  let outboxPath;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--data-dir") {
      const value = rest[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("缺少 --data-dir 的值");
      }
      dataDir = value;
      continue;
    }
    if (arg.startsWith("--data-dir=")) {
      const value = arg.slice("--data-dir=".length);
      if (!value) {
        throw new Error("缺少 --data-dir 的值");
      }
      dataDir = value;
      continue;
    }
    if (arg === "--outbox") {
      const value = rest[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("缺少 --outbox 的值");
      }
      outboxPath = value;
      continue;
    }
    if (arg.startsWith("--outbox=")) {
      const value = arg.slice("--outbox=".length);
      if (!value) {
        throw new Error("缺少 --outbox 的值");
      }
      outboxPath = value;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }

  if (!dataDir) {
    throw new Error("缺少 --data-dir");
  }

  return { dataDir, outboxPath };
}
