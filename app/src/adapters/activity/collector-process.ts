/**
 * 用进程级命令控制 BehaviorCollector 的适配器。
 *
 * 采集器自己是一个托盘程序：`--pause`/`--resume`/`--quit` 是发命名事件信号，
 * `--status` 输出一段 JSON。这里全部用 execFile 同步语义实现，不引入 HTTP。
 *
 * 采集器是独立项目，Kotana 只负责控制、不参与构建：exe 路径按
 * exePath > KOTANA_COLLECTOR_EXE 解析，不从运行数据目录猜工具位置。
 *
 * 采集器 0.3.0 起支持多实例：所有命令都可以带 `--data-dir <绝对路径>` 指向具体实例。
 * 显式配置了采集器数据目录（collectorDataDir / KOTANA_COLLECTOR_DATA_DIR）时，
 * 控制命令会带上同一个目录；不配置时沿用采集器程序级 config.json 的默认实例。
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  ActivityCollector,
  CollectorControlAction,
  CollectorControlResult,
  CollectorLifecycleMode,
  CollectorStatus,
} from "../../ports/activity-collector.js";

const NOT_RUNNING_STATUS: Omit<CollectorStatus, "paused" | "dataDir" | "dbPath"> = {
  running: false,
  todayTotal: 0,
  totalEvents: 0,
};

export interface CollectorProcessOptions {
  /** 采集器 exe 路径；不传时按 KOTANA_COLLECTOR_EXE 解析。 */
  readonly exePath?: string;
  /** 采集器实例数据目录；配置后所有命令都带 `--data-dir`，不配置时用采集器程序级默认实例。 */
  readonly collectorDataDir?: string;
  /** 采集器进程的工作目录（它按这个目录找 config.json）。 */
  readonly workDir?: string;
  /** 宿主生命周期边界模式，默认 detached（保持既有独立托盘行为）。 */
  readonly lifecycleMode?: CollectorLifecycleMode;
  /** 诊断日志。 */
  readonly log?: (level: "info" | "warn", message: string) => void;
  /** 测试注入：执行一次 exe 并拿 stdout。 */
  readonly run?: CollectorRun;
}

/** 执行一次采集器命令。 */
export type CollectorRun = (args: readonly string[]) => Promise<{
  code: number;
  stdout: string;
  stderr: string;
  /** 进程启动或系统调用错误码（如 ENOENT、EACCES）。 */
  readonly errorCode?: string;
  /** 命令是否因超时被终止。 */
  readonly timedOut?: boolean;
  /** 底层错误信息。 */
  readonly errorMessage?: string;
}>;

/**
 * 解析采集器 exe 路径。
 *
 * 优先级：显式 exePath > KOTANA_COLLECTOR_EXE。
 * 两条都没有时直接报错，不去猜数据目录或兄弟仓库的位置。
 */
function resolveExePath(options: CollectorProcessOptions): string {
  const explicit = options.exePath?.trim() || process.env.KOTANA_COLLECTOR_EXE?.trim();
  if (explicit) {
    // 必须绝对化：start() 会把它和 dirname 一起交给 spawn，相对路径会按子进程 cwd 再解析一次。
    return path.resolve(explicit);
  }
  throw new Error("采集器路径未配置：请提供 exePath 或 KOTANA_COLLECTOR_EXE。");
}

/**
 * 解析采集器实例数据目录。
 *
 * 优先级：显式 collectorDataDir > KOTANA_COLLECTOR_DATA_DIR。
 * 都没有时返回 undefined，表示使用采集器程序级 config.json 的默认实例。
 */
function resolveCollectorDataDir(options: CollectorProcessOptions): string | undefined {
  const explicit =
    options.collectorDataDir?.trim() || process.env.KOTANA_COLLECTOR_DATA_DIR?.trim();
  return explicit ? path.resolve(explicit) : undefined;
}

export class CollectorProcess implements ActivityCollector {
  readonly lifecycleMode: CollectorLifecycleMode;
  private readonly exePath: string;
  private readonly workDir: string;
  private readonly dataDirArgs: readonly string[];
  private readonly log: (level: "info" | "warn", message: string) => void;
  private readonly run: CollectorRun;
  /** 标记当前运行实例是否由本宿主拉起，避免 managed 退出时误杀外部实例。 */
  private ownedByHost = false;

