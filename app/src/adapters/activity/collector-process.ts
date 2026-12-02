/**
 * 用进程级命令控制 BehaviorCollector 的适配器。
 *
 * 采集器自己是一个托盘程序：`--pause`/`--resume`/`--quit` 是发命名事件信号，
 * `--status` 输出一段 JSON。这里全部用 execFile 同步语义实现，不引入 HTTP。
 *
 * 采集器是独立项目，Kotana 只负责控制、不参与构建：exe 路径按
 * exePath > KOTANA_COLLECTOR_EXE > `<dataDir>/tools/collector/BehaviorCollector.exe` 解析。
 *
 * 采集器 0.3.0 起支持多实例：所有命令都可以带 `--data-dir <绝对路径>` 指向具体实例。
 * 显式配置了采集器数据目录（collectorDataDir / KOTANA_COLLECTOR_DATA_DIR）时，
 * 控制命令会带上同一个目录；不配置时沿用采集器程序级 config.json 的默认实例。
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ActivityCollector, CollectorStatus } from "../../ports/activity-collector.js";

const NOT_RUNNING_STATUS: Omit<CollectorStatus, "paused" | "dataDir" | "dbPath"> = {
  running: false,
  todayTotal: 0,
  totalEvents: 0,
};

export interface CollectorProcessOptions {
  /** 采集器 exe 路径；不传时按 KOTANA_COLLECTOR_EXE → `<dataDir>/tools/collector/` 解析。 */
  readonly exePath?: string;
  /** 数据目录；用于定位 `<dataDir>/tools/collector/BehaviorCollector.exe`。 */
  readonly dataDir?: string;
  /** 采集器实例数据目录；配置后所有命令都带 `--data-dir`，不配置时用采集器程序级默认实例。 */
  readonly collectorDataDir?: string;
  /** 采集器进程的工作目录（它按这个目录找 config.json）。 */
  readonly workDir?: string;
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
}>;

/**
 * 解析采集器 exe 路径。
 *
 * 优先级：显式 exePath > KOTANA_COLLECTOR_EXE > `<dataDir>/tools/collector/BehaviorCollector.exe`。
 * 三条都没有时直接报错，不去猜兄弟仓库的位置。
 */
function resolveExePath(options: CollectorProcessOptions): string {
  const explicit = options.exePath?.trim() || process.env.KOTANA_COLLECTOR_EXE?.trim();
  if (explicit) {
    // 必须绝对化：start() 会把它和 dirname 一起交给 spawn，相对路径会按子进程 cwd 再解析一次。
    return path.resolve(explicit);
  }
  if (options.dataDir !== undefined) {
    return path.join(options.dataDir, "tools", "collector", "BehaviorCollector.exe");
  }
  throw new Error("采集器路径未配置：请提供 exePath、KOTANA_COLLECTOR_EXE 或 dataDir。");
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
  private readonly exePath: string;
  private readonly workDir: string;
  private readonly dataDirArgs: readonly string[];
  private readonly log: (level: "info" | "warn", message: string) => void;
  private readonly run: CollectorRun;

  constructor(options: CollectorProcessOptions = {}) {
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

    // 托盘程序独立于 Kotana 存活：detached + unref，父进程退出它也不退。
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
        resolve();
      });
      child.once("error", onStartError);
    });
    this.log("info", "采集器已拉起");
  }

  async stop(): Promise<void> {
    const { code, stderr } = await this.run(["--quit", ...this.dataDirArgs]);
    if (code !== 0) {
      this.log("warn", `采集器退出失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async pause(): Promise<void> {
    const { code, stderr } = await this.run(["--pause", ...this.dataDirArgs]);
    if (code !== 0) {
      this.log("warn", `采集器暂停失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async resume(): Promise<void> {
    const { code, stderr } = await this.run(["--resume", ...this.dataDirArgs]);
    if (code !== 0) {
      this.log("warn", `采集器继续失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async status(): Promise<CollectorStatus> {
    const { code, stdout } = await this.run(["--status", ...this.dataDirArgs]);
    if (code !== 0 || stdout.trim() === "") {
      return { ...NOT_RUNNING_STATUS, paused: false, dataDir: "", dbPath: "" };
    }

    try {
      const snapshot = JSON.parse(stdout) as Partial<CollectorStatus>;
      return {
        running: snapshot.running === true,
        paused: snapshot.paused === true,
        dataDir: snapshot.dataDir ?? "",
        dbPath: snapshot.dbPath ?? "",
        todayTotal: snapshot.todayTotal ?? 0,
        totalEvents: snapshot.totalEvents ?? 0,
        ...(snapshot.lastEventAt === undefined ? {} : { lastEventAt: snapshot.lastEventAt }),
      };
    } catch {
      this.log("warn", "采集器 --status 输出不是合法 JSON");
      return { ...NOT_RUNNING_STATUS, paused: false, dataDir: "", dbPath: "" };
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
          resolve({ code, stdout, stderr });
        },
      );
    });
}
