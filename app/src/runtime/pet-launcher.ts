import { execFile, spawn, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PetStartupError, type PetInstall } from "./pet-install.js";

/** 已启动的桌宠进程。 */
export interface RunningPet {
  readonly pid: number;
  readonly port: number;
  readonly version: string;
  /** 桌宠写出的能力令牌；旧版本未写出时为 undefined。 */
  readonly token: string | undefined;
  stop(): Promise<void>;
}

/** 桌宠启动选项。 */
export interface StartPetOptions {
  readonly install: PetInstall;
  readonly dataDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly log: (level: "info" | "warn" | "error", message: string) => void;
  /** 桌宠在启动完成后异常退出时通知 Kotana。 */
  readonly onFatal: (error: Error) => void;
  /** 等待桌宠 HTTP 服务就绪的超时时间。 */
  readonly timeoutMs?: number;
}

/** 写入数据目录的运行状态，用于复用上次启动的桌宠。 */
interface PetRuntimeState {
  readonly pid: number;
  readonly port: number;
  readonly version: string;
}

/** dsh-pet 写出的独立运行状态；Kotana 只读取端口与令牌。 */
interface PetStandaloneState {
  readonly pid?: number;
  readonly port?: number;
  readonly token?: string;
}

/** 桌宠健康检查响应。 */
interface PetHealth {
  readonly name?: string;
  readonly pid?: number;
  readonly port?: number;
  readonly version?: string;
}

/** 已确认就绪的桌宠信息。 */
interface ReadyPet {
  readonly pid: number;
  readonly port: number;
  readonly version: string;
}

/** 一次桌宠启动尝试。 */
interface PetAttempt {
  readonly child: ChildProcess;
  readonly stderrTail: string[];
  readonly startedAt: number;
  readonly logOffset: number;
}

/** Electron 沙箱初始化失败的 NTSTATUS 退出码（STATUS_BREAKPOINT）。 */
const SANDBOX_INIT_FAILED_CODE = 0x80000003;

/** 沙箱失败兜底的时间窗：只有秒退才算。 */
const SANDBOX_FALLBACK_WINDOW_MS = 5_000;

