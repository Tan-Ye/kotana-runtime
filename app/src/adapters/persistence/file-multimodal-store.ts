import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { FileWriteQueue } from "persistent-memory/adapters";
import {
  MULTIMODAL_SCHEMA_VERSION,
  type BodyActionReceipt,
  type MediaObservationRecord,
  type MultimodalAuditRecord,
  type MultimodalBodySettings,
} from "../../domain/multimodal.js";
import type {
  MediaObservationListOptions,
  MultimodalStore,
} from "../../ports/multimodal-store.js";

/** FileMultimodalStore 构造选项。 */
export interface FileMultimodalStoreOptions {
  readonly dataDir: string;
  readonly writeQueue?: FileWriteQueue;
}

/**
 * 多模态与受控电脑空间本地持久化适配器。
 *
 * 落盘于 `<dataDir>/multimodal/`：
 * - `settings.json`：开关、外发边界与开放目录
 * - `observations.jsonl`：图片/OCR/音频观察记录
 * - `receipts.jsonl`：受控空间动作执行回执
 * - `audit.jsonl`：不可变审计流水
 */
export class FileMultimodalStore implements MultimodalStore {
  private readonly dir: string;
  private readonly settingsPath: string;
  private readonly observationsPath: string;
  private readonly receiptsPath: string;
  private readonly auditPath: string;
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileMultimodalStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new Error("FileMultimodalStore 的 dataDir 不能为空");
    }
    this.dir = resolve(dataDir, "multimodal");
    this.settingsPath = join(this.dir, "settings.json");
    this.observationsPath = join(this.dir, "observations.jsonl");
    this.receiptsPath = join(this.dir, "receipts.jsonl");
    this.auditPath = join(this.dir, "audit.jsonl");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  async loadSettings(): Promise<MultimodalBodySettings | null> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(this.settingsPath);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed["schemaVersion"] !== MULTIMODAL_SCHEMA_VERSION ||
      !isRecord(parsed["capabilities"]) ||
      !Array.isArray(parsed["authorizedRoots"])
    ) {
      throw new Error(`多模态设置文件格式无效：${this.settingsPath}`);
    }
    return parsed as unknown as MultimodalBodySettings;
  }

  async saveSettings(settings: MultimodalBodySettings): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.settingsPath), { recursive: true });
      const tmp = `${this.settingsPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
        await rename(tmp, this.settingsPath);
      } catch (error) {
        await unlink(tmp).catch(() => undefined);
        throw error;
      }
    });
  }

  async appendObservation(record: MediaObservationRecord): Promise<void> {
    await this.appendJsonl(this.observationsPath, record);
  }

  async listObservations(
    options: MediaObservationListOptions = {},
  ): Promise<readonly MediaObservationRecord[]> {
    const all = await this.readJsonl<MediaObservationRecord>(
      this.observationsPath,
      "多模态观察记录",
    );
    const filtered = options.kind
      ? all.filter((item) => item.kind === options.kind)
      : all;
    const limit = options.limit ?? 50;
    return filtered.slice(-Math.max(1, limit));
  }

  async appendReceipt(receipt: BodyActionReceipt): Promise<void> {
    await this.appendJsonl(this.receiptsPath, receipt);
  }

  async listReceipts(limit = 50): Promise<readonly BodyActionReceipt[]> {
    const all = await this.readJsonl<BodyActionReceipt>(
      this.receiptsPath,
      "受控空间回执记录",
    );
    return all.slice(-Math.max(1, limit));
  }

  async appendAudit(record: MultimodalAuditRecord): Promise<void> {
    await this.appendJsonl(this.auditPath, record);
  }

  async listAudits(limit = 50): Promise<readonly MultimodalAuditRecord[]> {
    const all = await this.readJsonl<MultimodalAuditRecord>(
      this.auditPath,
      "多模态与受控空间审计记录",
    );
    return all.slice(-Math.max(1, limit));
  }

  private async appendJsonl(filePath: string, value: unknown): Promise<void> {
    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      await appendFile(filePath, `${JSON.stringify(value)}\n`, "utf8");
    });
  }

  private async readJsonl<T>(filePath: string, label: string): Promise<T[]> {
    await this.writeQueue.drain();
    const raw = await readOptionalUtf8(filePath);
    if (raw === null) return [];
    const lines = raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    const items: T[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(lines[i]!);
      } catch (error) {
        throw new Error(
          `${label}第 ${i + 1} 行不是有效 JSON（${filePath}）：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!isRecord(parsed)) {
        throw new Error(`${label}第 ${i + 1} 行格式无效：${filePath}`);
      }
      items.push(parsed as T);
    }
    return items;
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
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