  constructor(options: CollectorProcessOptions = {}) {
    this.lifecycleMode = options.lifecycleMode ?? "detached";
    this.exePath = resolveExePath(options);
    this.workDir = options.workDir ? path.resolve(options.workDir) : path.dirname(this.exePath);
    const collectorDataDir = resolveCollectorDataDir(options);
    // 采集器按数据目录区分实例：控制命令必须带发起操作时使用的同一个目录。
    this.dataDirArgs = collectorDataDir === undefined ? [] : ["--data-dir", collectorDataDir];
    this.log = options.log ?? (() => undefined);
    this.run = options.run ?? defaultRun(this.exePath);
  }

  async start(): Promise<void> {
    if (!existsSync(this.exePath)) {
      throw new Error(`采集器不存在：${this.exePath}`);
    }

    const status = await this.status();
    if (status.running) {
      return;
    }

    // 仅在明确确认「未运行」时拉起进程；探测失败时中止启动，避免误触发重复拉起。
    if (status.probeState !== undefined && status.probeState !== "stopped") {
      throw new Error(
        `无法确认采集器运行状态（${status.probeState}${
          status.probeError ? `：${status.probeError}` : ""
        }），为避免重复拉起已中止启动。`,
      );
    }

    if (this.lifecycleMode === "attached") {
      throw new Error("采集器处于 attached 模式，不会由宿主自动拉起，请先在外部启动采集器。");
    }

    // 托盘程序独立于 Kotana 存活：detached + unref，父进程退出它也不强杀；
    // managed 模式下改为由宿主退出时的 dispose() 优雅发 --quit 收口。
    // 等 spawn 事件落地再返回，启动失败（路径错误、无执行权限）直接抛给调用方；
    // 未监听的 'error' 事件会变成未捕获异常，把整个 Kotana 拖下去。
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.exePath, [...this.dataDirArgs], {
        cwd: this.workDir,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      const onStartError = (error: Error): void => reject(error);
      child.once("spawn", () => {
        child.off("error", onStartError);
        // 拉起之后的错误只记日志，避免无监听的 'error' 变成未捕获异常。
        child.on("error", (error: Error) => {
          this.log("warn", `采集器进程错误：${error.message}`);
        });
        child.unref();
        this.ownedByHost = true;
        resolve();
      });
      child.once("error", onStartError);
    });
    this.log("info", "采集器已拉起");
  }

  async stop(): Promise<CollectorControlResult> {
    const result = await this.runControl("stop", "--quit", "退出");
    if (result.ok) {
      this.ownedByHost = false;
    }
    return result;
  }

  /**
   * 宿主退出时的生命周期收口（KRT-215）。
   * 仅在 `managed` 模式且本宿主拉起过采集器时优雅停止；其余模式不做动作。
   */
  async dispose(): Promise<CollectorControlResult | void> {
    if (this.lifecycleMode !== "managed" || !this.ownedByHost) {
      return undefined;
    }
    return this.stop();
  }

  async pause(): Promise<CollectorControlResult> {
    return this.runControl("pause", "--pause", "暂停");
  }

  async resume(): Promise<CollectorControlResult> {
    return this.runControl("resume", "--resume", "继续");
  }

  /** 执行采集器控制命令并返回结构化结果（失败记 warn，不吞错）。 */
  private async runControl(
    action: CollectorControlAction,
    flag: string,
    label: string,
  ): Promise<CollectorControlResult> {
    const result = await this.run([flag, ...this.dataDirArgs]);
    if (result.code === 0 && result.timedOut !== true && !result.errorCode) {
      return { ok: true, action, code: 0 };
    }

    const error =
      result.stderr.trim() ||
      result.errorMessage?.trim() ||
      (result.timedOut === true ? "控制命令超时" : `exit ${result.code}`);
    this.log("warn", `采集器${label}失败：${error}`);
    return {
      ok: false,
      action,
      code: result.code,
      error,
    };
  }

  async status(): Promise<CollectorStatus> {
    const result = await this.run(["--status", ...this.dataDirArgs]);
    const { code, stdout, stderr, errorCode, timedOut, errorMessage } = result;
    const detail = (stderr.trim() || errorMessage || "").trim();

    if (
      timedOut === true ||
      errorCode === "ENOENT" ||
      errorCode === "EACCES" ||
      errorCode === "EPERM"
    ) {
      const probeError = detail || "采集器不可达";
      this.log("warn", `采集器状态探测不可达：${probeError}`);
      return {
        ...NOT_RUNNING_STATUS,
        paused: false,
        dataDir: "",
        dbPath: "",
        probeState: "unreachable",
        probeError,
      };
    }

    if (code !== 0) {
      if (/未在运行|not running|未启动|stopped/iu.test(`${stderr}\n${stdout}`)) {
        return {
          ...NOT_RUNNING_STATUS,
          paused: false,
          dataDir: "",
          dbPath: "",
          probeState: "stopped",
        };
      }

      if (detail !== "") {
        this.log("warn", `采集器状态探测失败：${detail}`);
        return {
          ...NOT_RUNNING_STATUS,
          paused: false,
          dataDir: "",
          dbPath: "",
          probeState: "unreachable",
          probeError: detail,
        };
      }

      const probeError = `采集器 --status 退出码 ${code} 且无输出`;
      this.log("warn", probeError);
      return {
        ...NOT_RUNNING_STATUS,
        paused: false,
        dataDir: "",
        dbPath: "",
        probeState: "unknown",
        probeError,
      };
    }

    if (stdout.trim() === "") {
      const probeError = "采集器 --status 返回空输出";
      this.log("warn", probeError);
      return {
        ...NOT_RUNNING_STATUS,
        paused: false,
        dataDir: "",
        dbPath: "",
        probeState: "invalid-response",
        probeError,
      };
    }

    try {
      const parsed: unknown = JSON.parse(stdout);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        typeof (parsed as Record<string, unknown>).running !== "boolean"
      ) {
        const probeError = "采集器 --status 输出不是合法状态 JSON";
        this.log("warn", probeError);
        return {
          ...NOT_RUNNING_STATUS,
          paused: false,
          dataDir: "",
          dbPath: "",
          probeState: "invalid-response",
          probeError,
        };
      }

      const snapshot = parsed as Partial<CollectorStatus> & {
        readonly running: boolean;
      };
      return {
        running: snapshot.running,
        paused: snapshot.paused === true,
        dataDir: typeof snapshot.dataDir === "string" ? snapshot.dataDir : "",
        dbPath: typeof snapshot.dbPath === "string" ? snapshot.dbPath : "",
        todayTotal: typeof snapshot.todayTotal === "number" ? snapshot.todayTotal : 0,
        totalEvents: typeof snapshot.totalEvents === "number" ? snapshot.totalEvents : 0,
        probeState: snapshot.running ? "running" : "stopped",
        ...(typeof snapshot.lastEventAt === "string"
          ? { lastEventAt: snapshot.lastEventAt }
          : {}),
      };
    } catch {
      const probeError = "采集器 --status 输出不是合法 JSON";
      this.log("warn", probeError);
      return {
        ...NOT_RUNNING_STATUS,
        paused: false,
        dataDir: "",
        dbPath: "",
        probeState: "invalid-response",
        probeError,
      };
    }
  }
}

function defaultRun(exePath: string): CollectorRun {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        exePath,
        [...args],
        { windowsHide: true, timeout: 15_000, encoding: "utf8" },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
          const errorCode =
            error !== null && typeof error.code === "string" ? error.code : undefined;
          const timedOut =
            error !== null && error.killed === true && error.signal !== undefined && error.signal !== null;
          const errorMessage = error !== null ? error.message : undefined;
          resolve({
            code,
            stdout,
            stderr,
            ...(errorCode === undefined ? {} : { errorCode }),
            ...(timedOut ? { timedOut: true } : {}),
            ...(errorMessage === undefined ? {} : { errorMessage }),
          });
        },
      );
    });
}
