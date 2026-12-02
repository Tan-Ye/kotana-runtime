import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeFacade } from "../application/runtime-facade.js";
import type {
  SoftwareScanOptions,
  SoftwareScanResult,
} from "../adapters/software/software-scanner.js";
import type { RuntimeComponents } from "./create-runtime.js";

/**
 * 值班台的只读接口层。
 *
 * 值班台不读文件、不直接调用兄弟工具：它把查询通过 Tauri 壳转发到 Kotana
 * 的 CLI 进程，由这里统一从 Runtime 组件取数。16 个方法与旧桌面宿主保持一致，
 * 写入方法在进入 Runtime 之前就被拒绝。
 */
const READ_ONLY_METHODS = new Set([
  "metadata.get",
  "state.get",
  "session.list",
  "session.get",
  "memory.get",
  "memory.list",
  "memory.search",
  "task.get",
  "task.list",
  "steward.history",
  "insight.daily",
  "insight.range",
  "logs.query",
  "collector.status",
  "software.list",
  "software.scan",
]);

/** 处理一条值班台只读请求。 */
export type WebConsoleRequestHandler = (
  method: string,
  payload: unknown,
) => Promise<unknown>;

/** 值班台只读接口。 */
export interface WebConsoleService {
  /** 分发一条请求；白名单外的方法直接抛错。 */
  readonly handle: WebConsoleRequestHandler;
}

/** 创建值班台只读接口层；软件扫描结果只在本次 Kotana 进程内缓存。 */
export function createWebConsoleService(
  runtime: RuntimeComponents,
): WebConsoleService {
  let softwareSnapshot: SoftwareScanResult | null = null;

  const handle: WebConsoleRequestHandler = async (method, payload) => {
    if (!READ_ONLY_METHODS.has(method)) {
      throw new Error(`桌面端只读，拒绝写入请求：${method}`);
    }

    switch (method) {
      case "metadata.get":
        return {
          provider: runtime.facade.getProviderConfig(),
        };
      case "session.get":
        return runtime.facade.getSession(readString(payload, "sessionId"));
      case "session.list":
        return runtime.facade.listSessions();
      case "memory.get":
        return runtime.facade.getMemory(readString(payload, "memoryId"));
      case "memory.list":
        return runtime.facade.listMemories(
          (payload ?? undefined) as Parameters<RuntimeFacade["listMemories"]>[0],
        );
      case "memory.search": {
        const object = readObject(payload);
        return runtime.facade.searchMemories(
          readString(object.query, "query"),
          object.options as Parameters<RuntimeFacade["searchMemories"]>[1],
        );
      }
      case "state.get":
        return runtime.facade.getState();
      case "task.get":
        return runtime.facade.getTask(readString(payload, "taskId"));
      case "task.list":
        return runtime.facade.listTasks();
      case "steward.history":
        return readStewardRecords(
          runtime.config.dataDir,
          readOptionalNumber(payload, "limit") ?? 30,
        );
      case "insight.daily": {
        const raw = readOptionalString(payload, "date");
        const dateMs = raw === undefined ? Date.now() : parseLocalDate(raw);
        return runtime.insightSource.daily(dateMs);
      }
      case "insight.range": {
        const object = readObject(payload);
        const from = Date.parse(readRequiredString(object.from, "from"));
        const to = Date.parse(readRequiredString(object.to, "to"));
        if (Number.isNaN(from) || Number.isNaN(to)) {
          throw new Error("时间区间格式无法识别");
        }
        return runtime.insightSource.range(from, to);
      }
      case "logs.query":
        return runtime.facade.queryLogs(
          (payload ?? undefined) as Parameters<RuntimeFacade["queryLogs"]>[0],
        );
      case "collector.status":
        return runtime.activityCollector.status();
      case "software.list":
        return softwareSnapshot;
      case "software.scan": {
        const result = await runtime.softwareScanner.scan(
          readSoftwareOptions(payload),
        );
        softwareSnapshot = result;
        return result;
      }
      default:
        throw new Error(`桌面端不支持请求：${method}`);
    }
  };

  return { handle };
}

/** 读取软件扫描参数；缺省时只返回可调用软件。 */
function readSoftwareOptions(value: unknown): SoftwareScanOptions {
  if (value === null || value === undefined) {
    return {};
  }

  const object = readObject(value);
  const drives = Array.isArray(object.drives)
    ? object.drives.filter((item): item is string => typeof item === "string")
    : [];

  return {
    ...(drives.length > 0 ? { drives } : {}),
    ...(object.includeUncallable === true ? { includeUncallable: true } : {}),
    ...(object.includeAll === true ? { includeAll: true } : {}),
  };
}

/** 派发记录落盘路径：`<dataDir>/steward/dispatches.jsonl`（由 CLI 写入，值班台只读）。 */
function stewardRecordPath(dataDir: string): string {
  return join(dataDir, "steward", "dispatches.jsonl");
}

/** 读取最近的派发记录，最新在前。 */
function readStewardRecords(
  dataDir: string,
  limit: number,
): readonly unknown[] {
  try {
    const content = readFileSync(stewardRecordPath(dataDir), "utf8");
    const lines = content.split(/\r?\n/u).filter((line) => line.trim() !== "");
    const slice = lines.slice(Math.max(0, lines.length - limit));
    const records: unknown[] = [];
    for (const line of slice) {
      try {
        records.push(JSON.parse(line));
      } catch {
        // 坏行跳过。
      }
    }
    return records.reverse();
  } catch {
    return [];
  }
}

/** 从对象中读取必填字符串字段。 */
function readString(value: unknown, field: string): string {
  const object = readObject(value);
  const result = object[field];
  if (typeof result !== "string" || !result.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return result;
}

/** 从对象中读取可选字符串字段；payload 为空时返回 undefined。 */
function readOptionalString(
  value: unknown,
  field: string,
): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const object = readObject(value);
  const result = object[field];
  return typeof result === "string" && result.trim() ? result : undefined;
}

/** 读取已经取出的字符串值。 */
function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} 必须是非空字符串`);
  }
  return value;
}

/** 读取可选数字字段；payload 为空时返回 undefined。 */
function readOptionalNumber(
  value: unknown,
  field: string,
): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const item = readObject(value)[field];
  return typeof item === "number" && Number.isFinite(item) ? item : undefined;
}

/** 把 `YYYY-MM-DD` 或 ISO 时间解析成本地时间戳。 */
function parseLocalDate(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text.trim());
  if (match) {
    const [, year, month, day] = match;
    return new Date(Number(year), Number(month) - 1, Number(day)).getTime();
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    throw new Error(`日期格式无法识别：${text}`);
  }
  return parsed;
}

/** 将未知输入限制为普通对象。 */
function readObject(value: unknown): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("请求 payload 必须是对象");
  }
  return value as Record<string, any>;
}
