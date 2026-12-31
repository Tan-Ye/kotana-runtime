import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import QRCode from "qrcode";
import { DELETE_CONFIRMATION } from "data-backup";
import { formatSelfCheckReport } from "runtime-doctor";
import { ChannelRouter } from "../application/channel-router.js";
import type { DispatchActivityState } from "../application/dispatch-service.js";
import { QqChannelProcess } from "../adapters/channels/qq-channel-process.js";
import { WebConsoleProcess } from "../adapters/web-console/web-console-process.js";
import { createRuntime, type RuntimeComponents } from "../runtime/create-runtime.js";
import { createWebConsoleService } from "../runtime/web-console-service.js";
import { attachWebConsoleEvents } from "../runtime/web-console-event-hub.js";
import {
  CallbackProactiveChannel,
  PetBubbleChannel,
  SystemNotificationChannel,
  WebInboxChannel,
} from "companion-presence/adapters";
import { publishProactiveToSession } from "../adapters/companion/web-session-inbox.js";
import { loadRuntimeConfig, resolvePetStrictExit } from "../runtime/config.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { acquireInstanceLock } from "../runtime/instance-lock.js";
import {
  PetRuntime,
  handlePetUnexpectedExit,
  shouldStartPetForMode,
  startPetWithPolicy,
} from "../runtime/pet-runtime.js";
import { loadPetAutostart, loadPetStrictExit } from "../runtime/settings.js";
import { CLI_HELP, parseCliArgs } from "./options.js";
import { formatAgentInvoke, getErrorMessage } from "./format.js";
import {
  createChannelMessageHandler,
  createWebChatHandler,
  handleMessage,
} from "./message-handler.js";

