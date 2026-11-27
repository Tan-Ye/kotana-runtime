import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { qrConnect } from "@tencent-connect/qqbot-connector";
import { RuntimeCancellationError } from "../application/runtime-service.js";
import { createRuntime } from "../runtime/create-runtime.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { startQqChannel, type RunningQqChannel } from "../runtime/qq-channel.js";
import { startQqOutbox, type RunningQqOutbox } from "../runtime/qq-outbox.js";
import {
  deleteQqCredentials,
  readQqCredentials,
  writeQqCredentials,
} from "../adapters/channels/qq-credentials.js";
import { CLI_HELP, parseCliArgs } from "./options.js";
import type { RuntimeRunResult, RuntimeStreamEvent } from "../application/runtime-service.js";

/** 启动本地交互式 CLI。 */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = parseCliArgs(argv);

  if (options.help) {
    output.write(CLI_HELP);
    return;
  }

  loadDotEnv({ path: options.envFile });

  const readline = createInterface({ input, output });
  const runtime = createRuntime({
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
  });
  let sessionId = options.sessionId;
  let qqChannel: RunningQqChannel | null = null;
  let qqOutbox: RunningQqOutbox | null = null;

  const qqLog = (level: string, message: string) => {
    if (level !== "info") {
      output.write(`[qq] ${message}\n`);
    }
  };

  const stopQqOutbox = (): void => {
    if (qqOutbox === null) {
      return;
    }

    qqOutbox.stop();
    qqOutbox = null;
  };

  // 通道一断就停掉 outbox，避免队列被一个死连接消费。
  const syncQqOutbox = (): void => {
    if (qqChannel === null) {
      stopQqOutbox();
      return;
    }

    if (qqOutbox !== null) {
      return;
    }

    qqOutbox = startQqOutbox({
      filePath: join(runtime.config.dataDir, "outbox", "qq.jsonl"),
      send: (text) => (qqChannel as RunningQqChannel).channel.sendToOwner(text),
      log: qqLog,
    });
  };

  try {
    output.write("Kotana Runtime CLI 已启动。输入 /help 查看命令，输入 /exit 退出。\n");

    const credentials = await readQqCredentials(runtime.config.dataDir);

    if (credentials) {
      output.write("QQ 已绑定，正在后台连接（提醒和日报队列会自动推到这个私聊）……\n");
      void startQqChannel({
        dataDir: runtime.config.dataDir,
        runtimeService: runtime.runtimeService,
        sessionService: runtime.sessionService,
        log: qqLog,
      })
        .then((running) => {
          if (running === null) {
            return;
          }

          qqChannel = running;
          syncQqOutbox();
          output.write(`QQ 通道已连接：${running.channel.status().state}\n`);
        })
        .catch((error: unknown) => {
          output.write(`[qq] 自动连接失败：${getErrorMessage(error)}\n`);
        });
    }

    if (sessionId) {
      const session = await runtime.sessionService.get(sessionId);

      if (!session) {
        throw new Error(`会话不存在：${sessionId}`);
      }

      output.write(`已恢复会话：${session.id}\n`);
    }

    while (true) {
      let line: string;

      try {
        line = await readline.question(sessionId ? `kotana[${sessionId}]> ` : "kotana> ");
      } catch (error) {
        if (isReadlineClosedError(error)) {
          output.write("\n已退出 Kotana Runtime CLI。\n");
          return;
        }

        throw error;
      }

      const command = line.trim();

      if (!command) {
        continue;
      }

      if (command === "/exit" || command === "/quit") {
        output.write("已退出 Kotana Runtime CLI。\n");
        return;
      }

      if (command === "/qq" || command.startsWith("/qq ")) {
        const subcommand = command.slice("/qq".length).trim().split(/\s+/)[0] ?? "status";

        // bind/off 会重建或拆除通道，先把队列消费者停掉，避免它继续用旧连接发消息。
        if (subcommand === "bind" || subcommand === "off") {
          stopQqOutbox();
        }

        qqChannel = await handleQqCommand(command, runtime, qqChannel);
        syncQqOutbox();
        continue;
      }

      try {
        const nextSessionId = await handleCliCommand(command, runtime, sessionId);
        sessionId = nextSessionId;
      } catch (error) {
        if (error instanceof RuntimeCancellationError) {
          output.write("已取消本次生成。\n");
        } else {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }
      }
    }
  } finally {
    readline.close();

    stopQqOutbox();

    if (qqChannel !== null) {
      await qqChannel.router.stop().catch(() => undefined);
    }
  }
}

