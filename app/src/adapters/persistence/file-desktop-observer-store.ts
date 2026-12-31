/**
 * 只读桌面感知宿主侧本地持久化适配器。
 *
 * 落盘于 `<dataDir>/desktop-observer/`：
 * - `settings.json`：宿主设置（原子替换）
 * - `bindings.json`：显式确认的强绑定列表（原子替换）
 * - `observations.jsonl`：观测流水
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
  DESKTOP_OBSERVER_SCHEMA_VERSION,
  type DesktopAuditRecord,
  type DesktopBinding,
  type DesktopObservationRecord,
  type DesktopObserverSettings,
} from "../../domain/desktop-observer.js";
import type {
  DesktopObservationListOptions,
  DesktopObserverStore,
} from "../../ports/desktop-observer-store.js";

export interface FileDesktopObserverStoreOptions {
  readonly dataDir: string;
  readonly writeQueue?: FileWriteQueue;
}

export class FileDesktopObserverStore implements DesktopObserverStore {
  private readonly dir: string;
  private readonly settingsPath: string;
  private readonly bindingsPath: string;
  private readonly observationsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileDesktopObserverStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new Error("FileDesktopObserverStore 的 dataDir 不能为空");
    }
    this.dir = resolve(dataDir, "desktop-observer");
    this.settingsPath = join(this.dir, "settings.json");
    this.bindingsPath = join(this.dir, "bindings.json");
    this.observationsPath = join(this.dir, "observations.jsonl");
    this.auditPath = join(this.dir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadSettings(): Promise<DesktopObserverSettings | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.settingsPath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== DESKTOP_OBSERVER_SCHEMA_VERSION ||
      typeof parsed["visionOutboundEnabled"] !== "boolean"
    ) {
      throw new Error(`桌面感知设置文件格式无效：${this.settingsPath}`);
    }
    return parsed as unknown as DesktopObserverSettings;
  }

  async saveSettings(settings: DesktopObserverSettings): Promise<void> {
    await this.writeJsonAtomic(this.settingsPath, settings);
  }

  async listBindings(): Promise<readonly DesktopBinding[]> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.bindingsPath);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== DESKTOP_OBSERVER_SCHEMA_VERSION ||
      !Array.isArray(parsed["bindings"])
    ) {
      throw new Error(`桌面感知绑定文件格式无效：${this.bindingsPath}`);
    }
    return parsed["bindings"] as DesktopBinding[];
  }

  async saveBindings(bindings: readonly DesktopBinding[]): Promise<void> {
    await this.writeJsonAtomic(this.bindingsPath, {
      schemaVersion: DESKTOP_OBSERVER_SCHEMA_VERSION,
      bindings,
    });
  }

  async appendObservation(record: DesktopObservationRecord): Promise<void> {
    await this.appendJsonl(this.observationsPath, record);
  }

  async listObservations(
    options: DesktopObservationListOptions = {},
  ): Promise<readonly DesktopObservationRecord[]> {
    const all = await this.readJsonl<DesktopObservationRecord>(
      this.observationsPath,
      "桌面感知观测记录",
    );
    let filtered = options.bindingId
      ? all.filter((item) => item.bindingId === options.bindingId)
      : all;
    if (options.statuses && options.statuses.length > 0) {
      const allowed = new Set(options.statuses);
      filtered = filtered.filter((item) => allowed.has(item.status));
    }
    const limit = Math.max(1, options.limit ?? 50);
    return filtered.slice(-limit);
  }

  async appendAudit(record: DesktopAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(limit = 50): Promise<readonly DesktopAuditRecord[]> {
    const all = await this.readJsonl<DesktopAuditRecord>(
      this.auditPath,
      "桌面感知审计记录",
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
