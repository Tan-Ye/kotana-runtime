import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  DEFAULT_BUDGET_CONFIG,
  isBudgetConfig,
  isLocalMonthKey,
  parseBudgetLedgerRecord,
  type BudgetConfig,
  type BudgetLedgerRecord,
} from "../../domain/budget.js";
import type {
  BudgetConfigStore,
  BudgetLedgerStore,
} from "../../ports/budget-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 预算目录名。 */
const BUDGET_DIR_NAME = "budget";

/** 预算配置文件名。 */
const BUDGET_CONFIG_FILE = "config.json";

/** 预算配置文件 schema 版本。 */
const BUDGET_CONFIG_SCHEMA_VERSION = 1;

/** 月度账本文件前缀与后缀。 */
const LEDGER_PREFIX = "ledger-";
const LEDGER_SUFFIX = ".jsonl";

/** 文件存储构造选项。 */
export interface FileBudgetStoreOptions {
  /** 调用方传入的数据根目录（必须是非空绝对路径）。 */
  readonly dataDir: string;
  /** 共享写入队列。 */
  readonly writeQueue?: WriteQueue;
}

/** 校验并返回绝对 dataDir。 */
function validateDataDir(raw: unknown, label: string): string {
  const dataDir = typeof raw === "string" ? raw.trim() : "";
  if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
    throw new Error(`${label} 的 dataDir 必须是非空绝对路径`);
  }
  return resolve(dataDir);
}

/**
 * 月度预算配置文件存储。
 *
 * 落盘路径：`<dataDir>/budget/config.json`。
 * 文件不存在时返回默认配置（¥100 / CNY）；损坏时明确抛错，不静默回退。
 */
export class FileBudgetConfigStore implements BudgetConfigStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  constructor(options: FileBudgetStoreOptions) {
    const dataDir = validateDataDir(options?.dataDir, "FileBudgetConfigStore");
    this.filePath = resolve(dataDir, BUDGET_DIR_NAME, BUDGET_CONFIG_FILE);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 读取预算配置。 */
  async load(): Promise<BudgetConfig> {
    await this.writeQueue.drain();

    let content: string;
    try {
      content = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNodeError(error, "ENOENT")) {
        return DEFAULT_BUDGET_CONFIG;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error(`月度预算配置不是有效 JSON：${this.filePath}`, {
        cause: error,
      });
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>)["type"] !== "usage-budget-config" ||
      !isBudgetConfig(parsed)
    ) {
      throw new Error(`月度预算配置格式无效：${this.filePath}`);
    }

    const record = parsed as BudgetConfig;
    return {
      schemaVersion: 1,
      monthlyLimit: record.monthlyLimit,
      currency: record.currency.trim().toUpperCase(),
      allocations: { ...record.allocations },
      fallbackPricing: { ...record.fallbackPricing },
      thresholds: { ...record.thresholds },
    };
  }

  /** 原子保存预算配置。 */
  save(config: BudgetConfig): Promise<void> {
    if (!isBudgetConfig(config)) {
      return Promise.reject(new Error("月度预算配置格式无效"));
    }

    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(
        {
          schemaVersion: BUDGET_CONFIG_SCHEMA_VERSION,
          type: "usage-budget-config",
          monthlyLimit: config.monthlyLimit,
          currency: config.currency,
          allocations: config.allocations,
          fallbackPricing: config.fallbackPricing,
          thresholds: config.thresholds,
        },
        null,
        2,
      )}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, this.filePath);
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }
}

/**
 * 按本地自然月独立落盘的预算账本存储。
 *
 * 落盘路径：`<dataDir>/budget/ledger-YYYY-MM.jsonl`。
 * 独立于按 30 天滚动清理的 `usage/` 日文件，确保 31 天自然月账本完整。
 */
export class FileBudgetLedgerStore implements BudgetLedgerStore {
  private readonly budgetDir: string;
  private readonly writeQueue: WriteQueue;

  constructor(options: FileBudgetStoreOptions) {
    const dataDir = validateDataDir(options?.dataDir, "FileBudgetLedgerStore");
    this.budgetDir = resolve(dataDir, BUDGET_DIR_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 追加一条结算记录（校验自然月键防路径遍历）。 */
  append(record: BudgetLedgerRecord): Promise<void> {
    if (!isLocalMonthKey(record.month)) {
      return Promise.reject(
        new Error(`预算账本月份键非法：${String(record.month)}`),
      );
    }

    return this.writeQueue.enqueue(async () => {
      await mkdir(this.budgetDir, { recursive: true });
      await appendFile(
        this.filePathOf(record.month),
        `${JSON.stringify(record)}\n`,
        "utf8",
      );
    });
  }

  /** 读取指定自然月的全部结算记录；损坏行抛出明确错误。 */
  async listMonth(month: string): Promise<readonly BudgetLedgerRecord[]> {
    if (!isLocalMonthKey(month)) {
      throw new Error(`预算账本月份键非法：${String(month)}`);
    }

    await this.writeQueue.drain();
    const filePath = this.filePathOf(month);
    let content: string;
    try {
      content = await readFile(filePath, "utf8");
    } catch (error) {
      if (isNodeError(error, "ENOENT")) {
        return [];
      }
      throw new Error(`无法读取预算账本：${filePath}`, { cause: error });
    }

    const records: BudgetLedgerRecord[] = [];
    for (const [index, line] of content.split(/\r?\n/u).entries()) {
      if (line.trim() === "") continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        throw new Error(`预算账本不是有效 JSON：${filePath}:${index + 1}`, {
          cause: error,
        });
      }

      const record = parseBudgetLedgerRecord(parsed);
      if (record === null) {
        throw new Error(`预算账本记录格式无效：${filePath}:${index + 1}`);
      }
      if (record.month !== month) {
        throw new Error(
          `预算账本记录月份与文件不一致：${filePath}:${index + 1}`,
        );
      }
      records.push(record);
    }

    return records;
  }

  private filePathOf(month: string): string {
    return join(this.budgetDir, `${LEDGER_PREFIX}${month}${LEDGER_SUFFIX}`);
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}
