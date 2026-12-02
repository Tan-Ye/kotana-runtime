import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import QRCode from "qrcode";
import { RuntimeCancellationError } from "../application/runtime-service.js";
import { ChannelRouter } from "../application/channel-router.js";
import {
  buildToolCatalogSection,
  selectDispatchAgent,
} from "../application/dispatch-planner.js";
import type {
  DispatchAgentCandidate,
  DispatchRoleMap,
  DispatchToolCatalog,
} from "../application/dispatch-planner.js";
import type {
  AgentInvokeResult,
  AgentScanItem,
  AgentScanResult,
} from "../adapters/agents/agent-scanner.js";
import type { TaskAnalysis } from "../adapters/analysis/task-analyzer.js";
import type {
  SoftwareScanItem,
  SoftwareScanResult,
} from "../adapters/software/software-scanner.js";
import type { AgentRoleAssignment } from "../domain/agent-role.js";
import { QqChannelProcess } from "../adapters/channels/qq-channel-process.js";
import { WebConsoleProcess } from "../adapters/web-console/web-console-process.js";
import { createRuntime } from "../runtime/create-runtime.js";
import { createWebConsoleService } from "../runtime/web-console-service.js";
import { loadRuntimeConfig } from "../runtime/config.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { acquireInstanceLock } from "../runtime/instance-lock.js";
import { PetRuntime } from "../runtime/pet-runtime.js";
import { PetMenuClient } from "../runtime/pet-menu-client.js";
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

  const config = loadRuntimeConfig();
  const readline = createInterface({ input, output });
  const runtime = createRuntime({
    config,
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
  });
  const petRuntime = new PetRuntime({
    dataDir: runtime.config.dataDir,
    environment: runtime.config.environment,
    log: (_level, message) => output.write(`[pet] ${message}\n`),
    onFatal: (error) => {
      output.write(`[pet] ${error.message}\n`);
      process.exit(1);
    },
  });
  let sessionId = options.sessionId;
  const qq = new QqChannelProcess({
    dataDir: runtime.config.dataDir,
    log: (level, message) => {
      if (level !== "info") {
        output.write(`[qq] ${message}\n`);
      }
    },
  });
  // 值班台只读接口层：数据统一从当前 Runtime 组件取，不再创建第二个 Runtime。
  const webConsoleService = createWebConsoleService(runtime);
  const webConsole = new WebConsoleProcess({
    dataDir: runtime.config.dataDir,
    handler: (method, payload) => webConsoleService.handle(method, payload),
    log: (level, message) => {
      if (level !== "info") {
        output.write(`[web] ${message}\n`);
      }
    },
  });
  // 单实例：第二个 Kotana（哪怕来自另一个终端）直接退出，避免重复连接 QQ。
  // 放在外部进程启动之前获取，前面的组装失败不会留下锁文件。
  const instanceLock = await acquireInstanceLock({ dataDir: config.dataDir });
  // 桌宠右键一级菜单里的值班台开关：文案随运行状态切换，点击即开/关。
  let petMenu: PetMenuClient | undefined;
  let webMenuBusy = false;

  /** 把当前值班台状态同步到桌宠菜单文案。 */
  const syncWebMenu = async (): Promise<void> => {
    if (petMenu === undefined) return;
    const status = await webConsole.status();
    await petMenu.setLabels([status.running ? "关闭值班台" : "打开值班台"]);
  };

  /** 桌宠菜单点击：按真实状态切换，不依赖菜单文案。 */
  const handleWebMenuClick = async (): Promise<void> => {
    if (webMenuBusy) return;
    webMenuBusy = true;

    try {
      const status = await webConsole.status();
      if (status.running) {
        await webConsole.stop();
        output.write("值班台已关闭。\n");
      } else {
        const started = await webConsole.start();
        output.write(`值班台已启动：${started.exePath}\n`);
      }
    } catch (error) {
      output.write(`[web] ${getErrorMessage(error)}\n`);
    } finally {
      webMenuBusy = false;
      await syncWebMenu().catch(() => undefined);
    }
  };

  let qqRouter: ChannelRouter | null = null;

  const qqLog = (level: string, message: string) => {
    if (level !== "info") {
      output.write(`[qq] ${message}\n`);
    }
  };

  /** 建一个新的渠道路由；旧的先停掉，避免两个 router 同时消费入站消息。 */
  const startQqRouter = async (): Promise<ChannelRouter> => {
    if (qqRouter !== null) {
      await qqRouter.stop().catch(() => undefined);
    }

    qqRouter = new ChannelRouter({
      channel: qq,
      runtimeService: runtime.runtimeService,
      sessionService: runtime.sessionService,
      log: qqLog,
    });
    await qqRouter.start();
    return qqRouter;
  };

  try {
    // 桌宠是 Kotana 的唯一表达出口：启动失败时直接抛出，由顶层入口以非零码退出。
    await petRuntime.start();

    // 桌宠启动后注册右键一级菜单项；桌宠未启动（如 KOTANA_PET_AUTOSTART=off）时跳过。
    const petPort = petRuntime.port;
    if (petPort !== undefined) {
      petMenu = new PetMenuClient({
        port: petPort,
        ...(petRuntime.token === undefined ? {} : { token: petRuntime.token }),
        log: (level, message) => {
          if (level !== "info") output.write(`[web] ${message}\n`);
        },
      });
      await syncWebMenu().catch(() => undefined);
      petMenu.start(() => handleWebMenuClick());
    }

    output.write("Kotana Runtime CLI 已启动。输入 /help 查看命令，输入 /exit 退出。\n");

    // QQ 外接工具按需常驻：未绑定时也留着进程，供 /qq bind 使用。
    const qqReady = await qq.ensureReady().catch((error: unknown) => {
      output.write(`[qq] 工具启动失败：${getErrorMessage(error)}\n`);
      return null;
    });

    if (qqReady?.bound) {
      output.write("QQ 已绑定，正在连接（提醒和日报队列会自动推到这个私聊）……\n");
      await startQqRouter()
        .then(() => output.write(`QQ 通道已连接：${qq.status().state}\n`))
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

      if (command === "/agents" || command.startsWith("/agents ")) {
        try {
          await handleAgentsCommand(command, runtime, readline);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (command === "/tools" || command.startsWith("/tools ")) {
        const toolsOptions = parseToolsOptions(command);

        if (toolsOptions === null) {
          output.write(
            "用法：/tools [--drives C,D] [--include-uncallable | --all]\n",
          );
          continue;
        }

        try {
          const result = await runtime.softwareScanner.scan(toolsOptions);
          output.write(`${formatSoftwareScan(result)}\n`);

          if (!toolsOptions.includeUncallable) {
            output.write(
              "默认只显示可调用软件；使用 /tools --include-uncallable 查看目录内的不可调用软件，或 /tools --all 查看全部已安装软件。\n",
            );
          } else if (!toolsOptions.includeAll) {
            output.write(
              "使用 /tools --all 可查看注册表里未收录的其他已安装软件。\n",
            );
          }
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (command === "/analyze" || command.startsWith("/analyze ")) {
        const text = command.slice("/analyze".length).trim();

        if (!text) {
          output.write("用法：/analyze <任务文本>\n");
          continue;
        }

        try {
          const analysis = await runtime.taskAnalyzer.analyze(text);
          output.write(`${formatTaskAnalysis(analysis)}\n`);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (command === "/qq" || command.startsWith("/qq ")) {
        try {
          qqRouter = await handleQqCommand(command, qq, qqRouter, startQqRouter);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (command === "/web" || command.startsWith("/web ")) {
        try {
          await handleWebCommand(command, webConsole);
          await syncWebMenu().catch(() => undefined);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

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

    // 先注销菜单再关桌宠：桌宠退出后注销请求必然失败。
    await petMenu?.stop();
    await petRuntime.stop();

    if (qqRouter !== null) {
      await qqRouter.stop().catch(() => undefined);
    }

    await qq.dispose();

    // 值班台跟随 Kotana 启停：只关闭自己拉起的实例。
    await webConsole.dispose();

    await instanceLock.release();
  }
}

/**
 * 处理 /agents 子命令。
 *
 * 无参数时展示检测结果与已设置岗位；role 子命令负责设置/清除岗位；
 * test 子命令在用户确认后真实调用一次 agent，会消耗额度或创建会话。
 */
async function handleAgentsCommand(
  line: string,
  runtime: ReturnType<typeof createRuntime>,
  readline: { question: (query: string) => Promise<string> },
): Promise<void> {
  const subcommand = line.slice("/agents".length).trim();

  if (!subcommand) {
    const [result, roles] = await Promise.all([
      runtime.agentScanner.scan(),
      runtime.agentRoleStore.list(),
    ]);
    output.write(`${formatAgentScan(result, roles)}\n`);
    return;
  }

  if (subcommand === "role" || subcommand.startsWith("role ")) {
    const rest = subcommand.slice("role".length).trim();
    const separator = rest.search(/\s/u);

    if (separator < 0) {
      throw new Error("用法：/agents role <id> <岗位>（清除用 --clear）");
    }

    const agentId = rest.slice(0, separator);
    const title = rest.slice(separator).trim();

    if (!title) {
      throw new Error("用法：/agents role <id> <岗位>（清除用 --clear）");
    }

    if (title === "--clear") {
      const removed = await runtime.agentRoleStore.clear(agentId);
      output.write(
        removed ? `已清除 ${agentId} 的岗位。\n` : `${agentId} 还没有设置岗位。\n`,
      );
      return;
    }

    const scan = await runtime.agentScanner.scan();

    if (!scan.items.some((item) => item.id === agentId)) {
      throw new Error(`未检测到 agent：${agentId}`);
    }

    const assignment = await runtime.agentRoleStore.set(agentId, title);
    output.write(`已设置 ${agentId} 的岗位：${assignment.title}\n`);
    return;
  }

  if (subcommand === "test" || subcommand.startsWith("test ")) {
    const rest = subcommand.slice("test".length).trim();

    if (!rest) {
      throw new Error("用法：/agents test <id> [要发送的文本]");
    }

    const separator = rest.search(/\s/u);
    const agentId = separator < 0 ? rest : rest.slice(0, separator);
    const text =
      separator < 0 ? undefined : rest.slice(separator).trim() || undefined;
    const scan = await runtime.agentScanner.scan();
    const item = scan.items.find((candidate) => candidate.id === agentId);

    if (item === undefined) {
      throw new Error(`未检测到 agent：${agentId}`);
    }

    if (!item.available) {
      throw new Error(`${item.name} 未安装或当前不可用，无法调用。`);
    }

    if (item.kind === "app") {
      throw new Error(`${item.name} 是桌面客户端，没有可用的非交互调用入口。`);
    }

    if (item.kind === "service") {
      throw new Error(`${item.name} 是本地模型服务，请直接调用其 HTTP 接口。`);
    }

    if (item.invokable !== true) {
      throw new Error(
        `${item.name} 暂不支持真实调用；当前支持 dsh、claude、antigravity。`,
      );
    }

    if (item.connection?.status === "failed") {
      output.write(`${item.name} 的连接测试曾失败，仍将尝试真实调用。\n`);
    }

    const answer = (
      await readline.question(
        `这会真实调用 ${item.name}（可能消耗模型额度），继续？[y/N] `,
      )
    )
      .trim()
      .toLowerCase();

    if (answer !== "y" && answer !== "yes" && answer !== "是") {
      output.write("已取消。\n");
      return;
    }

    output.write(`正在调用 ${item.name}……\n`);

    const result = await runtime.agentScanner.invoke(
      agentId,
      text === undefined ? {} : { text },
    );
    output.write(`${formatAgentInvoke(result)}\n`);
    return;
  }

  throw new Error(
    "用法：/agents [role <id> <岗位> | role <id> --clear | test <id> [文本]]",
  );
}

/**
 * 处理 /web 子命令。
 *
 * 值班台的生命周期由 Kotana 控制：start 拉起 Tauri 进程，stop 显式关闭，
 * status 只读探测。数据读取由 WebConsoleService 通过管道提供。
 */
async function handleWebCommand(
  line: string,
  webConsole: WebConsoleProcess,
): Promise<void> {
  const subcommand = line.slice("/web".length).trim() || "status";

  if (subcommand === "status") {
    const status = await webConsole.status();

    if (!status.running) {
      output.write(`值班台未运行（入口：${status.exePath}）。\n`);
      return;
    }

    output.write(
      `值班台运行中（数据目录：${status.dataDir ?? "未知"}，进程：${status.pid ?? "未知"}）。\n`,
    );
    return;
  }

  if (subcommand === "start") {
    const status = await webConsole.start();
    output.write(`值班台已启动：${status.exePath}\n`);
    return;
  }

  if (subcommand === "stop") {
    const before = await webConsole.status();
    await webConsole.stop();
    output.write(before.running ? "已停止值班台。\n" : "值班台未运行。\n");
    return;
  }

  output.write("用法：/web [start|stop|status]\n");
}

/**
 * 处理 /qq 子命令。
 *
 * QQ 的连接、凭据、扫码与 outbox 都由外接工具负责；这里只做命令转发和
 * 终端二维码渲染。bind 会阻塞到扫码完成，成功后立刻建 router 接消息。
 */
async function handleQqCommand(
  line: string,
  qq: QqChannelProcess,
  currentRouter: ChannelRouter | null,
  startRouter: () => Promise<ChannelRouter>,
): Promise<ChannelRouter | null> {
  const subcommand = line.slice("/qq".length).trim() || "status";

  if (subcommand === "status") {
    const status = await qq.describe();

    if (!status.bound) {
      output.write("QQ 未绑定。输入 /qq bind 扫码绑定。\n");
      return currentRouter;
    }

    output.write(`QQ 已绑定：appId ${status.appId ?? "未知"}`);
    output.write(
      status.allowOpenid === undefined
        ? "（未记录绑定人）\n"
        : `，白名单 ${maskId(status.allowOpenid)}\n`,
    );
    output.write(
      `连接状态：${status.state}${status.lastError ? `（${status.lastError}）` : ""}\n`,
    );

    return currentRouter;
  }

  if (subcommand === "bind") {
    output.write("正在生成绑定二维码，请用手机 QQ 扫码……\n");

    if (currentRouter !== null) {
      await currentRouter.stop().catch(() => undefined);
      currentRouter = null;
    }

    const status = await qq.bind(async (url) => {
      output.write(`${await QRCode.toString(url, { type: "terminal", small: true })}\n`);
    });
    output.write("已保存 QQ 凭据，正在连接……\n");

    if (status.state === "failed") {
      throw new Error(status.lastError ?? "QQ 连接失败");
    }

    const router = await startRouter();
    output.write(`QQ 私聊通道已连接：${qq.status().state}\n`);
    return router;
  }

  if (subcommand === "say" || subcommand.startsWith("say ")) {
    const text = subcommand.slice("say".length).trim();

    if (!text) {
      throw new Error("用法：/qq say <要说的话>");
    }

    await qq.sendOwner(text);
    output.write("已主动推送一条。\n");

    // 工具发完仍保持连接；补一个 router，后续入站消息和 outbox 才有人消费。
    if (currentRouter === null) {
      currentRouter = await startRouter();
    }

    return currentRouter;
  }

  if (subcommand === "off") {
    if (currentRouter !== null) {
      await currentRouter.stop().catch(() => undefined);
    }

    const deleted = await qq.off();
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

    const preparation = await prepareDispatch(runtime, text);
    const roleLabel =
      preparation.agentRole === undefined ? "" : `（岗位：${preparation.agentRole}）`;
    output.write(`已选择 ${preparation.agentName}${roleLabel}，正在派单……\n`);

    const report = await runtime.facade.dispatchTask(
      {
        text,
        context: {
          agentId: preparation.agentId,
          ...(preparation.agentRole === undefined
            ? {}
            : { agentRole: preparation.agentRole }),
          toolCatalog: preparation.toolCatalog,
        },
      },
      (event) => {
        if (event.kind === "tool_call") {
          const tool = event.raw["tool"];
          output.write(`[进度] ${typeof tool === "string" ? tool : "工具调用"}\n`);
        }
      },
    );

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

/** 一次派活前的选择结果。 */
export interface DispatchPreparation {
  readonly agentId: string;
  readonly agentName: string;
  readonly agentRole?: string;
  readonly toolCatalog: string;
}

/** prepareDispatch 需要的最小运行时能力。 */
export interface DispatchPreparationRuntime {
  readonly taskAnalyzer: {
    analyze(text: string): Promise<{ readonly suggestedRole: string }>;
  };
  readonly agentScanner: {
    scan(): Promise<{ readonly items: readonly DispatchAgentCandidate[] }>;
  };
  readonly agentRoleStore: {
    list(): Promise<DispatchRoleMap>;
  };
  readonly softwareScanner: {
    scan(options?: { readonly includeUncallable?: boolean }): Promise<DispatchToolCatalog>;
  };
}

/**
 * 在一次派活前分析任务、选择 agent，并生成本机工具清单。
 *
 * 任务分析失败时退回默认 agent；agent 检测失败则整次派活失败，避免把活
 * 派给未知的下属。软件检测失败不阻断派活，但会把失败原因写进工单。
 */
export async function prepareDispatch(
  runtime: DispatchPreparationRuntime,
  text: string,
): Promise<DispatchPreparation> {
  let suggestedRole: string | undefined;

  try {
    const analysis = await runtime.taskAnalyzer.analyze(text);
    suggestedRole = analysis.suggestedRole;
  } catch (error) {
    output.write(
      `[派活] 任务分析失败：${getErrorMessage(error)}；按默认 agent 选择。\n`,
    );
  }

  const [scan, roles, software] = await Promise.all([
    runtime.agentScanner.scan(),
    runtime.agentRoleStore.list(),
    runtime.softwareScanner.scan({ includeUncallable: true }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error: getErrorMessage(error) }),
    ),
  ]);
  const selection = selectDispatchAgent(scan.items, roles, suggestedRole);

  if (selection.agent === undefined) {
    throw new Error("没有可真实调用的 agent，请先运行 /agents 检查");
  }

  const role = selection.reason === "role-match" ? selection.role : undefined;
  const toolCatalog =
    "result" in software
      ? buildToolCatalogSection(software.result)
      : [
          "## 可调用工具",
          `工具检测失败：${software.error}`,
          "派活时不要假设任何软件一定存在。",
        ].join("\n");

  return {
    agentId: selection.agent.id,
    agentName: selection.agent.name,
    ...(role === undefined ? {} : { agentRole: role }),
    toolCatalog,
  };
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
}

/** 把 agent 检测结果排成终端清单。 */
function formatAgentScan(
  result: AgentScanResult,
  roles: Readonly<Record<string, AgentRoleAssignment>> = {},
): string {
  const callable = result.items.filter(
    (item) => item.kind !== "app" && connectionStatus(item) === "ok",
  );
  const failed = result.items.filter(
    (item) =>
      item.kind !== "app" &&
      item.available &&
      connectionStatus(item) === "failed",
  );
  const desktopAvailable = result.items.filter(
    (item) => item.kind === "app" && item.available,
  );
  const cli = result.items.filter((item) => item.kind === "cli");
  const apps = result.items.filter((item) => item.kind === "app");
  const services = result.items.filter((item) => item.kind === "service");
  const summaryParts = [`检测到 ${callable.length} 个可调用 agent`];

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (desktopAvailable.length > 0) {
    summaryParts.push(`${desktopAvailable.length} 个仅桌面客户端`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
  ];

  if (cli.length > 0) {
    lines.push("", "CLI 智能体：", ...cli.map((item) => formatAgentItem(item, roles)));
  }

  if (apps.length > 0) {
    lines.push("", "桌面客户端：", ...apps.map((item) => formatAgentItem(item, roles)));
  }

  if (services.length > 0) {
    lines.push("", "本地模型服务：", ...services.map((item) => formatAgentItem(item, roles)));
  }

  return lines.join("\n");
}

/** 格式化单个 agent 或服务。 */
function formatAgentItem(
  item: AgentScanItem,
  roles: Readonly<Record<string, AgentRoleAssignment>> = {},
): string {
  const role = roles[item.id];
  const roleLine = role === undefined ? "" : `\n    岗位：${role.title}`;
  const connectionLine = formatConnection(item);

  if (item.kind === "app") {
    if (!item.available) {
      return `  [未安装] ${item.name}`;
    }

    return `  [仅桌面] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? ""}；不可通过 CLI 调用）${roleLine}${connectionLine}`;
  }

  if (item.kind === "cli") {
    if (!item.available) {
      return `  [未安装] ${item.name}（${(item.commands ?? []).join(" / ")}）`;
    }

    const label = item.connection?.status === "failed" ? "[已安装]" : "[可用]";
    const methods = item.methods !== undefined && item.methods.length > 0
      ? `\n    调用方式：${item.methods.join("、")}`
      : "";
    const invokeHint =
      item.invokable === true
        ? `\n    真实调用：/agents test ${item.id}`
        : "";
    return `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? item.command ?? ""}）${roleLine}${connectionLine}${methods}${invokeHint}`;
  }

  if (!item.available) {
    return `  [不可用] ${item.name}（${item.endpoint ?? ""}）${connectionLine}`;
  }

  const models = item.models !== undefined && item.models.length > 0
    ? `；模型：${item.models.join("、")}`
    : "";
  const methods = item.methods !== undefined && item.methods.length > 0
    ? `\n    调用方法：${item.methods.join("、")}`
    : "";
  return `  [可用] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.endpoint ?? ""}${models}）${roleLine}${connectionLine}${methods}`;
}

/** 取连接状态；旧数据没有 connection 时按 available 推断。 */
function connectionStatus(item: AgentScanItem): "ok" | "failed" | "skipped" {
  return item.connection?.status ?? (item.available ? "ok" : "skipped");
}

/** 格式化连接状态、报错与可能原因。 */
function formatConnection(item: AgentScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "\n    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `\n    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    connection.hints !== undefined && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `\n    连接失败${error}${hints}`;
}

/** 把真实调用结果排成终端文本。 */
function formatAgentInvoke(result: AgentInvokeResult): string {
  const seconds = (result.durationMs / 1_000).toFixed(1);

  if (result.ok) {
    const lines = [`${result.name} 调用成功（${seconds} 秒）。`];

    if (result.text) {
      lines.push("", "输出：", result.text);
    }

    return lines.join("\n");
  }

  const lines = [`${result.name} 调用失败：${result.error ?? "未知错误"}`];

  if (result.hints !== undefined && result.hints.length > 0) {
    lines.push("", "可能原因：", ...result.hints.map((hint) => `  - ${hint}`));
  }

  if (result.text) {
    lines.push("", "已产生的输出：", result.text);
  }

  return lines.join("\n");
}

/** 把软件检测结果排成终端清单。 */
function formatSoftwareScan(result: SoftwareScanResult): string {
  const callable = result.items.filter(
    (item) => item.available && item.callable && softwareConnectionStatus(item) !== "failed",
  );
  const guiOnly = result.items.filter(
    (item) => item.available && !item.callable,
  );
  const failed = result.items.filter(
    (item) => item.available && softwareConnectionStatus(item) === "failed",
  );
  const missing = result.items.filter((item) => !item.available);
  const programs = result.items.filter((item) => item.kind === "program");
  const summaryParts = [`检测到 ${callable.length} 个可调用软件`];

  if (guiOnly.length > 0) {
    summaryParts.push(`另有 ${guiOnly.length} 个已安装但仅 GUI`);
  }

  if (programs.length > 0) {
    summaryParts.push(`${programs.length} 个其他已安装软件未收录调用方式`);
  }

  if (failed.length > 0) {
    summaryParts.push(`${failed.length} 个已安装但连接失败`);
  }

  if (missing.length > 0) {
    summaryParts.push(`${missing.length} 个未安装（附替代方案）`);
  }

  const lines = [
    `${summaryParts.join("，")}（${new Date(result.scannedAt).toLocaleString("zh-CN")}）。`,
  ];

  if (result.drives !== undefined && result.drives.length > 0) {
    lines.push(
      `文件搜索盘：${result.drives.join("、")}（注册表安装清单不受盘符限制）。`,
    );
  }

  if (callable.length > 0) {
    lines.push("", "可调用软件：", ...callable.map((item) => formatSoftwareItem(item, "available")));
  }

  if (guiOnly.length > 0 || failed.length > 0 || missing.length > 0) {
    lines.push("", "不可调用软件：");
  }

  if (guiOnly.length > 0) {
    lines.push(
      "",
      "已安装但仅 GUI（可启动，需要 UI 自动化或协议）：",
      ...guiOnly.map((item) => formatSoftwareItem(item, "gui")),
    );
  }

  if (failed.length > 0) {
    lines.push(
      "",
      "已安装但连接失败：",
      ...failed.map((item) => formatSoftwareItem(item, "failed")),
    );
  }

  if (missing.length > 0) {
    lines.push(
      "",
      "未安装软件（附替代方案）：",
      ...missing.map((item) => formatSoftwareItem(item, "missing")),
    );
  }

  if (programs.length > 0) {
    lines.push(
      "",
      "其他已安装软件（未收录调用方式）：",
      ...programs.map((item) => formatSoftwareItem(item, "program")),
    );
  }

  return lines.join("\n");
}

/** `/tools` 的展示选项。 */
export interface ToolsOptions {
  readonly drives?: readonly string[];
  readonly includeUncallable: boolean;
  readonly includeAll: boolean;
}

/** 解析 `/tools [--drives C,D] [--include-uncallable | --all]`；null 表示用法错误。 */
export function parseToolsOptions(command: string): ToolsOptions | null {
  const tokens = command.trim().split(/\s+/u);

  if (tokens[0] !== "/tools") {
    return null;
  }

  const drives: string[] = [];
  let includeUncallable = false;
  let includeAll = false;

  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];

    if (token === "--all") {
      includeAll = true;
      includeUncallable = true;
      continue;
    }

    if (token === "--include-uncallable") {
      includeUncallable = true;
      continue;
    }

    if (token === "--drives") {
      const before = drives.length;
      let cursor = index + 1;

      while (cursor < tokens.length) {
        const next = tokens[cursor];

        if (next === undefined || next.startsWith("--")) {
          break;
        }

        drives.push(
          ...next
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part !== ""),
        );
        cursor += 1;
      }

      if (drives.length === before) {
        return null;
      }

      index = cursor - 1;
      continue;
    }

    return null;
  }

  return {
    includeUncallable,
    includeAll,
    ...(drives.length === 0 ? {} : { drives }),
  };
}

/** 格式化单个软件条目。 */
function formatSoftwareItem(
  item: SoftwareScanItem,
  mode: "available" | "failed" | "gui" | "missing" | "program",
): string {
  if (mode === "program") {
    return [
      `  [未收录] ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? "路径未知"}）`,
      ...(item.publisher === undefined ? [] : [`    发布者：${item.publisher}`]),
      "    软件功能：未收录",
      "    可执行任务：未收录",
      "    调用方式：未收录",
      item.alternatives.length > 0
        ? `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`
        : "",
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  if (mode === "missing") {
    const lines = [
      `  [未安装] ${item.name}${item.command === undefined ? "" : `（${item.command}）`}`,
    ];

    if (item.capabilities.length > 0) {
      lines.push(`    软件功能：${item.capabilities.join("；")}`);
    }

    if (item.tasks.length > 0) {
      lines.push(`    可执行任务：${item.tasks.join("；")}`);
    }

    if (item.alternatives.length > 0) {
      lines.push(
        `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`,
      );
    }

    return lines.join("\n");
  }

  const label =
    mode === "gui"
      ? "[仅 GUI]"
      : item.kind === "app"
        ? `[${item.callableVia ?? "仅 GUI"}]`
        : mode === "failed"
          ? "[已安装]"
          : "[可用]";
  const lines = [
    `  ${label} ${item.name}${item.version ? ` ${item.version}` : ""}（${item.path ?? item.command ?? ""}）`,
  ];

  if (item.capabilities.length > 0) {
    lines.push(`    软件功能：${item.capabilities.join("；")}`);
  }

  if (item.tasks.length > 0) {
    lines.push(`    可执行任务：${item.tasks.join("；")}`);
  }

  if (item.methods.length > 0) {
    lines.push(
      `    ${mode === "gui" ? "启动/自动化方式" : "调用方式"}：${item.methods.join("；")}`,
    );
  }

  const connection = formatSoftwareConnection(item);

  if (connection) {
    lines.push(connection);
  }

  if (mode !== "available" && item.alternatives.length > 0) {
    lines.push(
      `    替代方案：${item.alternatives.map((text) => `\n      - ${text}`).join("")}`,
    );
  }

  return lines.join("\n");
}

/** 取软件连接状态；旧数据没有 connection 时按 available 推断。 */
function softwareConnectionStatus(item: SoftwareScanItem): "ok" | "failed" | "skipped" {
  return item.connection?.status ?? (item.available ? "ok" : "skipped");
}

/** 格式化软件连接状态、报错与可能原因。 */
function formatSoftwareConnection(item: SoftwareScanItem): string {
  const connection = item.connection;

  if (connection === undefined) {
    return "";
  }

  if (connection.status === "ok") {
    return "    连接：正常";
  }

  if (connection.status === "skipped") {
    return connection.reason === undefined
      ? ""
      : `    连接：跳过（${connection.reason}）`;
  }

  const error = connection.error === undefined ? "" : `：${connection.error}`;
  const hints =
    connection.hints !== undefined && connection.hints.length > 0
      ? `\n    可能原因：${connection.hints.map((hint) => `\n      - ${hint}`).join("")}`
      : "";

  return `    连接失败${error}${hints}`;
}

/** 把任务分析结果排成终端文本。 */
function formatTaskAnalysis(analysis: TaskAnalysis): string {
  const complexityLabel =
    analysis.complexity === "low" ? "低" : analysis.complexity === "high" ? "高" : "中";
  const lines = [
    `任务分析：${analysis.taskType.name} / ${complexityLabel}复杂度`,
    `摘要：${analysis.summary}`,
    `建议岗位：${analysis.suggestedRole}`,
  ];

  if (analysis.skills.length > 0) {
    lines.push(`关键技能：${analysis.skills.join("、")}`);
  }

  if (analysis.keywords.length > 0) {
    lines.push(`命中关键词：${analysis.keywords.join("、")}`);
  }

  if (analysis.risks.length > 0) {
    lines.push("风险提示：", ...analysis.risks.map((risk) => `  - ${risk}`));
  }

  if (analysis.acceptanceCriteria.length > 0) {
    lines.push(
      "验收建议：",
      ...analysis.acceptanceCriteria.map((item) => `  - ${item}`),
    );
  }

  return lines.join("\n");
}

/** 判断 readline 是否因输入流结束而关闭。 */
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
