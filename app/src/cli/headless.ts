import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import QRCode from "qrcode";
import { ChannelRouter } from "../application/channel-router.js";
import type { DispatchActivityState } from "../application/dispatch-service.js";
import { QqChannelProcess } from "../adapters/channels/qq-channel-process.js";
import {
  WebConsoleProcess,
  type WebConsoleStatus,
} from "../adapters/web-console/web-console-process.js";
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
import {
  startControlServer,
  type ControlStatusPayload,
  type PetControlStatus,
  type QqBindStatus,
  type QqControlStatus,
  type RunningControlServer,
  type WebControlStatus,
} from "../runtime/control-server.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { acquireInstanceLock } from "../runtime/instance-lock.js";
import {
  PetRuntime,
  handlePetUnexpectedExit,
  shouldStartPetForMode,
  startPetWithPolicy,
} from "../runtime/pet-runtime.js";
import { loadPetAutostart, loadPetStrictExit } from "../runtime/settings.js";
import { formatSelfCheckReport } from "runtime-doctor";
import {
  createChannelMessageHandler,
  createWebChatHandler,
} from "./message-handler.js";
import { parseCliArgs, RUN_HELP } from "./options.js";

/** 无头模式日志级别。 */
type HeadlessLogLevel = "info" | "warn" | "error";

/** 无头模式日志出口。 */
type HeadlessLog = (level: HeadlessLogLevel, message: string) => void;

/**
 * 启动无头常驻 Runtime。
 *
 * 与交互式 CLI 的区别：不创建 readline，不接受终端输入；桌宠、QQ、
 * 主界面和控制接口负责对外表达。进程退出由信号或控制接口 `POST /shutdown`
 * 触发，退出码由调用方通过返回状态或顶层入口设置。
 */