/** 启动本地交互式 CLI。 */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const options = parseCliArgs(argv);

  if (options.help) {
    output.write(CLI_HELP);
    return;
  }

  loadDotEnv({ path: options.envFile });

  const config = loadRuntimeConfig({
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  });
  let petAutostart = true;
  let petStrictExit = false;
  try {
    petAutostart = loadPetAutostart(config.dataDir);
    petStrictExit = resolvePetStrictExit(
      process.env,
      loadPetStrictExit(config.dataDir),
    );
  } catch (error) {
    output.write(`读取设置失败：${getErrorMessage(error)}\n`);
    process.exitCode = 1;
    return;
  }
  const readline = createInterface({ input, output });
  let qq!: QqChannelProcess;
  let petRuntime!: PetRuntime;
  let webConsole!: WebConsoleProcess;
  let runtime: RuntimeComponents;
  runtime = createRuntime({
    config,
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
    proactiveChannels: [
      new CallbackProactiveChannel({
        id: "qq",
        isAvailable: () => qq.status().state === "connected",
        send: async (text) => {
          await qq.sendOwner(text);
        },
      }),
      new PetBubbleChannel({
        isAvailable: () => petRuntime.running,
        sendBubble: (text) => {
          petRuntime.showBubble({ text });
        },
      }),
      new WebInboxChannel({
        isAvailable: async () =>
          (await webConsole.status().catch(() => undefined))?.running ?? false,
        publish: (message) =>
          publishProactiveToSession(runtime, message.text, message.createdAt),
      }),
      new SystemNotificationChannel(),
    ],
  });
  // 启动时做一次执行者健康巡检；结果写入 Agents 状态，失败不阻塞启动。
  void runtime.agentsService.checkHealth().catch((error: unknown) => {
    output.write(
      `执行者巡检失败：${error instanceof Error ? error.message : String(error)}（不影响使用）\n`,
    );
  });
  petRuntime = new PetRuntime({
    dataDir: runtime.config.dataDir,
    environment: runtime.config.environment,
    provider: runtime.providerConfig.provider,
    log: (_level, message) => output.write(`桌宠：${message}\n`),
    onUnexpectedExit: (error) => {
      handlePetUnexpectedExit({
        error,
        strictExit: petStrictExit,
        log: (_level, message) => output.write(`桌宠：${message}\n`),
        onDegraded: () => {
          detachPetMenuListener?.();
          detachPetMenuListener = undefined;
        },
        onStrictExit: () => {
          process.exitCode = 1;
          readline.close();
        },
      });
    },
  });
  let currentDispatchState: DispatchActivityState = "idle";
  let pendingApprovals = runtime.approvalService.pendingCount;
  const syncPetWorkState = (): void => {
    petRuntime.setState(pendingApprovals > 0 ? "waiting" : currentDispatchState);
  };
  const detachPetDispatchState = runtime.dispatchService.onActivityChange((state) => {
    currentDispatchState = state;
    syncPetWorkState();
  });
  const detachPetApprovalState = runtime.approvalService.onPendingChange((count) => {
    pendingApprovals = count;
    syncPetWorkState();
  });
  let sessionId: string | undefined;
  qq = new QqChannelProcess({
    dataDir: runtime.config.dataDir,
    log: (level, message) => {
      if (level !== "info") {
        output.write(`QQ：${message}\n`);
      }
    },
  });
  // 主界面接口层：数据统一从当前 Runtime 组件取；对话发送复用与 QQ 相同的消息处理。
  // 派活结果随响应带回，主界面在对话流里展示任务卡片，并写入派活记录。
  const webMessageHandler = createWebChatHandler(runtime, {
    approvals: runtime.approvalService,
    onStream: (event) => {
      webConsole?.publishEvent("chat.stream", event);
    },
  });
  const webConsoleService = createWebConsoleService(runtime, {
    handleMessage: webMessageHandler,
    getPetRuntime: () => petRuntime,
  });
  webConsole = new WebConsoleProcess({
    dataDir: runtime.config.dataDir,
    handler: (method, payload) => webConsoleService.handle(method, payload),
    log: (level, message) => {
      if (level !== "info") {
        output.write(`主界面：${message}\n`);
      }
    },
  });
  const detachWebEvents = attachWebConsoleEvents(runtime, webConsole);
  // 单实例：第二个 Kotana（哪怕来自另一个终端）直接退出，避免重复连接 QQ。
  // 放在外部进程启动之前获取，前面的组装失败不会留下锁文件。
  const instanceLock = await acquireInstanceLock({ dataDir: config.dataDir });
  // 初始化个体核心并开始活跃时间计时（异常时释放单实例锁）。
  try {
    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();
    await runtime.desktopObserverService.startPolling().catch(() => undefined);
  } catch (error) {
    await instanceLock.release().catch(() => undefined);
    throw error;
  }
  // 启动自检：阻塞项失败直接退出；其余失败打印逐项修复建议后继续。
  const selfCheck = await runtime.selfCheckService.run().catch((error: unknown) => {
    output.write(`启动自检未能完成：${getErrorMessage(error)}\n`);
    return null;
  });

  if (selfCheck !== null) {
    output.write(`${formatSelfCheckReport(selfCheck)}\n`);

    if (selfCheck.blocking) {
      output.write("存在阻塞项失败，Kotana 将退出；请按自检建议处理后重新启动。\n");
      readline.close();
      await instanceLock.release();
      process.exitCode = 1;
      return;
    }
  }
  // 拿到单实例锁后再清理上次遗留审批，避免第二个进程把正在运行的 pending 标过期。
  await runtime.approvalService
    .expireAll("recovered")
    .catch((error: unknown) => {
      output.write(`清理上次遗留审批失败：${getErrorMessage(error)}\n`);
    });
  // 桌宠右键一级菜单里的主界面开关：通过自定义事件 `console.toggle` 触发。
  let detachPetMenuListener: (() => void) | undefined;
  const detachPetExpressionSink = runtime.expressionRouter.attachPetSink({
    isAvailable: () => petRuntime.running,
    setState: (state, label) => {
      petRuntime.setState(state, label);
    },
  });
  const detachExpressionChannels = [
    runtime.expressionRouter.registerChannel({
      id: "cli",
      probe: () => ({ availability: "online" }),
      deliverText: (text) => {
        output.write(`${text}\n`);
      },
    }),
    runtime.expressionRouter.registerChannel({
      id: "qq",
      probe: () => {
        const s = qq.status();
        if (s.state === "connected") {
          return { availability: "online" };
        }
        if (s.state === "failed") {
          return {
            availability: "degraded",
            degraded: true,
            ...(s.lastError ? { lastError: s.lastError } : {}),
          };
        }
        return { availability: "offline", detail: s.state };
      },
      deliverText: async (text) => {
        await qq.sendOwner(text);
      },
    }),
    runtime.expressionRouter.registerChannel({
      id: "pet",
      probe: () => {
        const s = petRuntime.getStatus();
        if (s.degraded) {
          return {
            availability: "degraded",
            degraded: true,
            ...(s.lastError ? { lastError: s.lastError } : {}),
          };
        }
        return {
          availability: s.running ? "online" : "offline",
          ...(s.hint ? { detail: s.hint } : {}),
        };
      },
      deliverText: (text) => {
        petRuntime.showBubble({ text });
      },
    }),
    runtime.expressionRouter.registerChannel({
      id: "web",
      probe: async () => {
        const s = await webConsole.status();
        return { availability: s.running ? "online" : "offline" };
      },
      deliverText: (text) =>
        publishProactiveToSession(runtime, text, new Date().toISOString()),
    }),
  ];
  let webMenuBusy = false;

  /** 把当前主界面状态同步到桌宠菜单文案。 */
  const syncWebMenu = async (): Promise<void> => {
    if (!petRuntime.running) return;
    const status = await webConsole.status();
    petRuntime.setMenuItems([
      {
        id: "toggle-console",
        label: status.running ? "关闭主界面" : "打开主界面",
        event: "console.toggle",
      },
    ]);
  };

  /** 桌宠菜单点击：按真实状态切换，不依赖菜单文案。 */
  const handleWebMenuClick = async (): Promise<void> => {
    if (webMenuBusy) return;
    webMenuBusy = true;
    await runtime.proactiveService.recordActivity("pet").catch(() => undefined);

    try {
      const status = await webConsole.status();
      if (status.running) {
        await webConsole.stop();
        output.write("主界面已关闭。\n");
      } else {
        const started = await webConsole.start();
        output.write(`主界面已启动：${started.exePath}\n`);
      }
    } catch (error) {
      output.write(`主界面：${getErrorMessage(error)}\n`);
    } finally {
      webMenuBusy = false;
      await syncWebMenu().catch(() => undefined);
    }
  };

  let qqRouter: ChannelRouter | null = null;
  // QQ 只是另一个输入窗口：消息处理与 CLI 共用，会话由入站消息自动接入。
  const handleQqMessage = createChannelMessageHandler(runtime, "qq");

  const qqLog = (level: string, message: string) => {
    if (level !== "info") {
      output.write(`QQ：${message}\n`);
    }
  };

  /** 建一个新的渠道路由；旧的先停掉，避免两个 router 同时消费入站消息。 */
  const startQqRouter = async (): Promise<ChannelRouter> => {
    if (qqRouter !== null) {
      await qqRouter.stop().catch(() => undefined);
    }

    qqRouter = new ChannelRouter({
      channel: qq,
      handleMessage: handleQqMessage,
      log: qqLog,
      approvals: runtime.approvalService,
    });
    await qqRouter.start();
    return qqRouter;
  };

  try {
    // 必须在 try/finally 内恢复；日志损坏时也必须释放单实例锁。
    await runtime.dispatchService.recover();
    // 事实日志容量阈值巡检：启动异步巡检一次，之后按周期提醒用户前往主界面清理。
    runtime.storageHealthService.start();
    // 按运行模式与偏好决定是否拉起桌宠；desktop / development 默认失败降级继续运行，
    // 仅在显式开启 strictExit 时按旧行为退出。
    const petPlan = shouldStartPetForMode({
      mode: runtime.config.mode,
      petAutostart,
      ...(options.noPet === undefined ? {} : { noPet: options.noPet }),
    });
    if (!petPlan.start) {
      output.write(`桌宠：${petPlan.reason ?? "本次不启动桌宠。"}\n`);
    } else {
      await startPetWithPolicy({
        pet: petRuntime,
        strictExit: petStrictExit,
        log: (_level, message) => output.write(`桌宠：${message}\n`),
      });
    }

    // 桌宠启动后注册右键自定义菜单并订阅 `console.toggle` 事件。
    if (petRuntime.running) {
      detachPetMenuListener = petRuntime.onCustom("console.toggle", () =>
        handleWebMenuClick(),
      );
      await syncWebMenu().catch(() => undefined);
    }

    output.write("Kotana 已启动。输入 /help 查看命令，输入 /exit 退出。\n");

    // 没有 API Key 时仍允许启动；给一行可操作提示，不强行进入交互式向导。
    if (
      runtime.providerConfig.provider !== "fake" &&
      (runtime.providerConfig.apiKey?.trim() ?? "") === ""
    ) {
      output.write(
        "还没配置模型服务，聊天会失败。到主界面设置中心填写 API Key，或设置环境变量 KOTANA_API_KEY。\n",
      );
    }

    if (runtime.embeddingConfigError) {
      output.write(
        `语义检索未启用：${runtime.embeddingConfigError}（暂时按主题词排序）\n`,
      );
    }

    // 主动关心默认关闭；已开启时按设置恢复定时器。
    const proactive = await runtime.proactiveService.start();
    if (proactive.settings.enabled) {
      output.write(
        `主动关心已开启：每 ${proactive.settings.intervalMinutes} 分钟一次（/proactive off 可关闭）。\n`,
      );
    }

    // 目录监听默认关闭；开启后自动按规则派活，错误只提示不阻塞 CLI。
    void runtime.watchService
      .start()
      .then((watch) => {
        if (watch.running) {
          output.write(
            `自动派活已开启：${watch.settings.rules.length} 条规则，监听 ${watch.activeDirectories.length} 个目录。\n`,
          );
        }
      })
      .catch((error: unknown) => {
        output.write(`自动派活启动失败：${getErrorMessage(error)}\n`);
      });

    // QQ 外接工具按需常驻：未绑定时也留着进程，供 /qq bind 使用。
    const qqReady = await qq.ensureReady().catch((error: unknown) => {
      output.write(`QQ：工具启动失败：${getErrorMessage(error)}\n`);
      return null;
    });

    const syncQqAllowlist = async (): Promise<void> => {
      const openids = await runtime.relationshipService.listAllowedQqOpenids();
      await qq.setAllowedOpenids(openids).catch(() => undefined);
    };
    runtime.relationshipService.registerChannelSender("qq", async (msg) => {
      await qq.send({
        channel: "qq",
        scope: "c2c",
        targetId: msg.externalId,
        text: msg.text,
      });
    });
    runtime.relationshipService.setAllowedQqOpenidsListener((openids) => {
      void qq.setAllowedOpenids(openids).catch(() => undefined);
    });

    if (qqReady?.bound) {
      await runtime.relationshipService
        .ensureOwnerProfile(
          qqReady.allowOpenid === undefined
            ? {}
            : { qqOpenid: qqReady.allowOpenid },
        )
        .catch(() => undefined);
      await syncQqAllowlist();
      output.write("QQ 已绑定，正在连接（提醒和日报队列会自动推到这个私聊）……\n");
      await startQqRouter()
        .then(() => output.write(`QQ 通道已连接：${qq.status().state}\n`))
        .catch((error: unknown) => {
          output.write(`QQ：自动连接失败：${getErrorMessage(error)}\n`);
        });
    }

    if (options.sessionId) {
      // --session 是显式覆盖：会切换全局活动会话，其他入口下一条消息也会跟随。
      const session = await runtime.sessionService.activate(options.sessionId);
      output.write(
        `已切换全局活动会话：${session.id}（--session 会影响 QQ 与主界面）\n`,
      );
      sessionId = session.id;
    } else {
      const active = await runtime.sessionService.getActive();
      sessionId = active.id;
      output.write(`当前活动会话：${sessionId}\n`);
    }

    while (true) {
      // 每轮重新读取活动会话，跟随 QQ / 主界面等其他入口的切换。
      sessionId = (await runtime.sessionService.getActive()).id;
      let line: string;

      try {
        line = await readline.question(`kotana[${sessionId}]> `);
      } catch (error) {
        if (isReadlineClosedError(error)) {
          output.write("\n已退出 Kotana CLI。\n");
          return;
        }

        throw error;
      }

      const command = line.trim();

      if (!command) {
        continue;
      }

      if (command === "/exit" || command === "/quit") {
        output.write("已退出 Kotana CLI。\n");
        return;
      }

      if (command === "/agents test" || command.startsWith("/agents test ")) {
        try {
          await handleAgentsTestCommand(command, runtime, readline);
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

      if (command === "/backup" || command.startsWith("/backup ")) {
        try {
          await handleBackupCommand(command, runtime, readline);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (command === "/restore" || command.startsWith("/restore ")) {
        try {
          await handleRestoreCommand(command, runtime, readline);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      if (
        command === "/clear" ||
        command === "/clear-data" ||
        command.startsWith("/clear ") ||
        command.startsWith("/clear-data ")
      ) {
        try {
          await handleClearCommand(runtime, readline);
        } catch (error) {
          output.write(`错误：${getErrorMessage(error)}\n`);
        }

        continue;
      }

      // 其余输入与 QQ 走同一条处理路径：普通聊天和内容命令行为完全一致。
      sessionId = await handleMessage({
        line: command,
        runtime,
        sessionId,
        origin: "cli",
        write: (text) => output.write(text),
      });
    }
  } finally {
    readline.close();
    runtime.proactiveService.stop();
    runtime.storageHealthService.stop();
    await runtime.watchService.stop().catch(() => undefined);

    detachWebEvents();
    detachPetDispatchState();
    detachPetApprovalState();
    detachPetMenuListener?.();
    detachPetExpressionSink();
    for (const detach of detachExpressionChannels) detach();
    await petRuntime.stop();

    if (qqRouter !== null) {
      await qqRouter.stop().catch(() => undefined);
    }

    await qq.dispose();

    // 主界面跟随 Kotana 启停：只关闭自己拉起的实例。
    await webConsole.dispose();

    // 退出前收敛所有等待中的审批，避免调用方永久挂起。
    await runtime.approvalService.dispose().catch(() => undefined);
    runtime.desktopObserverService.stopPolling();
    await runtime.lifeEngine.stop().catch(() => undefined);
    await runtime.individualService.onRuntimeStop().catch(() => undefined);

    await instanceLock.release();
  }
}

/**
 * 处理 /agents test：真实调用一次 agent 前必须在终端确认。
 *
 * 列表与岗位设置走共享消息处理（QQ 也能用）；真实调用会消耗额度或创建
 * 会话，需要终端确认，因此只保留在 CLI。
 */
async function handleAgentsTestCommand(
  line: string,
  runtime: ReturnType<typeof createRuntime>,
  readline: { question: (query: string) => Promise<string> },
): Promise<void> {
  const rest = line.slice("/agents test".length).trim();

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
    throw new Error(`没有检测到执行者：${agentId}`);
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
      `${item.name} 暂不支持真实调用；当前支持 dsh、claude、antigravity、doubao。`,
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
}

/**
 * 处理 /backup [路径] [--encrypt]。
 *
 * 不传路径时写到 `<dataDir>/backups/`；凭据文件由 data-backup 整体排除。
 * 加 `--encrypt` 后在终端用隐藏输入设置口令，口令只留在本次进程内存中，
 * 既不进入 shell 历史，也不写进归档或日志。
 */
async function handleBackupCommand(
  command: string,
  runtime: RuntimeComponents,
  readline: CliQuestioner,
): Promise<void> {
  const options = parseBackupArguments(command);
  let passphrase: string | undefined;

  if (options.encrypt) {
    passphrase = await readHiddenAnswer(
      readline,
      "设置归档口令（输入不回显）：",
    );

    if (passphrase.length === 0) {
      throw new Error("口令不能为空；未生成归档。");
    }

    const confirmation = await readHiddenAnswer(
      readline,
      "再次输入口令确认：",
    );

    if (confirmation !== passphrase) {
      output.write("两次口令不一致，已取消。\n");
      return;
    }
  }

  const result = await runtime.dataManagementService.createBackup({
    ...(options.outputPath === undefined
      ? {}
      : { outputPath: options.outputPath }),
    ...(passphrase === undefined ? {} : { passphrase }),
  });

  output.write(`已导出备份：${result.archivePath}\n`);
  output.write(
    `文件 ${result.fileCount} 个，共 ${formatBytes(result.totalBytes)}；生成时间 ${result.createdAt}\n`,
  );
  output.write(
    result.encrypted
      ? "归档已使用口令加密（AES-256-GCM）；恢复时必须提供同一口令。\n"
      : "归档未加密（明文）；恢复不需要口令。\n",
  );

  for (const item of result.excluded) {
    output.write(`已排除 ${item.path}：${item.reason}\n`);
  }
}

/**
 * 处理 /restore <归档> [merge|overwrite]。
 *
 * 先检查完整性与版本；加密归档会在检查结果里提示口令要求，终端用隐藏输入
 * 读取口令后重新检查。有冲突且用户没指定策略时，必须输入 merge 或 overwrite。
 */
async function handleRestoreCommand(
  command: string,
  runtime: RuntimeComponents,
  readline: CliQuestioner,
): Promise<void> {
  let rest = command.slice("/restore".length).trim();

  if (rest === "") {
    throw new Error("用法：/restore <归档路径> [merge|overwrite]");
  }

  let strategy: "merge" | "overwrite" | undefined;
  const strategyMatch = /\s+(merge|overwrite)\s*$/iu.exec(rest);

  if (strategyMatch !== null) {
    strategy = strategyMatch[1]!.toLowerCase() as "merge" | "overwrite";
    rest = rest.slice(0, strategyMatch.index).trim();
  }

  const archivePath = stripQuotes(rest);

  if (archivePath === "") {
    throw new Error("用法：/restore <归档路径> [merge|overwrite]");
  }

  let passphrase: string | undefined;
  let inspection = await runtime.dataManagementService.inspectBackup({
    archivePath,
  });

  if (!inspection.compatible && inspection.passwordRequired === true) {
    passphrase = await readHiddenAnswer(
      readline,
      "该归档已加密，请输入口令（输入不回显）：",
    );

    if (passphrase.length === 0) {
      output.write("已取消恢复。\n");
      return;
    }

    inspection = await runtime.dataManagementService.inspectBackup({
      archivePath,
      passphrase,
    });
  }

  if (!inspection.compatible) {
    output.write(`无法恢复：${inspection.reason}\n`);
    return;
  }

  output.write(
    inspection.encrypted
      ? "归档已加密（AES-256-GCM），口令校验通过。\n"
      : "该归档未加密（明文），恢复不需要口令。\n",
  );

  const manifest = inspection.manifest;
  output.write(
    `归档可恢复：${manifest.fileCount} 个文件，共 ${formatBytes(manifest.totalBytes)}，数据版本 ${manifest.dataSchemaVersion}，生成于 ${manifest.createdAt}\n`,
  );

  for (const item of manifest.excluded) {
    output.write(`归档已排除 ${item.path}：${item.reason}\n`);
  }

  if (inspection.conflicts.length > 0) {
    output.write(
      `检测到 ${inspection.conflicts.length} 个同名文件：${inspection.conflicts
        .slice(0, 5)
        .map((item) => item.path)
        .join("、")}${inspection.conflicts.length > 5 ? " 等" : ""}\n`,
    );

    if (strategy === undefined) {
      const answer = (
        await readline.question(
          "输入 merge（合并）或 overwrite（覆盖），其它输入取消：",
        )
      )
        .trim()
        .toLowerCase();

      if (answer !== "merge" && answer !== "overwrite") {
        output.write("已取消恢复。\n");
        return;
      }

      strategy = answer;
    }
  }

  const result = await runtime.dataManagementService.restoreBackup({
    archivePath,
    ...(strategy === undefined ? {} : { strategy }),
    ...(passphrase === undefined ? {} : { passphrase }),
  });

  output.write(
    `恢复完成（${result.strategy === "merge" ? "合并" : "覆盖"}）：写入 ${result.restored.length} 个，合并 ${result.merged.length} 个，跳过 ${result.skipped.length} 个。\n`,
  );

  if (result.restored.length > 0 && result.restored.length <= 20) {
    output.write(`写入：${result.restored.join("、")}\n`);
  }

  if (result.merged.length > 0 && result.merged.length <= 20) {
    output.write(`合并：${result.merged.join("、")}\n`);
  }

  if (result.autoBackupPath !== null) {
    output.write(`恢复前的现有数据已自动备份：${result.autoBackupPath}\n`);
  }

  for (const item of result.skipped) {
    output.write(`跳过 ${item.path}：${item.reason}\n`);
  }

  output.write("请重启 Kotana，让恢复后的数据完整生效。\n");
}

/**
 * 处理 /clear 与 /clear-data。
 *
 * 删除前先列出内容，再要求输入 y 与 DELETE 两次确认；保留项同样说明原因。
 */
async function handleClearCommand(
  runtime: RuntimeComponents,
  readline: { question: (query: string) => Promise<string> },
): Promise<void> {
  const preview = await runtime.dataManagementService.previewClear();
  const existing = preview.entries.filter((entry) => entry.exists);

  if (existing.length === 0) {
    output.write("没有可清除的本地数据。\n");
    return;
  }

  output.write("将删除以下本地数据（不可恢复）：\n");

  for (const entry of existing) {
    output.write(
      `  - ${entry.label}（${entry.path}）：${entry.fileCount} 个文件，${formatBytes(entry.totalBytes)}\n`,
    );
  }

  output.write("会保留：\n");

  for (const kept of preview.kept) {
    output.write(`  - ${kept.label}（${kept.path}）：${kept.reason}\n`);
  }

  const first = (
    await readline.question("确认删除以上内容？[y/N] ")
  )
    .trim()
    .toLowerCase();

  if (first !== "y" && first !== "yes" && first !== "是") {
    output.write("已取消。\n");
    return;
  }

  const second = (
    await readline.question(
      `这是不可恢复的操作。请输入 ${DELETE_CONFIRMATION} 确认：`,
    )
  ).trim();

  if (second !== DELETE_CONFIRMATION) {
    output.write("确认词不正确，已取消。\n");
    return;
  }

  const result = await runtime.dataManagementService.clearLocalData({
    confirmation: second,
  });

  output.write(`已删除 ${result.deleted.length} 项本地数据。\n`);
  output.write("请重启 Kotana；部分设置会重新生成默认值。\n");
}

/** 去掉路径两侧成对的引号。 */
function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

/** CLI 只需要提问能力；隐藏输入会临时接管 readline 的回显。 */
interface CliQuestioner {
  question(query: string): Promise<string>;
}

/**
 * 读取一行敏感输入。
 *
 * 终端支持时临时关闭回显；不支持时退回普通提示，口令始终只作为输入内容，
 * 不会拼进命令行参数，因此不会进入 shell 历史。
 */
async function readHiddenAnswer(
  readline: CliQuestioner,
  prompt: string,
): Promise<string> {
  const internal = readline as unknown as {
    _writeToOutput?: (this: unknown, text: string) => void;
  };
  const original = internal._writeToOutput;

  if (!input.isTTY || typeof original !== "function") {
    return readline.question(prompt);
  }

  let muted = false;
  internal._writeToOutput = function (this: unknown, text: string): void {
    if (!muted) {
      original.call(this, text);
    }
  };

  output.write(prompt);
  muted = true;

  try {
    const answer = await readline.question("");
    output.write("\n");
    return answer;
  } finally {
    internal._writeToOutput = original;
  }
}

/** 解析 `/backup` 的参数：可选路径与 `--encrypt` 标记。 */
function parseBackupArguments(command: string): {
  outputPath?: string;
  encrypt: boolean;
} {
  const tokens = splitCommandTokens(command.slice("/backup".length));
  const parts: string[] = [];
  let encrypt = false;

  for (const token of tokens) {
    if (token === "--encrypt" || token === "-e") {
      encrypt = true;
      continue;
    }

    parts.push(token);
  }

  const outputPath = parts.join(" ").trim();
  return {
    ...(outputPath === "" ? {} : { outputPath }),
    encrypt,
  };
}

/** 按空白拆分参数，保留成对引号内的空格。 */
function splitCommandTokens(text: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/gu;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }

  return tokens;
}

/** 把字节数格式化成便于阅读的单位。 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 处理 /web 子命令。
 *
 * 主界面的生命周期由 Kotana 控制：start 拉起 Tauri 进程，stop 显式关闭，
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
      output.write(`主界面未运行（入口：${status.exePath}）。\n`);
      return;
    }

    output.write(
      `主界面运行中（数据目录：${status.dataDir ?? "未知"}，进程：${status.pid ?? "未知"}）。\n`,
    );
    return;
  }

  if (subcommand === "start") {
    const status = await webConsole.start();
    output.write(`主界面已启动：${status.exePath}\n`);
    return;
  }

  if (subcommand === "stop") {
    const before = await webConsole.status();
    await webConsole.stop();
    output.write(before.running ? "已停止主界面。\n" : "主界面未运行。\n");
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

/** 判断 readline 是否因输入流结束而关闭。 */
function isReadlineClosedError(error: unknown): boolean {
  return error instanceof Error && /closed|EOF|aborted/i.test(error.message);
}

if (import.meta.url === `file://${process.argv[1]?.replaceAll("\\", "/")}`) {
  runCli().catch((error: unknown) => {
    output.write(`启动失败：${getErrorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
