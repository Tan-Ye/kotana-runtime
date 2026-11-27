import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { InteractiveCommandApprover } from "../adapters/approvals/interactive-command-approver.js";
import { RuntimeCancellationError } from "../application/runtime-service.js";
import { createRuntime } from "../runtime/create-runtime.js";
import { loadDotEnv } from "../runtime/dotenv.js";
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
  const approver = new InteractiveCommandApprover({
    prompt: (message) => readline.question(message),
  });
  const runtime = createRuntime({
    commandApprover: approver,
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
  });
  // MCP 连接异步拉起；单个服务器慢或失败不影响 CLI 进入交互。
  void runtime.mcpService.start();
  let sessionId = options.sessionId;

  try {
    output.write("Kotana Runtime CLI 已启动。输入 /help 查看命令，输入 /exit 退出。\n");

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
    await runtime.mcpService.stop().catch(() => undefined);
    readline.close();
  }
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


