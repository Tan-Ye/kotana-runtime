import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import QRCode from "qrcode";
import { ChannelRouter } from "../application/channel-router.js";
import { QqChannelProcess } from "../adapters/channels/qq-channel-process.js";
import {
  WebConsoleProcess,
  type WebConsoleStatus,
} from "../adapters/web-console/web-console-process.js";
import { createRuntime } from "../runtime/create-runtime.js";
import { createWebConsoleService } from "../runtime/web-console-service.js";
import { loadRuntimeConfig } from "../runtime/config.js";
import {
  startControlServer,
  type ControlStatusPayload,
  type QqBindStatus,
  type QqControlStatus,
  type RunningControlServer,
  type WebControlStatus,
} from "../runtime/control-server.js";
import { loadDotEnv } from "../runtime/dotenv.js";
import { acquireInstanceLock } from "../runtime/instance-lock.js";
import { PetMenuClient } from "../runtime/pet-menu-client.js";
import { PetRuntime } from "../runtime/pet-runtime.js";
import { parseCliArgs, RUN_HELP } from "./options.js";

/** 无头模式日志级别。 */
type HeadlessLogLevel = "info" | "warn" | "error";

/** 无头模式日志出口。 */
type HeadlessLog = (level: HeadlessLogLevel, message: string) => void;

/**
 * 启动无头常驻 Runtime。
 *
 * 与交互式 CLI 的区别：不创建 readline，不接受终端输入；桌宠、QQ、
 * 值班台和控制接口负责对外表达。进程退出由信号或控制接口 `POST /shutdown`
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

  const config = loadRuntimeConfig();
  const runtime = createRuntime({
    config,
    ...(options.workDir === undefined ? {} : { stewardWorkDir: options.workDir }),
  });
  // 单实例：启动器与命令行共用同一把锁，第二个进程直接退出。
  const instanceLock = await acquireInstanceLock({ dataDir: config.dataDir });
  const log = createHeadlessLogger(config.dataDir);

  let petRuntime: PetRuntime | undefined;
  let petMenu: PetMenuClient | undefined;
  let qq: QqChannelProcess | undefined;
  let webConsole: WebConsoleProcess | undefined;
  let control: RunningControlServer | undefined;
  // 用持有对象保存路由，避免 TypeScript 对闭包内赋值的控制流收窄误判。
  const qqState: { router: ChannelRouter | null } = { router: null };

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

  /** 把当前值班台状态同步到桌宠菜单文案。 */
  const syncWebMenu = async (): Promise<void> => {
    if (petMenu === undefined || webConsole === undefined) return;
    const status = await webConsole.status();
    await petMenu.setLabels([status.running ? "关闭值班台" : "打开值班台"]);
  };

  /** 桌宠菜单点击：按真实状态切换值班台。 */
  const handleWebMenuClick = async (): Promise<void> => {
    if (webMenuBusy || webConsole === undefined) return;
    webMenuBusy = true;

    try {
      const status = await webConsole.status();
      if (status.running) {
        await webConsole.stop();
        log("info", "值班台已关闭。");
      } else {
        const started = await webConsole.start();
        log("info", `值班台已启动：${started.exePath}`);
      }
    } catch (error) {
      log("warn", `值班台切换失败：${formatError(error)}`);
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
      runtimeService: runtime.runtimeService,
      sessionService: runtime.sessionService,
      log: (level, message) => {
        if (level !== "info") {
          log(level, `[qq] ${message}`);
        }
      },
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

  /** 把值班台状态收敛成控制接口使用的结构。 */
  const normalizeWeb = (status: WebConsoleStatus): WebControlStatus => ({
    running: status.running,
    ...(status.dataDir === undefined ? {} : { dataDir: status.dataDir }),
    ...(status.pid === undefined ? {} : { pid: status.pid }),
    exePath: status.exePath,
  });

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
      provider: {
        name: runtime.providerConfig.provider,
        ...(runtime.providerConfig.model === undefined
          ? {}
          : { model: runtime.providerConfig.model }),
      },
      qq: await describeQq(),
      web,
    };
  };

  try {
    petRuntime = new PetRuntime({
      dataDir: config.dataDir,
      environment: config.environment,
      log,
      onFatal: (error) => {
        log("error", error.message);
        requestStop(1);
      },
    });
    qq = new QqChannelProcess({
      dataDir: config.dataDir,
      log: (level, message) => {
        if (level !== "info") {
          log(level, `[qq] ${message}`);
        }
      },
    });
    // 值班台只读接口层：数据统一从当前 Runtime 组件取。
    const webConsoleService = createWebConsoleService(runtime);
    webConsole = new WebConsoleProcess({
      dataDir: config.dataDir,
      handler: (method, payload) => webConsoleService.handle(method, payload),
      log: (level, message) => {
        if (level !== "info") {
          log(level, `[web] ${message}`);
        }
      },
    });

    // 桌宠是 Kotana 的唯一表达出口：启动失败时整个 Runtime 退出。
    await petRuntime.start();

    const petPort = petRuntime.port;
    if (petPort !== undefined) {
      petMenu = new PetMenuClient({
        port: petPort,
        ...(petRuntime.token === undefined ? {} : { token: petRuntime.token }),
        log: (level, message) => {
          if (level !== "info") log(level, `[web] ${message}`);
        },
      });
      await syncWebMenu().catch(() => undefined);
      petMenu.start(() => handleWebMenuClick());
    }

    // QQ 工具按需常驻：未绑定时也留着进程，等控制接口发起绑定。
    const qqReady = await qq.ensureReady().catch((error: unknown) => {
      log("warn", `QQ 工具启动失败：${formatError(error)}`);
      return null;
    });

    if (qqReady?.bound) {
      log("info", "QQ 已绑定，正在连接（提醒和日报队列会自动推到这个私聊）……");
      await startQqRouter()
        .then(() => log("info", `QQ 通道已连接：${qq?.status().state ?? "unknown"}`))
        .catch((error: unknown) => {
          log("warn", `QQ 自动连接失败：${formatError(error)}`);
        });
    }

    control = await startControlServer({
      dataDir: config.dataDir,
      startedAt,
      handlers: {
        status: buildStatus,
        webStart: async () => {
          if (webConsole === undefined) {
            throw new Error("值班台尚未初始化");
          }
          const current = await webConsole.status();
          return current.running ? normalizeWeb(current) : normalizeWeb(await webConsole.start());
        },
        webStop: async () => {
          if (webConsole === undefined) {
            throw new Error("值班台尚未初始化");
          }
          await webConsole.stop();
          return normalizeWeb(await webConsole.status());
        },
        qqStatus: describeQq,
        startQqBind,
        qqBindStatus: readQqBindStatus,
        shutdown: (reason) => {
          log("info", `收到退出请求：${reason}`);
          requestStop(0);
        },
      },
      log,
    });

    log(
      "info",
      `Kotana 无头模式已启动（pid ${process.pid}，控制接口 127.0.0.1:${control.port}）。`,
    );
    log("info", `Provider：${runtime.providerConfig.provider}${runtime.providerConfig.model ? ` / ${runtime.providerConfig.model}` : ""}`);

    const exitCode = await stopPromise;
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);

    await control?.stop().catch(() => undefined);

    // 先注销菜单再关桌宠：桌宠退出后注销请求必然失败。
    await petMenu?.stop().catch(() => undefined);
    await petRuntime?.stop().catch(() => undefined);

    if (qqState.router !== null) {
      await qqState.router.stop().catch(() => undefined);
    }

    await qq?.dispose().catch(() => undefined);
    await webConsole?.dispose().catch(() => undefined);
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
