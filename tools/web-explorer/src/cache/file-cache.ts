import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { WEB_EXPLORER_ERROR_CODES, WebExplorerError } from "../errors.ts";
import { SCHEMA_VERSION } from "../types.ts";
import type { NowFn } from "../types.ts";

export const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;

export interface FileCacheOptions {
  /** 显式传入的缓存目录，必须是绝对路径；构造期不做磁盘创建。 */
  readonly cacheDir: string;
  /** 默认缓存有效期（毫秒），默认 10 分钟。 */
  readonly ttlMs?: number;
  /** 可注入时钟函数，默认 Date.now。 */
  readonly now?: NowFn;
}

interface CacheEnvelope<T> {
  readonly schemaVersion: 1;
  readonly key: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly value: T;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "ENOENT"
  );
}

/** 校验 TTL 数值。 */
function validateTtlMs(ttlMs: number, fieldName: string): number {
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new WebExplorerError(
      WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
      `${fieldName} 必须是大于 0 的有限数字`,
      { details: { fieldName, value: ttlMs } },
    );
  }
  return ttlMs;
}

/**
 * 基于显式绝对目录的原子落盘缓存：
 * - 键通过 SHA-256 哈希为单层文件名，杜绝路径穿越；
 * - 写入采用同目录临时文件 + rename 原子替换；
 * - 读取遇到过期或损坏文件自动清理并视为未命中。
 */
export class FileCache {
  private readonly cacheDir: string;
  private readonly ttlMs: number;
  private readonly now: NowFn;

  constructor(options: FileCacheOptions) {
    if (
      typeof options.cacheDir !== "string" ||
      options.cacheDir.trim().length === 0 ||
      !path.isAbsolute(options.cacheDir)
    ) {
      throw new WebExplorerError(
        WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG,
        "cacheDir 必须是非空绝对路径",
        { details: { cacheDir: options.cacheDir } },
      );
    }
    const ttlMs = validateTtlMs(options.ttlMs ?? DEFAULT_CACHE_TTL_MS, "cacheTtlMs");
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new WebExplorerError(WEB_EXPLORER_ERROR_CODES.INVALID_CONFIG, "now 必须是函数");
    }

    this.cacheDir = path.normalize(options.cacheDir);
    this.ttlMs = ttlMs;
    this.now = options.now ?? Date.now;
  }

  private resolveKeyPath(key: string): { readonly hash: string; readonly filePath: string } {
    const hash = createHash("sha256").update(key).digest("hex");
    return {
      hash,
      filePath: path.join(this.cacheDir, `${hash}.json`),
    };
  }

  private async unlinkQuietly(filePath: string): Promise<void> {
    try {
      await unlink(filePath);
    } catch (error) {
      if (!isEnoent(error)) {
        // 清理失败不阻断缓存未命中路径。
      }
    }
  }

  /**
   * 读取未过期的缓存条目；不存在、过期或损坏时返回 null。
   */
  async get<T>(key: string): Promise<T | null> {
    const { filePath } = this.resolveKeyPath(key);
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (isEnoent(error)) {
        return null;
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await this.unlinkQuietly(filePath);
      return null;
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Record<string, unknown>)["schemaVersion"] !== SCHEMA_VERSION ||
      typeof (parsed as Record<string, unknown>)["expiresAt"] !== "number" ||
      !("value" in parsed)
    ) {
      await this.unlinkQuietly(filePath);
      return null;
    }

    const entry = parsed as CacheEnvelope<T>;
    if (this.now() >= entry.expiresAt) {
      await this.unlinkQuietly(filePath);
      return null;
    }
    return entry.value;
  }

  /**
   * 原子写入缓存条目，必要时延迟创建 cacheDir。
   */
  async set<T>(key: string, value: T, ttlMsOverride?: number): Promise<void> {
    const ttlMs = ttlMsOverride !== undefined ? validateTtlMs(ttlMsOverride, "ttlMs") : this.ttlMs;
    await mkdir(this.cacheDir, { recursive: true });

    const { hash, filePath } = this.resolveKeyPath(key);
    const createdAt = this.now();
    const envelope: CacheEnvelope<T> = {
      schemaVersion: SCHEMA_VERSION,
      key,
      createdAt,
      expiresAt: createdAt + ttlMs,
      value,
    };

    const tmpPath = path.join(this.cacheDir, `${hash}.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(tmpPath, JSON.stringify(envelope), "utf8");
      await rename(tmpPath, filePath);
    } catch (error) {
      await this.unlinkQuietly(tmpPath);
      throw error;
    }
  }

  /**
   * 删除指定键的缓存文件（不存在时幂等忽略）。
   */
  async delete(key: string): Promise<void> {
    const { filePath } = this.resolveKeyPath(key);
    await this.unlinkQuietly(filePath);
  }

  /**
   * 仅清理 cacheDir 下由本缓存生成的 `.json` 文件（目录不存在时幂等忽略）。
   */
  async clear(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.cacheDir);
    } catch (error) {
      if (isEnoent(error)) {
        return;
      }
      throw error;
    }
    for (const entry of entries) {
      if (entry.endsWith(".json")) {
        await this.unlinkQuietly(path.join(this.cacheDir, entry));
      }
    }
  }
}