/**
 * 处理 /qq 子命令。
 *
 * bind 会阻塞到扫码完成：二维码在终端打印，手机 QQ 扫码后把凭据写进本地
 * 数据目录，并在当前进程内直接启动通道（桌面端下次启动也会自动连接）。
 */
async function handleQqCommand(
  line: string,
  runtime: ReturnType<typeof createRuntime>,
  current: RunningQqChannel | null,
): Promise<RunningQqChannel | null> {
  const subcommand = line.slice("/qq".length).trim() || "status";

  if (subcommand === "status") {
    const credentials = await readQqCredentials(runtime.config.dataDir);

    if (!credentials) {
      output.write("QQ 未绑定。输入 /qq bind 扫码绑定。\n");
      return current;
    }

    output.write(`QQ 已绑定：appId ${credentials.appId}`);
    output.write(
      credentials.allowOpenid === undefined
        ? "（未记录绑定人）\n"
        : `，白名单 ${maskId(credentials.allowOpenid)}\n`,
    );

    if (current !== null) {
      const status = current.channel.status();
      output.write(`连接状态：${status.state}${status.lastError ? `（${status.lastError}）` : ""}\n`);
    } else {
      output.write("当前 CLI 进程内未启动通道；桌面端启动时会自动连接。\n");
    }

    return current;
  }

  if (subcommand === "bind") {
    output.write("正在生成绑定二维码，请用手机 QQ 扫码……\n");

    const results = await qrConnect({ source: "kotana" });
    const first = results[0];

    if (!first) {
      throw new Error("扫码结果为空，请重试");
    }

    await writeQqCredentials(runtime.config.dataDir, {
      appId: first.appId,
      appSecret: first.appSecret,
      ...(first.userOpenid === undefined ? {} : { allowOpenid: first.userOpenid }),
    });
    output.write("已保存 QQ 凭据，正在连接……\n");

    if (current !== null) {
      await current.router.stop().catch(() => undefined);
    }

    const running = await startQqChannel({
      dataDir: runtime.config.dataDir,
      runtimeService: runtime.runtimeService,
      sessionService: runtime.sessionService,
      log: (level, message) => {
        if (level !== "info") {
          output.write(`[qq] ${message}\n`);
        }
      },
    });

    if (running === null) {
      output.write("凭据已保存，但通道没有启动。\n");
      return null;
    }

    output.write(`QQ 私聊通道已连接：${running.channel.status().state}\n`);
    return running;
  }

  if (subcommand === "say" || subcommand.startsWith("say ")) {
    const text = subcommand.slice("say".length).trim();

    if (!text) {
      throw new Error("用法：/qq say <要说的话>");
    }

    let running = current;
    let temporary = false;

    if (running === null) {
      running = await startQqChannel({
        dataDir: runtime.config.dataDir,
        runtimeService: runtime.runtimeService,
        sessionService: runtime.sessionService,
        log: (level, message) => {
          if (level !== "info") {
            output.write(`[qq] ${message}\n`);
          }
        },
      });

      if (running === null) {
        throw new Error("QQ 未绑定，先 /qq bind 扫码");
      }

      temporary = true;
    }

    await running.channel.sendToOwner(text);
    output.write("已主动推送一条。\n");

    // 临时拉起的连接发完就停，避免长期占用唯一连接把桌面端挤掉。
    if (temporary) {
      await running.router.stop().catch(() => undefined);
      return null;
    }

    return running;
  }

  if (subcommand === "off") {
    if (current !== null) {
      await current.router.stop().catch(() => undefined);
    }

    const deleted = await deleteQqCredentials(runtime.config.dataDir);
    output.write(deleted ? "已解绑 QQ 并停止通道。\n" : "QQ 本来就没有绑定。\n");

    return null;
  }

  throw new Error("用法：/qq [status|bind|say <文本>|off]");
}

