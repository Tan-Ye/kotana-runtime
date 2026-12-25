import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureManagedPet,
  listOldManagedPetVersions,
  removeManagedPetVersions,
  resolveBundledPet,
  resolveDevelopmentPet,
  resolveEnvPet,
  resolveManagedPet,
  PetStartupError,
  type PetInstall,
} from "./pet-install.js";
import { startPet, type RunningPet } from "./pet-launcher.js";
import { applyPendingPetUpdate, checkForPetUpdateInBackground } from "./pet-updater.js";
import type { RuntimeEnvironment } from "./config.js";

/** 桌宠运行时日志出口。 */
export type PetLog = (level: "info" | "warn" | "error", message: string) => void;

/** 创建桌宠运行时所需的选项。 */
export interface PetRuntimeOptions {
  readonly dataDir: string;
  readonly environment: RuntimeEnvironment;
  readonly env?: NodeJS.ProcessEnv;
  readonly log: PetLog;
  /** 桌宠异常退出时通知上层；启动阶段失败则通过 `start()` 抛错。 */
  readonly onFatal: (error: Error) => void;
}

/**
 * 桌宠生命周期。
 *
 * Kotana 的唯一表达出口：启动不成功时由调用方直接退出整个 Kotana；
 * 运行期桌宠退出时通过 `onFatal` 走同一条退出路径。
 */
export class PetRuntime {
  private readonly options: PetRuntimeOptions;
  private running: RunningPet | undefined;
  private starting: Promise<void> | undefined;

  constructor(options: PetRuntimeOptions) {
    this.options = options;
  }

  /** 已启动桌宠的本机 HTTP 端口；未启动或跳过启动时返回 undefined。 */
  get port(): number | undefined {
    return this.running?.port;
  }

  /** 已启动桌宠的菜单能力令牌；未启动或旧版桌宠未写出时返回 undefined。 */
  get token(): string | undefined {
    return this.running?.token;
  }

  /** 检测、更新并启动桌宠；已运行或正在启动时复用当前状态。 */
  async start(): Promise<void> {
    if (this.running !== undefined) return;
    if (this.starting) return this.starting;

    this.starting = this.startInternal().finally(() => {
      // 允许停止后再次启动；失败也清掉，下一次可以重试。
      this.starting = undefined;
    });
    return this.starting;
  }

  /** 停止桌宠并清理运行状态；启动中会先等启动结束。 */
  async stop(): Promise<void> {
    if (this.starting) {
      await this.starting.catch(() => undefined);
    }

    const running = this.running;
    this.running = undefined;
    if (running) await running.stop();
  }

  private async startInternal(): Promise<void> {
    const env = this.options.env ?? process.env;
    if (env.KOTANA_PET_AUTOSTART?.trim() === "off") {
      this.options.log("warn", "KOTANA_PET_AUTOSTART=off，跳过桌宠启动。");
      return;
    }

    let install: PetInstall;
    try {
      install = await this.resolveInstall(env);
    } catch (error) {
      throw asPetStartupError(error);
    }

    try {
      this.running = await startPet({
        install,
        dataDir: this.options.dataDir,
        env,
        log: this.options.log,
        onFatal: this.options.onFatal,
      });
    } catch (error) {
      throw asPetStartupError(error);
    }

    if (this.options.environment === "production") {
      void checkForPetUpdateInBackground({
        dataDir: this.options.dataDir,
        currentVersion: install.version,
        currentRoot: install.root,
        env,
        log: this.options.log,
      }).catch((error: unknown) => {
        this.options.log(
          "warn",
          `桌宠在线更新检查失败（不影响当前运行）：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  /** 按环境选择桌宠安装；生产环境先准备可写副本。 */
  private async resolveInstall(env: NodeJS.ProcessEnv): Promise<PetInstall> {
    const explicit = resolveEnvPet(env);
    if (explicit) return explicit;

    if (this.options.environment === "development") {
      try {
        return resolveDevelopmentPet(env);
      } catch (error) {
        if (
          env.KOTANA_PET_AUTOBUILD?.trim() === "off" ||
          !(error instanceof PetStartupError) ||
          !["PET_NOT_BUILT", "PET_SOURCE_MISSING", "PET_SOURCE_UPDATED"].includes(error.code)
        ) {
          throw error;
        }

        this.options.log("warn", `${error.message} 正在自动拉取源码并打包……`);
        await runPetBuild(env, this.options.log);
        return resolveDevelopmentPet(env);
      }
    }

    let install: PetInstall | undefined;
    try {
      const bundled = resolveBundledPet(env);
      install = await ensureManagedPet(this.options.dataDir, bundled);
    } catch (error) {
      // 安装目录被清理时仍允许使用数据目录里已更新的版本。
      install = resolveManagedPet(this.options.dataDir);
      if (!install) throw error;
    }
    const updated = await applyPendingPetUpdate(this.options.dataDir, install);
    if (updated) {
      this.options.log("info", `桌宠已切换到新版本 ${updated.version}。`);
      install = updated;
    }

    // 切换完成后清掉过旧备份；失败只记录，不影响启动。
    const oldVersions = listOldManagedPetVersions(this.options.dataDir, install.version);
    if (oldVersions.length) {
      void removeManagedPetVersions(this.options.dataDir, oldVersions).then((failed) => {
        if (failed.length) {
          this.options.log("warn", `清理旧桌宠版本失败：${failed.join(", ")}`);
        }
      });
    }

    return install;
  }
}

/** 把未知错误包装成带用户提示的桌宠启动错误。 */
function asPetStartupError(error: unknown): PetStartupError {
  if (error instanceof PetStartupError) return error;
  return new PetStartupError(
    "PET_LAUNCH_FAILED",
    `桌宠启动失败：${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}

/** 调用 app/scripts/pet.mjs 完成一次本地源码打包。 */
async function runPetBuild(
  env: NodeJS.ProcessEnv,
  log: PetLog,
): Promise<void> {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const script = join(appRoot, "scripts", "pet.mjs");
  log("info", `执行桌宠打包脚本：${script}`);

  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(process.execPath, [script, "build"], {
      cwd: appRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const forward = (chunk: Buffer, level: "info" | "error"): void => {
      for (const line of chunk.toString("utf8").split(/\r?\n/u)) {
        if (line.trim()) log(level, line.trim());
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => forward(chunk, "info"));
    child.stderr?.on("data", (chunk: Buffer) => forward(chunk, "error"));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`桌宠打包脚本退出码 ${String(code)}`));
    });
  });
}
