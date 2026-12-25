import { access, mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** 单实例锁文件内容。 */
interface InstanceLockRecord {
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly startedAt: string;
}

/** Kotana 单实例锁。 */
export interface InstanceLock {
  /** 锁文件绝对路径。 */
  readonly filePath: string;
  /** 当前实例的进程号。 */
  readonly pid: number;
  /** 释放锁；只删除属于当前进程的锁文件。 */
  release(): Promise<void>;
}

/** 已有 Kotana 实例在运行时抛出的错误。 */
export class KotanaAlreadyRunningError extends Error {
  /** 已在运行的进程号。 */
  readonly pid: number;

  /** 创建「已在运行」错误。 */
  constructor(pid: number) {
    super(`Kotana 已在运行（进程 ${pid}）。程序只允许一个实例。`);
    this.name = "KotanaAlreadyRunningError";
    this.pid = pid;
  }
}

/** 获取单实例锁的选项。 */
export interface AcquireInstanceLockOptions {
  /** Kotana 数据目录。 */
  readonly dataDir: string;
  /** 进程号；测试可注入。 */
  readonly pid?: number;
  /** 当前时间；测试可注入。 */
  readonly now?: () => string;
}

/** 锁文件名。 */
const LOCK_FILE_NAME = "runtime.lock";

/** 锁文件已存在时最多重试次数。 */
const ACQUIRE_ATTEMPTS = 3;

/**
 * 获取单实例锁。
 *
 * 锁文件用 `wx` 原子创建；已存在时检查其中记录的进程是否仍存活：
 * 存活说明已有 Kotana 在运行，直接抛错；已退出则视为僵尸锁并清理重试。
 * 这样双击两次只会留下一个 Runtime，第二个进程会带着可读原因退出。
 */
export async function acquireInstanceLock(
  options: AcquireInstanceLockOptions,
): Promise<InstanceLock> {
  const pid = options.pid ?? process.pid;
  const filePath = join(options.dataDir, LOCK_FILE_NAME);
  await mkdir(dirname(filePath), { recursive: true });

  const record: InstanceLockRecord = {
    schemaVersion: 1,
    pid,
    startedAt: (options.now ?? defaultNow)(),
  };

  for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt += 1) {
    try {
      const handle = await open(filePath, "wx");
      try {
        await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, "utf8");
      } finally {
        await handle.close();
      }

      return {
        filePath,
        pid,
        release: () => releaseInstanceLock(filePath, pid),
      };
    } catch (error) {
      if (!isAlreadyExistsError(error)) {
        throw error;
      }
    }

    const existing = await readLockRecord(filePath);
    if (existing !== undefined) {
      if (isProcessAlive(existing.pid)) {
        throw new KotanaAlreadyRunningError(existing.pid);
      }
    } else {
      // 另一个进程可能刚创建文件、还没写完；给一次短暂机会再判断。
      await delay(50);
      const retried = await readLockRecord(filePath);
      if (retried !== undefined && isProcessAlive(retried.pid)) {
        throw new KotanaAlreadyRunningError(retried.pid);
      }
    }

    // 僵尸锁：进程已退出或内容不可解析，清掉后重试。
    const removed = await unlink(filePath).then(
      () => true,
      () => false,
    );
    if (removed && !(await fileExists(filePath))) {
      continue;
    }

    // Windows 上锁文件可能因为残留句柄暂时删不掉。覆写前再次复核是否已被
    // 其它存活进程接管，覆写后再校验 pid 归属，避免并发竞态双实例同时放行。
    const rechecked = await readLockRecord(filePath);
    if (rechecked !== undefined && isProcessAlive(rechecked.pid)) {
      throw new KotanaAlreadyRunningError(rechecked.pid);
    }

    try {
      await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      const verified = await readLockRecord(filePath);
      if (verified?.pid === pid) {
        return {
          filePath,
          pid,
          release: () => releaseInstanceLock(filePath, pid),
        };
      }
    } catch {
      // 覆盖也失败时继续下一轮重试。
    }
  }

  throw new Error(`无法获取 Kotana 单实例锁：${filePath}`);
}

/** 释放锁；锁已被其它实例接管时不动它。 */
async function releaseInstanceLock(
  filePath: string,
  pid: number,
): Promise<void> {
  const existing = await readLockRecord(filePath);
  // 只有确认锁仍归当前 pid 所有时才删除；若读取为 undefined（其它进程可能刚建空文件），不误删。
  if (existing === undefined || existing.pid !== pid) {
    return;
  }

  await unlink(filePath).catch(() => undefined);
}

/** 读取锁文件；不存在或内容不合法时返回 undefined。 */
async function readLockRecord(
  filePath: string,
): Promise<InstanceLockRecord | undefined> {
  try {
    const content = await readFile(filePath, "utf8");
    const parsed = JSON.parse(content) as Partial<InstanceLockRecord>;

    if (
      parsed.schemaVersion !== 1 ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.startedAt !== "string"
    ) {
      return undefined;
    }

    return {
      schemaVersion: 1,
      pid: parsed.pid,
      startedAt: parsed.startedAt,
    };
  } catch {
    return undefined;
  }
}

/** 判断进程是否存活；无权限探测也按存活处理。 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 判断文件是否仍然存在。 */
async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** 判断错误是否为文件已存在。 */
function isAlreadyExistsError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "EEXIST";
}

/** 默认时间来源。 */
function defaultNow(): string {
  return new Date().toISOString();
}

/** 延迟工具。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