/** 只显示 ID 的头尾，避免把完整 openid 打到屏幕和日志里。 */
function maskId(value: string): string {
  if (value.length <= 8) {
    return `${value.slice(0, 2)}***`;
  }

  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

/** 处理一条 CLI 输入，并返回下一次循环使用的会话 ID。 */
async function handleCliCommand(
  line: string,
  runtime: ReturnType<typeof createRuntime>,
  sessionId: string | undefined,
): Promise<string | undefined> {
  if (line === "/help") {
    output.write(CLI_HELP);
    return sessionId;
  }

  if (line === "/session") {
    if (!sessionId) {
      output.write("当前没有会话。\n");
      return sessionId;
    }

    const session = await runtime.sessionService.get(sessionId);
    output.write(`${JSON.stringify(session, null, 2)}\n`);
    return sessionId;
  }

  if (line === "/sessions") {
    const sessions = await runtime.sessionService.list();

    if (sessions.length === 0) {
      output.write("暂无会话。\n");
      return sessionId;
    }

    for (const session of sessions) {
      output.write(
        `${session.id}\t${session.status}\t${session.title ?? "未命名"}\t${session.messages.length} 条消息\n`,
      );
    }

    return sessionId;
  }

  if (line === "/new") {
    const session = await runtime.sessionService.create();
    output.write(`已创建会话：${session.id}\n`);
    return session.id;
  }

  if (line === "/close") {
    if (!sessionId) {
      output.write("当前没有会话。\n");
      return sessionId;
    }

    const closed = await runtime.sessionService.close(sessionId);
    output.write(`已关闭会话：${closed.id}\n`);
    return undefined;
  }

  if (line.startsWith("/memory")) {
    const query = line.slice("/memory".length).trim();

    if (!query) {
      throw new Error("用法：/memory <关键词>");
    }

    const memories = await runtime.memoryService.search(query, {
      status: "active",
      limit: 10,
    });

    if (memories.length === 0) {
      output.write("没有匹配的 active 记忆。\n");
      return sessionId;
    }

    for (const memory of memories) {
      output.write(`${memory.id}\t${memory.type}\t${memory.content}\n`);
    }

    return sessionId;
  }

  if (line === "/task" || line.startsWith("/task ")) {
    const text = line.slice("/task".length).trim();

    if (!text) {
      throw new Error("用法：/task <要下属做的事>");
    }

    output.write("已派单，等下属回话……\n");

    const report = await runtime.facade.dispatchTask({ text }, (event) => {
      if (event.kind === "tool_call") {
        const tool = event.raw["tool"];
        output.write(`[进度] ${typeof tool === "string" ? tool : "工具调用"}\n`);
      }
    });

    output.write(
      `[结论] ${report.outcome}（${Math.round(report.durationMs / 1000)} 秒）\n`,
    );
    output.write(`${report.speech}\n`);

    if (report.text.trim()) {
      output.write(`\n${report.text}\n`);
    }

    return sessionId;
  }

  const result = await consumeRuntimeStream(
    runtime.runtimeService.runStream({
      ...(sessionId ? { sessionId } : {}),
      content: line,
    }),
  );
  sessionId = result.session.id;

  for (const commandResult of result.commandResults) {
    output.write(
      `[命令 ${commandResult.kind}] ${commandResult.status}${
        commandResult.error ? `：${commandResult.error.message}` : ""
      }\n`,
    );
  }

  return sessionId;
}

/**
 * 消费 Runtime 流式事件并把文本增量写到终端。
 *
 * assistant 消息和运行日志由 Runtime 在 completed 事件前完成持久化，
 * CLI 只负责展示增量，并在完成后继续展示命令执行结果。
 */
export async function consumeRuntimeStream(
  stream: AsyncIterable<RuntimeStreamEvent>,
  write: (text: string) => void = (text) => output.write(text),
): Promise<RuntimeRunResult> {
  let result: RuntimeRunResult | undefined;
  let wroteText = false;

  try {
    for await (const event of stream) {
      if (event.type === "text.delta") {
        write(event.text);
        wroteText = true;
        continue;
      }

      if (event.type === "completed") {
        result = event.result;
      }
    }
  } catch (error) {
    // 流式响应中途失败时先换行，避免错误提示和已输出文本粘在同一行。
    if (wroteText) {
      write("\n");
    }
    throw error;
  }

  if (!result) {
    throw new Error("Runtime 流式响应缺少 completed 事件");
  }

  if (wroteText) {
    write("\n");
  }

  return result;
}/** 判断 readline 是否因输入流结束而关闭。 */
function isReadlineClosedError(error: unknown): boolean {
  return error instanceof Error && /closed|EOF|aborted/i.test(error.message);
}

/** 将未知异常转换为稳定的 CLI 错误文本。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}`) {
  runCli().catch((error: unknown) => {
    output.write(`启动失败：${getErrorMessage(error)}\n`);
    process.exitCode = 1;
  });
}


