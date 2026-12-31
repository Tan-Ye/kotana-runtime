/**
 * 受控 GUI 操作宿主侧本地持久化适配器。
 *
 * 落盘于 `<dataDir>/desktop-operator/`：
 * - `settings.json`：宿主设置（原子替换）
 * - `grants.json`：显式确认的强绑定写授权列表（原子替换）
 * - `receipts.jsonl`：不可变执行回执流水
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
  DESKTOP_OPERATOR_SCHEMA_VERSION,
  type DesktopOperatorSettings,
  type GuiActionReceipt,
  type GuiAuditRecord,
  type GuiWriteGrant,
} from "../../domain/desktop-operator.js";
import type {
  DesktopOperatorStore,
  GuiReceiptListOptions,
} from "../../ports/desktop-operator-store.js";

export interface FileDesktopOperatorStoreOptions {
  readonly dataDir: string;
  readonly writeQueue?: FileWriteQueue;
}

export class FileDesktopOperatorStore implements DesktopOperatorStore {
  private readonly dir: string;
  private readonly settingsPath: string;
  private readonly grantsPath: string;
  private readonly receiptsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileDesktopOperatorStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new Error("FileDesktopOperatorStore 的 dataDir 不能为空");
    }
    this.dir = resolve(dataDir, "desktop-operator");
    this.settingsPath = join(this.dir, "settings.json");
    this.grantsPath = join(this.dir, "grants.json");
    this.receiptsPath = join(this.dir, "receipts.jsonl");
    this.auditPath = join(this.dir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadSettings(): Promise<DesktopOperatorSettings | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.settingsPath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== DESKTOP_OPERATOR_SCHEMA_VERSION ||
      typeof parsed["enabled"] !== "boolean"
    ) {
      throw new Error(`受控 GUI 操作设置文件格式无效：${this.settingsPath}`);
    }
    return parsed as unknown as DesktopOperatorSettings;
  }

  async saveSettings(settings: DesktopOperatorSettings): Promise<void> {
    await this.writeJsonAtomic(this.settingsPath, settings);
  }

  async listGrants(): Promise<readonly GuiWriteGrant[]> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.grantsPath);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== DESKTOP_OPERATOR_SCHEMA_VERSION ||
      !Array.isArray(parsed["grants"])
    ) {
      throw new Error(`受控 GUI 写授权文件格式无效：${this.grantsPath}`);
    }
    return parsed["grants"] as GuiWriteGrant[];
  }

  async saveGrants(grants: readonly GuiWriteGrant[]): Promise<void> {
    await this.writeJsonAtomic(this.grantsPath, {
      schemaVersion: DESKTOP_OPERATOR_SCHEMA_VERSION,
      grants,
    });
  }

  async appendReceipt(receipt: GuiActionReceipt): Promise<void> {
    await this.appendJsonl(this.receiptsPath, receipt);
  }

  async listReceipts(
    options: GuiReceiptListOptions = {},
  ): Promise<readonly GuiActionReceipt[]> {
    const all = await this.readJsonl<GuiActionReceipt>(
      this.receiptsPath,
      "受控 GUI 操作回执",
    );
    let filtered = options.grantId
      ? all.filter((item) => item.grantId === options.grantId)
      : all;
    if (options.status !== undefined) {
      filtered = filtered.filter((item) => item.status === options.status);
    }
    const limit = Math.max(1, options.limit ?? 50);
    return filtered.slice(-limit);
  }

  async appendAudit(record: GuiAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(limit = 50): Promise<readonly GuiAuditRecord[]> {
    const all = await this.readJsonl<GuiAuditRecord>(
      this.auditPath,
      "受控 GUI 操作审计",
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
