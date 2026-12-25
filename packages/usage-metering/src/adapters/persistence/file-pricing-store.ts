import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  DEFAULT_USAGE_PRICING,
  isUsagePricing,
  normalizeModelName,
  type UsagePricing,
} from "../../domain/pricing.js";
import type { PricingStore } from "../../ports/pricing-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 配置格式版本。 */
const PRICING_SCHEMA_VERSION = 1;

/** 配置文件名。 */
const PRICING_FILE_NAME = "usage-pricing.json";

/** 文件单价存储选项。 */
export interface FilePricingStoreOptions {
  readonly dataDir: string;
  readonly writeQueue?: WriteQueue;
}

/**
 * 用单个 JSON 文件保存各个模型的单价。
 *
 * 文件不存在时返回空配置，界面只展示 token 与次数；损坏时明确报错，
 * 不退回默认价格，避免把估算值冒充真实金额。
 */
export class FilePricingStore implements PricingStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  constructor(options: FilePricingStoreOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";

    if (!dataDir || dataDir.includes("\0") || !isAbsolute(dataDir)) {
      throw new Error("FilePricingStore 的 dataDir 必须是非空绝对路径");
    }

    this.filePath = resolve(dataDir, PRICING_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 读取单价；文件不存在时使用空配置。 */
  async load(): Promise<UsagePricing> {
    await this.writeQueue.drain();

    try {
      const content = await readFile(this.filePath, "utf8");
      let value: unknown;

      try {
        value = JSON.parse(content);
      } catch (error) {
        throw new Error(`模型单价配置不是有效 JSON：${this.filePath}`, {
          cause: error,
        });
      }

      if (
        typeof value !== "object" ||
        value === null ||
        (value as Record<string, unknown>)["schemaVersion"] !==
          PRICING_SCHEMA_VERSION ||
        (value as Record<string, unknown>)["type"] !== "usage-pricing" ||
        !isUsagePricing(value)
      ) {
        throw new Error(`模型单价配置格式无效：${this.filePath}`);
      }

      const rawPricing = value as UsagePricing;
      const models: Record<string, UsagePricing["models"][string]> = {};
      for (const [name, price] of Object.entries(rawPricing.models)) {
        models[normalizeModelName(name)] = price;
      }

      return {
        currency: rawPricing.currency.trim().toUpperCase(),
        models,
      };
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return DEFAULT_USAGE_PRICING;
      }

      throw error;
    }
  }

  /** 原子保存单价配置（写入前校验合法性）。 */
  save(pricing: UsagePricing): Promise<void> {
    if (!isUsagePricing(pricing)) {
      return Promise.reject(new Error("模型单价配置格式无效"));
    }

    return this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const content = `${JSON.stringify(
        {
          schemaVersion: PRICING_SCHEMA_VERSION,
          type: "usage-pricing",
          currency: pricing.currency,
          models: pricing.models,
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

function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