export async function runHeadless(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const options = parseCliArgs(argv);

  if (options.help) {
    process.stdout.write(RUN_HELP);
    return;
  }

  loadDotEnv({ path: options.envFile });

  const config = loadRuntimeConfig({
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  });
  let qq: QqChannelProcess | undefined;
  let petRuntime: PetRuntime | undefined;
  let webConsole: WebConsoleProcess | undefined;
  let runtime: RuntimeComponents;
  runtime = createRuntime({
    config,
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
    proactiveChannels: [
      new CallbackProactiveChannel({
        id: "qq",
        isAvailable: () => qq?.status().state === "connected",
        send: async (text) => {
          if (qq === undefined) {
            throw new Error("QQ 通道尚未初始化");
          }
          await qq.sendOwner(text);
        },
      }),
      new PetBubbleChannel({
        isAvailable: () => petRuntime?.running ?? false,
        sendBubble: (text) => {
          petRuntime?.showBubble({ text });
        },
      }),
      new WebInboxChannel({
        isAvailable: async () =>
          (await webConsole?.status().catch(() => undefined))?.running ?? false,
        publish: (message) =>
          publishProactiveToSession(runtime, message.text, message.createdAt),
      }),
      new SystemNotificationChannel(),
    ],
  });
  // 设置中心 Agents 页与能力视图共用 Runtime 内的同一份 agent 状态服务。
  const agentsService = runtime.agentsService;
  // 单实例：启动器与命令行共用同一把锁，第二个进程直接退出。
  const instanceLock = await acquireInstanceLock({ dataDir: config.dataDir });
  const log = createHeadlessLogger(config.dataDir);
  try {
    await runtime.individualService.onRuntimeStart();
    await runtime.lifeEngine.start();
    await runtime.desktopObserverService.startPolling().catch(() => undefined);
  } catch (error) {
    log("error", `个体核心或生活引擎初始化失败：${formatError(error)}`);
    await instanceLock.release().catch(() => undefined);
    throw error;
  }
  // 启动自检必须在拉起桌宠、QQ 与控制接口之前完成：阻塞项失败直接退出，
  // 非阻塞项失败只记录多行可操作报告，Runtime 继续运行以便主界面展示。
  const selfCheck = await runtime.selfCheckService.run().catch((error: unknown) => {
    log(
      "warn",
      `启动自检未完成：${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  });

  if (selfCheck !== null) {
    const report = formatSelfCheckReport(selfCheck);

    if (selfCheck.overall === "fail") {
      log("error", report);
    } else if (selfCheck.overall === "warn") {
      log("warn", report);
    } else {
      log("info", report);
    }

    if (selfCheck.blocking) {
      log("error", "存在阻塞项失败，Kotana 将退出；请按自检建议处理后重新启动。");
      await instanceLock.release();
      process.exitCode = 1;
      return;
    }
  }
  // 启动时做一次执行者健康巡检；结果写入 Agents 状态，失败不阻塞常驻进程。
  void agentsService.checkHealth().catch((error: unknown) => {
    log(
      "warn",
      `执行者健康巡检失败：${error instanceof Error ? error.message : String(error)}`,
    );
  });
  // 拿到锁后再清理上次遗留审批，避免第二个进程把正在运行的 pending 标过期。
  await runtime.approvalService.expireAll("recovered").catch((error: unknown) => {
    log(
      "warn",
      `清理上次遗留审批失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return 0;
  });

  // 桌宠是否随 Kotana 启动来自 config.json；即时的启动/停止只影响本次进程。
  // 配置文件损坏时必须在退出前释放单实例锁，避免残留锁文件阻塞下次启动。
  let petAutostart: boolean;
  let petStrictExit: boolean;
  try {
    petAutostart = loadPetAutostart(config.dataDir);
    petStrictExit = resolvePetStrictExit(
      process.env,
      loadPetStrictExit(config.dataDir),
    );
  } catch (error) {
    await instanceLock.release().catch(() => undefined);
    throw error;
  }
  let control: RunningControlServer | undefined;
  // 用持有对象保存路由，避免 TypeScript 对闭包内赋值的控制流收窄误判。
  const qqState: { router: ChannelRouter | null } = { router: null };
  // QQ 只是另一个输入窗口：消息处理与 CLI 共用，会话由入站消息自动接入。
  const handleQqMessage = createChannelMessageHandler(runtime, "qq");

  let resolveStop: ((code: number) => void) | undefined;
  const stopPromise = new Promise<number>((resolvePromise) => {
    resolveStop = resolvePromise;
  });
  let stopping = false;

  /** 请求退出；重复请求只保留第一次的退出码。 */
  const requestStop = (code = 0): void => {
    if (stopping) return;
    stopping = true;
    resolveStop?.(code);
  };

  // 控制接口与信号都只是「请求退出」，真正的清理统一走 finally。
  const handleSignal = (): void => requestStop(0);
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  let webMenuBusy = false;

  /** 把当前主界面状态同步到桌宠菜单文案。 */
  const syncWebMenu = async (): Promise<void> => {
    if (petRuntime === undefined || webConsole === undefined) return;
    const status = await webConsole.status();
    petRuntime.setMenuItems([
      {
        id: "toggle-console",
        label: status.running ? "关闭主界面" : "打开主界面",
        event: "console.toggle",
      },
    ]);
  };

  /** 桌宠菜单点击：按真实状态切换主界面。 */
  const handleWebMenuClick = async (): Promise<void> => {
    if (webMenuBusy || webConsole === undefined) return;
    webMenuBusy = true;
    await runtime.proactiveService.recordActivity("pet").catch(() => undefined);

    try {
      const status = await webConsole.status();
      if (status.running) {
        await webConsole.stop();
        log("info", "主界面已关闭。");
      } else {
        const started = await webConsole.start();
        log("info", `主界面已启动：${started.exePath}`);
      }
    } catch (error) {
      log("warn", `主界面切换失败：${formatError(error)}`);
    } finally {
      webMenuBusy = false;
      await syncWebMenu().catch(() => undefined);
    }
  };

  /** 建一个新的渠道路由；旧的先停掉，避免两个 router 同时消费入站消息。 */
  const startQqRouter = async (): Promise<ChannelRouter> => {
    if (qq === undefined) {
      throw new Error("QQ 工具尚未初始化");
    }

    if (qqState.router !== null) {
      await qqState.router.stop().catch(() => undefined);
    }

    const router = new ChannelRouter({
      channel: qq,
      handleMessage: handleQqMessage,
      log: (level, message) => {
        if (level !== "info") {
          log(level, `QQ：${message}`);
        }
      },
      approvals: runtime.approvalService,
    });
    await router.start();
    qqState.router = router;
    return router;
  };

  const startedAt = new Date().toISOString();
  let bindStatus: QqBindStatus = { state: "idle" };
  let bindInFlight = false;

  /** 读取 QQ 状态；工具不可用时返回失败状态而不是抛错。 */
  const describeQq = async (): Promise<QqControlStatus> => {
    if (qq === undefined) {
      return { bound: false, state: "idle" };
    }

    try {
      const status = await qq.describe();
      return {
        bound: status.bound,
        state: status.state,
        ...(status.appId === undefined ? {} : { appId: status.appId }),
        ...(status.allowOpenid === undefined
          ? {}
          : { allowOpenid: status.allowOpenid }),
        ...(status.lastError === undefined
          ? {}
          : { lastError: status.lastError }),
      };
    } catch (error) {
      return { bound: false, state: "failed", lastError: formatError(error) };
    }
  };

  /** 把主界面状态收敛成控制接口使用的结构。 */
  const normalizeWeb = (status: WebConsoleStatus): WebControlStatus => ({
    running: status.running,
    ...(status.dataDir === undefined ? {} : { dataDir: status.dataDir }),
    ...(status.pid === undefined ? {} : { pid: status.pid }),
    exePath: status.exePath,
  });

  /** 桌宠控制状态：enabled 表示随 Kotana 启动的偏好，running 表示本次进程，degraded/lastError 为降级诊断。 */
  const readPetStatus = (): PetControlStatus => ({
    enabled: petAutostart,
    running: petRuntime?.running ?? false,
    ...(petRuntime === undefined ? {} : { degraded: petRuntime.degraded }),
    ...(petRuntime?.lastError === undefined
      ? {}
      : { lastError: petRuntime.lastError }),
  });

  let detachPetMenuListener: (() => void) | undefined;
  let detachPetDispatchState: (() => void) | undefined;
  let detachPetApprovalState: (() => void) | undefined;
  let detachWebEvents: (() => void) | undefined;
  let detachExpressionRouter: Array<() => void> = [];

  /** 绑定桌宠右键自定义事件并同步菜单文案。 */
  const startPetMenu = async (): Promise<void> => {
    detachPetMenuListener?.();
    detachPetMenuListener = undefined;
    if (!petRuntime?.running) return;

    detachPetMenuListener = petRuntime.onCustom("console.toggle", () =>
      handleWebMenuClick(),
    );
    await syncWebMenu().catch(() => undefined);
  };

  /** 立即启动桌宠并重新注册 Kotana 菜单。 */
  const enablePet = async (): Promise<PetControlStatus> => {
    if (petRuntime === undefined) {
      throw new Error("桌宠尚未初始化");
    }

    await petRuntime.start({ allowSkipWhenNoSkins: false });
    await startPetMenu();
    return readPetStatus();
  };

  /** 立即停止桌宠并解绑菜单监听；只影响本次进程，不修改随启动偏好。 */
  const disablePet = async (): Promise<PetControlStatus> => {
    detachPetMenuListener?.();
    detachPetMenuListener = undefined;
    await petRuntime?.stop();
    return readPetStatus();
  };

  /** 启动扫码绑定；二维码以 SVG 形式交给启动器渲染。 */
  const startQqBind = async (): Promise<QqBindStatus> => {
    if (bindInFlight) {
      return bindStatus;
    }

    if (qq === undefined) {
      return { state: "failed", error: "QQ 工具尚未初始化" };
    }

    const current = await describeQq();
    if (current.bound) {
      bindStatus = {
        state: "connected",
        ...(current.appId === undefined ? {} : { appId: current.appId }),
      };
      return bindStatus;
    }

    bindInFlight = true;
    bindStatus = { state: "waiting" };

    void (async () => {
      try {
        if (qqState.router !== null) {
          await qqState.router.stop().catch(() => undefined);
          qqState.router = null;
        }

        const result = await qq.bind(async (url) => {
          const qrSvg = await QRCode.toString(url, { type: "svg", margin: 1 });
          bindStatus = { state: "qr", qrSvg };
        });

        if (result.state === "failed") {
          throw new Error(result.lastError ?? "QQ 连接失败");
        }

        qqState.router = await startQqRouter();
        await runtime.relationshipService
          .ensureOwnerProfile(
            result.allowOpenid === undefined
              ? {}
              : { qqOpenid: result.allowOpenid },
          )
          .catch(() => undefined);
        const openids = await runtime.relationshipService.listAllowedQqOpenids();
        await qq.setAllowedOpenids(openids).catch(() => undefined);
        runtime.relationshipService.registerChannelSender("qq", async (msg) => {
          if (qq === undefined) throw new Error("QQ 通道尚未初始化");
          await qq.send({
            channel: "qq",
            scope: "c2c",
            targetId: msg.externalId,
            text: msg.text,
          });
        });
        runtime.relationshipService.setAllowedQqOpenidsListener((openids) => {
          void qq?.setAllowedOpenids(openids).catch(() => undefined);
        });
        bindStatus = {
          state: "connected",
          ...(result.appId === undefined ? {} : { appId: result.appId }),
        };
        log("info", "QQ 扫码绑定完成，私聊通道已连接。");
      } catch (error) {
        bindStatus = { state: "failed", error: formatError(error) };
        log("warn", `QQ 扫码绑定失败：${formatError(error)}`);
      } finally {
        bindInFlight = false;
      }
    })();

    return bindStatus;
  };

  /** 读取绑定阶段；空闲时顺手探测一次是否已绑定。 */
  const readQqBindStatus = async (): Promise<QqBindStatus> => {
    if (bindStatus.state === "idle") {
      const current = await describeQq();
      if (current.bound) {
        bindStatus = {
          state: "connected",
          ...(current.appId === undefined ? {} : { appId: current.appId }),
        };
      }
    }

    return bindStatus;
  };

  /** 组装 `GET /status` 的返回体。 */
  const buildStatus = async (): Promise<ControlStatusPayload> => {
    const web =
      webConsole === undefined
        ? { running: false, exePath: "" }
        : normalizeWeb(await webConsole.status());

    return {
      schemaVersion: 1,
      running: true,
      pid: process.pid,
      startedAt,
      mode: config.mode,
      provider: {
        name: runtime.providerConfig.provider,
        ...(runtime.providerConfig.model === undefined
          ? {}
          : { model: runtime.providerConfig.model }),
      },
      qq: await describeQq(),
      web,
      pet: readPetStatus(),
    };
  };

  try {
    // 必须在 try/finally 内恢复；日志损坏时也必须释放单实例锁。
    await runtime.dispatchService.recover();
    petRuntime = new PetRuntime({
      dataDir: config.dataDir,
      environment: config.environment,
      provider: runtime.providerConfig.provider,
      log,
      onUnexpectedExit: (error) => {
        handlePetUnexpectedExit({
          error,
          strictExit: petStrictExit,
          log,
          onDegraded: () => {
            detachPetMenuListener?.();
            detachPetMenuListener = undefined;
          },
          onStrictExit: () => {
            requestStop(1);
          },
        });
      },
    });
    qq = new QqChannelProcess({
      dataDir: config.dataDir,
      log: (level, message) => {
        if (level !== "info") {
          log(level, `QQ：${message}`);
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
      dataDir: config.dataDir,
      handler: (method, payload) => webConsoleService.handle(method, payload),
      log: (level, message) => {
        if (level !== "info") {
          log(level, `主界面：${message}`);
        }
      },
    });
    detachWebEvents = attachWebConsoleEvents(runtime, webConsole);
    detachExpressionRouter = [
      runtime.expressionRouter.attachPetSink({
        isAvailable: () => petRuntime?.running ?? false,
        setState: (state, label) => {
          petRuntime?.setState(state, label);
        },
      }),
      runtime.expressionRouter.registerChannel({
        id: "qq",
        probe: () => {
          const s = qq?.status();
          if (!s) return { availability: "offline" };
          if (s.state === "connected") return { availability: "online" };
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
          if (qq === undefined) throw new Error("QQ 通道尚未初始化");
          await qq.sendOwner(text);
        },
      }),
      runtime.expressionRouter.registerChannel({
        id: "pet",
        probe: () => {
          const s = petRuntime?.getStatus();
          if (!s) return { availability: "offline" };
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
          petRuntime?.showBubble({ text });
        },
      }),
      runtime.expressionRouter.registerChannel({
        id: "web",
        probe: async () => {
          const s = await webConsole?.status();
          return { availability: s?.running ? "online" : "offline" };
        },
        deliverText: (text) =>
          publishProactiveToSession(runtime, text, new Date().toISOString()),
      }),
    ];

    let currentDispatchState: DispatchActivityState = "idle";
    let pendingApprovals = runtime.approvalService.pendingCount;
    const syncPetWorkState = (): void => {
      petRuntime?.setState(pendingApprovals > 0 ? "waiting" : currentDispatchState);
    };
    detachPetDispatchState = runtime.dispatchService.onActivityChange((state) => {
      currentDispatchState = state;
      syncPetWorkState();
    });
    detachPetApprovalState = runtime.approvalService.onPendingChange((count) => {
      pendingApprovals = count;
      syncPetWorkState();
    });

    // 按运行模式与偏好决定是否拉起桌宠：headless 模式跳过；desktop / development
    // 默认启动失败时记录诊断并降级运行，仅在显式开启 strictExit 时退出核心。
    const petPlan = shouldStartPetForMode({
      mode: config.mode,
      petAutostart,
      ...(options.noPet === undefined ? {} : { noPet: options.noPet }),
    });
    if (petPlan.start) {
      const petStart = await startPetWithPolicy({
        pet: petRuntime,
        strictExit: petStrictExit,
        log,
      });
      if (petStart.started) {
        await startPetMenu();
      }
    } else {
      log("info", petPlan.reason ?? "本次不启动桌宠。");
    }

    // QQ 工具按需常驻：未绑定时也留着进程，等控制接口发起绑定。
    const qqReady = await qq.ensureReady().catch((error: unknown) => {
      log("warn", `QQ 工具启动失败：${formatError(error)}`);
      return null;
    });

    if (qqReady?.bound) {
      await runtime.relationshipService
        .ensureOwnerProfile(
          qqReady.allowOpenid === undefined
            ? {}
            : { qqOpenid: qqReady.allowOpenid },
        )
        .catch(() => undefined);
      const openids = await runtime.relationshipService.listAllowedQqOpenids();
      await qq.setAllowedOpenids(openids).catch(() => undefined);
      runtime.relationshipService.registerChannelSender("qq", async (msg) => {
        if (qq === undefined) throw new Error("QQ 通道尚未初始化");
        await qq.send({
          channel: "qq",
          scope: "c2c",
          targetId: msg.externalId,
          text: msg.text,
        });
      });
      runtime.relationshipService.setAllowedQqOpenidsListener((openids) => {
        void qq?.setAllowedOpenids(openids).catch(() => undefined);
      });
      log("info", "QQ 已绑定，正在连接（提醒和日报队列会自动推到这个私聊）……");
      await startQqRouter()
        .then(() => log("info", `QQ 通道已连接：${qq?.status().state ?? "unknown"}`))
        .catch((error: unknown) => {
          log("warn", `QQ 自动连接失败：${formatError(error)}`);
        });
    }

    if (runtime.embeddingConfigError) {
      log("warn", `语义检索未启用：${runtime.embeddingConfigError}（退回主题词排序）`);
    }

    // 主动关心默认关闭；设置开启后按间隔恢复定时器。
    const proactive = await runtime.proactiveService.start();
    if (proactive.settings.enabled) {
      log("info", `主动关心已开启：每 ${proactive.settings.intervalMinutes} 分钟一次。`);
    }

    // 目录监听默认关闭；开启后按持久化规则挂载，失败不影响 Runtime 启动。
    const watch = await runtime.watchService.start().catch((error: unknown) => {
      log("warn", `自动派活启动失败：${formatError(error)}`);
      return null;
    });
    if (watch?.running === true) {
      log(
        "info",
        `自动派活已开启：${watch.settings.rules.length} 条规则，监听 ${watch.activeDirectories.length} 个目录。`,
      );
    }

    // 事实日志容量阈值巡检：启动异步巡检一次，之后按周期提醒用户前往主界面清理。
    runtime.storageHealthService.start();

    control = await startControlServer({
      dataDir: config.dataDir,
      startedAt,
      handlers: {
        status: buildStatus,
        webStart: async () => {
          if (webConsole === undefined) {
            throw new Error("主界面尚未初始化");
          }
          const current = await webConsole.status();
          return current.running ? normalizeWeb(current) : normalizeWeb(await webConsole.start());
        },
        webStop: async () => {
          if (webConsole === undefined) {
            throw new Error("主界面尚未初始化");
          }
          await webConsole.stop();
          return normalizeWeb(await webConsole.status());
        },
        qqStatus: describeQq,
        startQqBind,
        qqBindStatus: readQqBindStatus,
        petStatus: async () => readPetStatus(),
        petStart: enablePet,
        petStop: disablePet,
        collectorStatus: () => runtime.activityCollector.status(),
        collectorStart: async () => {
          await runtime.activityCollector.start();
          return runtime.activityCollector.status();
        },
        collectorStop: async () => {
          await runtime.activityCollector.stop();
          return runtime.activityCollector.status();
        },
        collectorPause: async () => {
          await runtime.activityCollector.pause();
          return runtime.activityCollector.status();
        },
        collectorResume: async () => {
          await runtime.activityCollector.resume();
          return runtime.activityCollector.status();
        },
        agentsStatus: () => agentsService.list(),
        agentsTest: (id) => agentsService.test(id),
        agentsInstall: (id, scope) => agentsService.install(id, scope),
        agentsSetPath: (id, filePath) => agentsService.setPath(id, filePath),
        shutdown: (reason) => {
          log("info", `收到退出请求：${reason}`);
          requestStop(0);
        },
      },
      log,
      controlPlane: runtime.controlPlane,
    });

    log(
      "info",
      `Kotana 无头模式已启动（pid ${process.pid}，控制接口 127.0.0.1:${control.port}）。`,
    );
    log("info", `模型服务：${runtime.providerConfig.provider}${runtime.providerConfig.model ? ` / ${runtime.providerConfig.model}` : ""}`);

    const exitCode = await stopPromise;
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    runtime.proactiveService.stop();
    runtime.storageHealthService.stop();
    await runtime.watchService.stop().catch(() => undefined);

    await control?.stop().catch(() => undefined);

    detachWebEvents?.();
    for (const detach of detachExpressionRouter) detach();
    detachPetDispatchState?.();
    detachPetApprovalState?.();
    detachPetMenuListener?.();
    await petRuntime?.stop().catch(() => undefined);

    if (qqState.router !== null) {
      await qqState.router.stop().catch(() => undefined);
    }

    await qq?.dispose().catch(() => undefined);
    await webConsole?.dispose().catch(() => undefined);
    // 退出前收敛所有等待中的审批，避免调用方永久挂起。
    await runtime.approvalService.dispose().catch(() => undefined);
    // 采集器生命周期收口：默认 detached 为空操作，仅 managed 且由本宿主拉起时优雅退出。
    await runtime.activityCollector.dispose?.().catch(() => undefined);
    runtime.desktopObserverService.stopPolling();
    await runtime.lifeEngine.stop().catch(() => undefined);
    await runtime.individualService.onRuntimeStop().catch(() => undefined);
    await instanceLock.release();
  }
}

/**
 * 创建无头模式日志出口。
 *
 * 同时写 `<dataDir>/logs/kotana.log` 和 stdout；启动器会把 stdout 重定向到
 * 同一个日志目录。写日志失败不影响 Runtime 运行。
 */
function createHeadlessLogger(dataDir: string): HeadlessLog {
  const filePath = join(dataDir, "logs", "kotana.log");

  try {
    mkdirSync(dirname(filePath), { recursive: true });
  } catch {
    // 目录创建失败时仍然允许只写 stdout。
  }

  return (level, message) => {
    const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;

    try {
      appendFileSync(filePath, line, "utf8");
    } catch {
      // 日志写入失败不能影响 Runtime。
    }

    try {
      process.stdout.write(line);
    } catch {
      // 父进程关闭 stdout 时忽略写入失败。
    }
  };
}

/** 统一转换未知错误。 */
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
