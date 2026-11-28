/**
 * 用进程级命令控制 BehaviorCollector 的适配器。
 *
 * 采集器自己是一个托盘程序：`--pause`/`--resume`/`--quit` 是发命名事件信号，
 * `--status` 输出一段 JSON。这里全部用 execFile 同步语义实现，不引入 HTTP。
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActivityCollector, CollectorStatus } from "../../ports/activity-collector.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 采集器 exe 的默认位置：`D:\code-tasks\ty-toolbox\behavior-collector\...`。 */
const DEFAULT_EXE = path.resolve(
  HERE,
  "../../../../ty-toolbox/behavior-collector/src/BehaviorCollector.App/bin/Debug/net10.0-windows/BehaviorCollector.exe",
);

const NOT_RUNNING_STATUS: Omit<CollectorStatus, "paused" | "dataDir" | "dbPath"> = {
  running: false,
  todayTotal: 0,
  totalEvents: 0,
};

export interface CollectorProcessOptions {
  /** 采集器 exe 路径；默认取 KOTANA_COLLECTOR_EXE 或仓库内 Debug 产物。 */
  readonly exePath?: string;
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

export class CollectorProcess implements ActivityCollector {
  private readonly exePath: string;
  private readonly workDir: string;
  private readonly log: (level: "info" | "warn", message: string) => void;
  private readonly run: CollectorRun;

  constructor(options: CollectorProcessOptions = {}) {
    this.exePath = options.exePath ?? process.env.KOTANA_COLLECTOR_EXE?.trim() ?? DEFAULT_EXE;
    this.workDir = options.workDir ?? path.dirname(path.dirname(path.dirname(this.exePath)));
    this.log = options.log ?? (() => undefined);
    this.run = options.run ?? defaultRun(this.exePath);
  }

  async start(): Promise<void> {
    if (!existsSync(this.exePath)) {
      this.log("warn", `采集器不存在：${this.exePath}`);
      return;
    }

    const status = await this.status();
    if (status.running) {
      return;
    }

    // 托盘程序独立于 Kotana 存活：detached + unref，父进程退出它也不退。
    const child = spawn(this.exePath, [], {
      cwd: this.workDir,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    this.log("info", "采集器已拉起");
  }

  async stop(): Promise<void> {
    const { code, stderr } = await this.run(["--quit"]);
    if (code !== 0) {
      this.log("warn", `采集器退出失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async pause(): Promise<void> {
    const { code, stderr } = await this.run(["--pause"]);
    if (code !== 0) {
      this.log("warn", `采集器暂停失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async resume(): Promise<void> {
    const { code, stderr } = await this.run(["--resume"]);
    if (code !== 0) {
      this.log("warn", `采集器继续失败：${stderr.trim() || `exit ${code}`}`);
    }
  }

  async status(): Promise<CollectorStatus> {
    const { code, stdout } = await this.run(["--status"]);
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