/** 启动桌宠并等待本机 HTTP 服务就绪；失败时抛出带用户提示的错误。 */
export async function startPet(options: StartPetOptions): Promise<RunningPet> {
  if (process.platform !== "win32") {
    throw new PetStartupError("PET_UNSUPPORTED_PLATFORM", "当前只支持 Windows 桌宠。");
  }

  const env = options.env ?? process.env;
  const petHome = env.KOTANA_PET_HOME?.trim() || join(options.dataDir, "pet", "home");
  const runtimeFile = petRuntimeFile(options.dataDir);
  const logFile = join(petHome, "dsh-pet", "logs.txt");
  const launcherLog = join(options.dataDir, "pet", "launcher.log");
  // 桌宠的 Chromium 单实例锁与缓存统一放在 Kotana 数据目录；退出清理时用
  // 这个路径识别哪些 dsh-pet.exe 是本次 Kotana 拉起的。
  const profileDir = join(options.dataDir, "pet", "profile");

  const saved = readRuntimeState(runtimeFile);
  if (saved) {
    const health = await fetchHealth(saved.port);
    if (
      health &&
      health.pid === saved.pid &&
      saved.version === options.install.version
    ) {
      options.log("info", `复用已运行的桌宠：pid ${saved.pid}，端口 ${saved.port}`);
      const token = await readPetToken(petHome, saved.pid, saved.port);
      return createRunningPet({
        pid: saved.pid,
        port: saved.port,
        version: saved.version,
        token,
        dataDir: options.dataDir,
        runtimeFile,
        installExe: options.install.exe,
        profileDir,
        log: options.log,
        onFatal: options.onFatal,
        child: undefined,
      });
    }

    // 上一次 Kotana 异常退出后可能留下旧版本或半死的桌宠；先清掉再启动，
    // 避免复用到旧版本，或与单实例锁冲突。
    await killProcessTree(saved.pid);
    removeRuntimeState(runtimeFile);
  }

  // dsh-pet 退出时可能已经换过主进程（父进程先走、窗口进程仍留着），
  // 仅靠记录里的 pid 会漏掉子进程；按 Kotana 专用 profile 再兜底清理一次。
  await killManagedPetProcesses(options.install.exe, profileDir);

  await mkdir(dirname(launcherLog), { recursive: true });
  // Electron 的 Chromium 缓存与单实例锁放到 Kotana 数据目录，避免污染用户 Profile，
  // 也避免与用户手动启动的 dsh-pet 抢同一个锁文件。
  const appData = join(options.dataDir, "pet", "appdata");
  const roaming = join(appData, "Roaming");
  const localAppData = join(appData, "Local");
  // Electron 在 Windows 上按系统已知目录定位 userData，未必跟随 APPDATA 环境变量；
  // 显式传 --user-data-dir 才能真正把单实例锁和缓存关进 Kotana 数据目录。
  await mkdir(profileDir, { recursive: true });
  await mkdir(roaming, { recursive: true });
  await mkdir(localAppData, { recursive: true });

  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    DSH_HOME: petHome,
    APPDATA: roaming,
    LOCALAPPDATA: localAppData,
    // Kotana 已有自己的托盘；桌宠由 Kotana 拉起的进程不再创建第二个托盘图标。
    KOTANA_PET_TRAY: "0",
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  options.log("info", `启动桌宠：${options.install.exe}`);
  let attempt = spawnPetAttempt(options.install, childEnv, [`--user-data-dir=${profileDir}`], launcherLog, logFile);
  let ready: ReadyPet | undefined;
  try {
    ready = await waitForReady(
      attempt.child,
      logFile,
      attempt.logOffset,
      options.timeoutMs ?? 60_000,
      attempt.stderrTail,
    );
  } catch (error) {
    if (
      shouldRetryWithoutSandbox({
        code: attempt.child.exitCode,
        sawOutput: attempt.stderrTail.length > 0 || logGrew(logFile, attempt.logOffset),
        ranMs: Date.now() - attempt.startedAt,
      })
    ) {
      // 受限环境（沙箱初始化被拒）下 Electron 会秒退且没有任何输出；
      // 这与 dsh-pet 自身 Helper 的兜底策略一致，只重试一次。
      options.log("warn", "桌宠沙箱初始化失败，改用 --no-sandbox 重试。");
      attempt = spawnPetAttempt(
        options.install,
        childEnv,
        [`--no-sandbox`, `--user-data-dir=${profileDir}`],
        launcherLog,
        logFile,
      );
      ready = await waitForReady(
        attempt.child,
        logFile,
        attempt.logOffset,
        options.timeoutMs ?? 60_000,
        attempt.stderrTail,
      );
    } else {
      throw error;
    }
  }

  if (!ready) {
    await killProcessTree(attempt.child.pid ?? 0);
    throw new PetStartupError(
      "PET_LAUNCH_FAILED",
      `桌宠启动超时。${attempt.stderrTail.length ? `\n${attempt.stderrTail.join("\n")}` : ""}`,
    );
  }

  const version = ready.version || options.install.version;
  writeRuntimeState(runtimeFile, {
    pid: ready.pid,
    port: ready.port,
    version,
  });
  options.log("info", `桌宠已就绪：pid ${ready.pid}，端口 ${ready.port}，版本 ${version}`);

  // /health 就绪与状态文件落盘之间有几毫秒空档；短暂等待令牌，读不到也不阻止启动。
  const token = await readPetToken(petHome, ready.pid, ready.port);
  if (token === undefined) {
    options.log("warn", "未能读取桌宠菜单令牌，右键菜单可能无法注册；请确认桌宠已重新打包。");
  }

  return createRunningPet({
    pid: ready.pid,
    port: ready.port,
    version,
    token,
    dataDir: options.dataDir,
    runtimeFile,
    installExe: options.install.exe,
    profileDir,
    log: options.log,
    onFatal: options.onFatal,
    child: attempt.child,
  });
}

/** 创建一次启动尝试，并把输出同时写入启动日志。 */
function spawnPetAttempt(
  install: PetInstall,
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  launcherLog: string,
  logFile: string,
): PetAttempt {
  const logOffset = existsSync(logFile) ? statSync(logFile).size : 0;
  const stderrTail: string[] = [];
  const child = spawn(install.exe, [...args], {
    cwd: install.root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: false,
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    appendLauncherLog(launcherLog, chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    appendLauncherLog(launcherLog, chunk);
    for (const line of chunk.toString("utf8").split(/\r?\n/u)) {
      if (!line.trim()) continue;
      stderrTail.push(line.trim());
      if (stderrTail.length > 20) stderrTail.shift();
    }
  });

  return { child, stderrTail, startedAt: Date.now(), logOffset };
}

/** 沙箱失败兜底：秒退、无任何输出，且退出码是 STATUS_BREAKPOINT。 */
function shouldRetryWithoutSandbox(input: {
  readonly code: number | null;
  readonly sawOutput: boolean;
  readonly ranMs: number;
}): boolean {
  if (input.code === null || input.code >>> 0 !== SANDBOX_INIT_FAILED_CODE) return false;
  if (input.sawOutput) return false;
  return input.ranMs < SANDBOX_FALLBACK_WINDOW_MS;
}

/** 桌宠日志在启动后是否有新增内容。 */
function logGrew(file: string, offset: number): boolean {
  try {
    return existsSync(file) && statSync(file).size > offset;
  } catch {
    return false;
  }
}

/** 等待桌宠日志里出现本机服务端口，并用 `/health` 确认可用。 */
async function waitForReady(
  child: ChildProcess,
  logFile: string,
  logOffset: number,
  timeoutMs: number,
  stderrTail: string[],
): Promise<ReadyPet | undefined> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new PetStartupError(
        "PET_LAUNCH_FAILED",
        `桌宠进程启动后立即退出（退出码 ${String(child.exitCode)}）。${
          stderrTail.length ? `\n${stderrTail.join("\n")}` : ""
        }`,
      );
    }

    const port = readPortFromLog(logFile, logOffset);
    if (port !== undefined) {
      const health = await fetchHealth(port);
      const pid = health?.pid ?? child.pid;
      if (health && pid !== undefined) {
        return {
          pid,
          port: health.port ?? port,
          version: health.version ?? "unknown",
        };
      }
    }

    await delay(250);
  }

  return undefined;
}

