/**
 * QQ 窗口受控私聊桥接文件持久化适配器（Module 2A）。
 *
 * 落盘于 `<dataDir>/qq-window-bridge/`：
 * - `settings.json`：宿主设置（原子替换）
 * - `binding.json`：测试小号窗口强绑定与输入区配置（原子替换）
 * - `state.json`：基线与去重/防回声状态（原子替换）
 * - `exchanges.jsonl`：不可变收发与判定流水
 * - `audit.jsonl`：不可变审计流水
 */
import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
  type QqWindowBinding,
  type QqWindowBridgeAuditRecord,
  type QqWindowBridgeRuntimeState,
  type QqWindowBridgeSettings,
  type QqWindowExchangeRecord,
} from "../../domain/qq-window-bridge.js";
import type { QqWindowBridgeStore } from "../../ports/qq-window-bridge-store.js";

export interface FileQqWindowBridgeStoreOptions {
  readonly dataDir: string;
  readonly writeQueue?: FileWriteQueue;
}

export class FileQqWindowBridgeStore implements QqWindowBridgeStore {
  private readonly dir: string;
  private readonly settingsPath: string;
  private readonly bindingPath: string;
  private readonly statePath: string;
  private readonly exchangesPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileQqWindowBridgeStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new Error("FileQqWindowBridgeStore 的 dataDir 不能为空");
    }
    this.dir = resolve(dataDir, "qq-window-bridge");
    this.settingsPath = join(this.dir, "settings.json");
    this.bindingPath = join(this.dir, "binding.json");
    this.statePath = join(this.dir, "state.json");
    this.exchangesPath = join(this.dir, "exchanges.jsonl");
    this.auditPath = join(this.dir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadSettings(): Promise<QqWindowBridgeSettings | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.settingsPath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== QQ_WINDOW_BRIDGE_SCHEMA_VERSION ||
      typeof parsed["enabled"] !== "boolean"
    ) {
      throw new Error(`QQ 窗口私聊设置文件格式无效：${this.settingsPath}`);
    }
    return parsed as unknown as QqWindowBridgeSettings;
  }

  async saveSettings(settings: QqWindowBridgeSettings): Promise<void> {
    await this.writeJsonAtomic(this.settingsPath, settings);
  }

  async loadBinding(): Promise<QqWindowBinding | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.bindingPath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== QQ_WINDOW_BRIDGE_SCHEMA_VERSION
    ) {
      throw new Error(`QQ 窗口绑定文件格式无效：${this.bindingPath}`);
    }
    return (parsed["binding"] as QqWindowBinding | null) ?? null;
  }

  async saveBinding(binding: QqWindowBinding | null): Promise<void> {
    await this.writeJsonAtomic(this.bindingPath, {
      schemaVersion: QQ_WINDOW_BRIDGE_SCHEMA_VERSION,
      binding,
    });
  }

  async loadState(): Promise<QqWindowBridgeRuntimeState | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.statePath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== QQ_WINDOW_BRIDGE_SCHEMA_VERSION ||
      typeof parsed["baselineSeeded"] !== "boolean" ||
      !Array.isArray(parsed["seenFingerprints"]) ||
      !Array.isArray(parsed["recentOutboundTexts"])
    ) {
      throw new Error(`QQ 窗口去重状态文件格式无效：${this.statePath}`);
    }
    return parsed as unknown as QqWindowBridgeRuntimeState;
  }

  async saveState(state: QqWindowBridgeRuntimeState): Promise<void> {
    await this.writeJsonAtomic(this.statePath, state);
  }

  async appendExchange(record: QqWindowExchangeRecord): Promise<void> {
    await this.appendJsonl(this.exchangesPath, record);
  }

  async listExchanges(limit = 50): Promise<readonly QqWindowExchangeRecord[]> {
    const all = await this.readJsonl<QqWindowExchangeRecord>(
      this.exchangesPath,
      "QQ 窗口收发流水",
    );
    return all.slice(-Math.max(1, limit));
  }

  async appendAudit(record: QqWindowBridgeAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(limit = 50): Promise<readonly QqWindowBridgeAuditRecord[]> {
    const all = await this.readJsonl<QqWindowBridgeAuditRecord>(
      this.auditPath,
      "QQ 窗口私聊审计",
    );
    return all.slice(-Math.max(1, limit));
  }

  private async writeJsonAtomic(
    filePath: string,
    payload: unknown,
  ): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
        await rename(tmp, filePath);
      } catch (error) {
        await unlink(tmp).catch(() => undefined);
        throw error;
      }
    });
  }

  private async appendJsonl(filePath: string, record: unknown): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      await appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");
    });
  }

  private async readJsonl<T>(
    filePath: string,
    label: string,
  ): Promise<readonly T[]> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(filePath);
    if (raw === null) return [];
    const lines = raw.split(/\r?\n/u).filter((line) => line.trim().length > 0);
    const result: T[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      try {
        result.push(JSON.parse(lines[i] as string) as T);
      } catch (error) {
        throw new Error(
          `${label} JSONL 第 ${i + 1} 行损坏（${filePath}）：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return result;
  }
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
