/**
 * 文件与网络自检探针。
 *
 * 只做最小副作用：数据目录写入一个临时文件后删除、绑定一个回环端口、
 * 读取模型目录与磁盘统计。所有失败都转成可读结论，不向上抛出。
 */
import { randomUUID } from "node:crypto";
import { mkdir, stat, statfs, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import type { ProbeResult } from "../domain/self-check.js";
import type { SelfCheckProbes } from "../ports/self-check.js";

/** 磁盘警告阈值：1 GiB。 */
export const DISK_WARN_BYTES = 1024 * 1024 * 1024;

/** 磁盘失败阈值：200 MiB。 */
export const DISK_FAIL_BYTES = 200 * 1024 * 1024;

/** 默认自检探针。 */
export class FsSelfCheckProbes implements SelfCheckProbes {
  /** 数据目录可创建并写入一个临时文件。 */
  async dataDirWritable(dataDir: string): Promise<ProbeResult> {
    const probePath = join(
      dataDir,
      `.doctor-write-${process.pid}-${randomUUID()}.tmp`,
    );

    try {
      await mkdir(dataDir, { recursive: true });
      await writeFile(probePath, "ok", "utf8");
      await unlink(probePath);
      return {
        status: "pass",
        summary: `数据目录可写：${dataDir}`,
        details: { dataDir },
      };
    } catch (error) {
      await unlink(probePath).catch(() => undefined);
      return {
        status: "fail",
        summary: `数据目录不可写：${dataDir}（${describeError(error)}）`,
        remediation:
          "检查目录权限、磁盘是否只读或已满；也可用 KOTANA_DATA_DIR 指向一个可写的绝对路径。",
        details: { dataDir },
      };
    }
  }

  /** 本机回环端口可绑定。 */
  async controlPort(): Promise<ProbeResult> {
    return new Promise<ProbeResult>((resolve) => {
      const server = createServer();
      server.unref();
      let settled = false;
      const timer = setTimeout(() => {
        finish({
          status: "fail",
          summary: "控制面端口探测超时。",
          remediation:
            "检查本机回环网络是否被安全软件拦截，或重启后重试。",
        });
      }, 5_000);
      timer.unref();

      const finish = (result: ProbeResult, shouldClose = true): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (shouldClose && server.listening) {
          server.close(() => resolve(result));
        } else {
          resolve(result);
        }
      };

      server.once("error", (error) => {
        finish(
          {
            status: "fail",
            summary: `控制面端口不可用：${describeError(error)}`,
            remediation:
              "检查本机回环网络是否被安全软件拦截，或是否有程序占满端口；重启后重试。",
          },
          false,
        );
      });
      server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
        const address = server.address();
        const port =
          typeof address === "object" && address !== null ? address.port : 0;
        finish({
          status: "pass",
          summary: `控制面端口可用（回环临时端口 ${port}）。`,
          details: { host: "127.0.0.1", port },
        });
      });
    });
  }

  /** 模型目录可访问；默认目录缺失只警告，显式配置缺失则失败。 */
  async modelDirAccessible(
    modelDir: string,
    configured: boolean,
  ): Promise<ProbeResult> {
    try {
      const info = await stat(modelDir);
      if (!info.isDirectory()) {
        return {
          status: "fail",
          summary: `模型路径不是目录：${modelDir}`,
          remediation:
            "把 KOTANA_MODEL_DIR 或数据目录下的 models 指向一个真实目录，或删除该路径。",
          details: { modelDir, configured },
        };
      }
      return {
        status: "pass",
        summary: `模型目录可访问：${modelDir}`,
        details: { modelDir, configured },
      };
    } catch (error) {
      const missing = isNotFound(error);
      if (!configured && missing) {
        return {
          status: "warn",
          summary: `默认模型目录不存在：${modelDir}。`,
          remediation:
            "使用远程 Provider 时可忽略；需要本地模型时创建该目录或设置 KOTANA_MODEL_DIR。",
          details: { modelDir, configured },
        };
      }
      return {
        status: "fail",
        summary: missing
          ? `配置的模型目录不存在：${modelDir}`
          : `模型目录不可访问：${modelDir}（${describeError(error)}）`,
        remediation:
          "确认路径拼写正确、目录存在且当前用户可读；不需要本地模型时移除此配置。",
        details: { modelDir, configured },
      };
    }
  }

  /** 磁盘剩余空间；阈值可在这里集中调整。 */
  async diskFree(dataDir: string): Promise<ProbeResult> {
    try {
      const info = await statfs(dataDir);
      const freeBytes = info.bavail * info.bsize;
      const details = { freeBytes, warnBytes: DISK_WARN_BYTES, failBytes: DISK_FAIL_BYTES };

      if (freeBytes < DISK_FAIL_BYTES) {
        return {
          status: "fail",
          summary: `磁盘剩余空间不足：${formatBytes(freeBytes)}。`,
          remediation:
            "清理磁盘或把 KOTANA_DATA_DIR 移到空间充足的磁盘，至少保留 200 MiB。",
          details,
        };
      }
      if (freeBytes < DISK_WARN_BYTES) {
        return {
          status: "warn",
          summary: `磁盘剩余空间偏低：${formatBytes(freeBytes)}。`,
          remediation: "建议清理磁盘，保留至少 1 GiB 供日志、记忆与诊断包使用。",
          details,
        };
      }
      return {
        status: "pass",
        summary: `磁盘剩余空间充足：${formatBytes(freeBytes)}。`,
        details,
      };
    } catch (error) {
      return {
        status: "warn",
        summary: `无法读取磁盘剩余空间：${describeError(error)}`,
        remediation: "确认数据目录存在；若磁盘统计不可用，可忽略此项。",
        details: { dataDir },
      };
    }
  }
}

/** 字节数可读形式。 */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GiB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  }
  return `${bytes} B`;
}

/** 是否文件不存在。 */
function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

/** 异常转可读文本。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