/** 从桌宠日志的增量部分解析监听端口。 */
function readPortFromLog(file: string, offset: number): number | undefined {
  if (!existsSync(file)) return undefined;

  try {
    const buffer = readFileSync(file);
    if (buffer.length <= offset) return undefined;
    const text = buffer.subarray(offset).toString("utf8");
    const matches = [...text.matchAll(/本机服务 http:\/\/127\.0\.0\.1:(\d+)/gu)];
    const last = matches.at(-1);
    if (!last?.[1]) return undefined;
    const port = Number(last[1]);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
  } catch {
    return undefined;
  }
}

/** 请求桌宠 `/health`；未就绪或不是桌宠时返回 undefined。 */
async function fetchHealth(port: number): Promise<PetHealth | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return undefined;
    const parsed = (await response.json()) as PetHealth;
    const name = parsed.name ?? "";
    if (!name.startsWith("dsh-pet")) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** 创建运行句柄，并挂上异常退出通知。 */
function createRunningPet(options: {
  readonly pid: number;
  readonly port: number;
  readonly version: string;
  readonly token: string | undefined;
  readonly dataDir: string;
  readonly runtimeFile: string;
  /** 桌宠可执行文件；用于按镜像路径兜底识别残留进程。 */
  readonly installExe: string;
  /** Kotana 专用 Chromium profile；判断进程是否属于本次 Kotana。 */
  readonly profileDir: string;
  readonly log: StartPetOptions["log"];
  readonly onFatal: StartPetOptions["onFatal"];
  readonly child: ChildProcess | undefined;
}): RunningPet {
  let stopping = false;
  let fatalNotified = false;

  const notifyFatal = (error: Error): void => {
    if (stopping || fatalNotified) return;
    fatalNotified = true;
    options.log("error", error.message);
    options.onFatal(error);
  };

  options.child?.on("exit", (code, signal) => {
    if (stopping) return;
    notifyFatal(
      new PetStartupError(
        "PET_RUNTIME_EXITED",
        `桌宠进程已退出（退出码 ${String(code)}，信号 ${String(signal)}）。Kotana 没有表达出口，即将退出。`,
      ),
    );
  });

  // 复用的桌宠没有子进程句柄，用健康检查确认它没有在后台消失。
  const healthTimer = options.child
    ? undefined
    : setInterval(() => {
        void fetchHealth(options.port).then((health) => {
          if (stopping || fatalNotified) return;
          if (!health || health.pid !== options.pid) {
            notifyFatal(
              new PetStartupError(
                "PET_RUNTIME_EXITED",
                "已运行的桌宠不再响应健康检查。Kotana 没有表达出口，即将退出。",
              ),
            );
          }
        });
      }, 5_000);

  return {
    pid: options.pid,
    port: options.port,
    version: options.version,
    token: options.token,
    async stop(): Promise<void> {
      if (stopping) return;
      stopping = true;
      if (healthTimer) clearInterval(healthTimer);
      await killProcessTree(options.pid);
      // dsh-pet 可能已经切换过主进程：记录里的 pid 不在了，但 Kotana
      // 专用 profile 对应的窗口进程还活着。按镜像路径和命令行再清一次。
      await killManagedPetProcesses(options.installExe, options.profileDir);
      removeRuntimeState(options.runtimeFile);
      await rm(join(options.dataDir, "pet", "runtime.json"), { force: true }).catch(() => undefined);
    },
  };
}

/** 结束桌宠进程树；已经退出时静默成功。 */
async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  await new Promise<void>((resolvePromise) => {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try {
        process.kill(pid);
      } catch {
        // 进程已经不存在。
      }
      resolvePromise();
    }, 5_000);

    killer.on("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
    killer.on("error", () => {
      clearTimeout(timer);
      try {
        process.kill(pid);
      } catch {
        // 进程已经不存在。
      }
      resolvePromise();
    });
  });
}

/** Windows 进程信息；字段可能为 null。 */
interface WindowsProcessInfo {
  readonly ProcessId?: number;
  readonly ExecutablePath?: string | null;
  readonly CommandLine?: string | null;
}

/**
 * 按镜像路径与 Kotana 专用 profile 清理残留桌宠进程。
 *
 * dsh-pet 是 Electron 应用，主进程退出后可能留下同一 profile 的窗口进程；
 * 只按记下的 pid 结束会漏掉它们。这里用一次系统进程查询做兜底，且只匹配
 * 本次 Kotana 的 exe 或 `--user-data-dir=<dataDir>/pet/profile`，不会误杀
 * 用户手动启动的其它桌宠实例。
 */
async function killManagedPetProcesses(
  installExe: string,
  profileDir: string,
): Promise<void> {
  const pids = await findManagedPetProcessIds(installExe, profileDir);
  for (const pid of pids) {
    await killProcessTree(pid);
  }
}

/** 查询属于本次 Kotana 的 dsh-pet 进程号。 */
async function findManagedPetProcessIds(
  installExe: string,
  profileDir: string,
): Promise<number[]> {
  const script = [
    "$items = Get-CimInstance Win32_Process -Filter \"Name='dsh-pet.exe'\" |",
    "Select-Object ProcessId, ExecutablePath, CommandLine;",
    "if ($null -eq $items) { '[]' } else { ConvertTo-Json -InputObject @($items) -Compress }",
  ].join(" ");

  const output = await runPowerShell(script);
  if (!output.trim()) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    return [];
  }

  const items = Array.isArray(parsed) ? parsed : [parsed];
  const marker = `--user-data-dir=${profileDir}`.toLowerCase();
  const result: number[] = [];

  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const info = item as WindowsProcessInfo;
    const pid = info.ProcessId;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) continue;
    if (pid === process.pid) continue;

    const executable = typeof info.ExecutablePath === "string" ? info.ExecutablePath : "";
    const commandLine = typeof info.CommandLine === "string" ? info.CommandLine : "";
    if (
      (executable !== "" && sameWindowsPath(executable, installExe)) ||
      commandLine.toLowerCase().includes(marker)
    ) {
      result.push(pid);
    }
  }

  return result;
}

/** 忽略大小写与斜杠方向比较 Windows 路径。 */
function sameWindowsPath(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/[\\/]+/gu, "\\").replace(/\\+$/u, "").toLowerCase();
  return normalize(left) === normalize(right);
}

/** 执行一次 PowerShell 查询；失败时返回空字符串。 */
function runPowerShell(script: string): Promise<string> {
  return new Promise((resolvePromise) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 5_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        resolvePromise(error ? "" : String(stdout));
      },
    );
  });
}

/** 桌宠运行状态文件。 */
function petRuntimeFile(dataDir: string): string {
  return join(dataDir, "pet", "runtime.json");
}

/**
 * 读取桌宠写出的能力令牌。
 *
 * dsh-pet 的 standalone CLI 与应用入口都会把端口和令牌写入
 * `standalone-runtime.json`；只接受 pid/port 匹配的记录，避免拿到旧进程的令牌。
 * 文件可能比 `/health` 晚几毫秒落盘，因此最多等待 3 秒。
 */
async function readPetToken(
  petHome: string,
  pid: number,
  port: number,
): Promise<string | undefined> {
  const file = join(petHome, "dsh-pet", "standalone-runtime.json");
  const deadline = Date.now() + 3_000;

  while (Date.now() < deadline) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as PetStandaloneState;
      if (
        parsed.pid === pid &&
        parsed.port === port &&
        typeof parsed.token === "string" &&
        parsed.token.length > 0
      ) {
        return parsed.token;
      }
    } catch {
      // 文件尚未写入；继续等待。
    }
    await delay(100);
  }

  return undefined;
}

/** 读取上次启动状态。 */
function readRuntimeState(file: string): PetRuntimeState | undefined {
  if (!existsSync(file)) return undefined;

  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<PetRuntimeState>;
    if (
      typeof parsed.pid !== "number" ||
      typeof parsed.port !== "number" ||
      typeof parsed.version !== "string"
    ) {
      return undefined;
    }
    return { pid: parsed.pid, port: parsed.port, version: parsed.version };
  } catch {
    return undefined;
  }
}

/** 写入运行状态。 */
function writeRuntimeState(file: string, state: PetRuntimeState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/** 删除运行状态。 */
function removeRuntimeState(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // 状态文件本来就不存在。
  }
}

/** 把桌宠输出追加到启动日志，便于启动失败时排查。 */
function appendLauncherLog(file: string, chunk: Buffer): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, chunk);
  } catch {
    // 日志失败不能影响桌宠启动。
  }
}

/** 延迟工具。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
