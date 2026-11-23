import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { InboundLedger } from "../../ports/inbound-ledger.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import { FileWriteQueue } from "../persistence/file-write-queue.js";

/** 单个渠道最多在内存里保留多少条记录。 */
const MAX_ENTRIES_PER_CHANNEL = 5_000;

/** 文件入站台账的配置。 */
export interface FileInboundLedgerOptions {
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  dataDir?: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  writeQueue?: FileWriteQueue;
}

/**
 * 用「一个渠道一个 JSONL 文件」的方式记录入站消息。
 *
 * 追加写是热路径，只做 append；`prune` 才会重写整个文件。
 * 启动时把文件读回内存，避免每条消息都去读盘。
 */
export class FileInboundLedger implements InboundLedger {
  /** 台账目录：`<dataDir>/channels/ledger`。 */
  private readonly ledgerDir: string;

  /** 文件写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** channel → (messageId → 首次见到时间)。 */
  private readonly entries = new Map<string, Map<string, string>>();

  /** 创建台账并载入已有记录。 */
  constructor(options: FileInboundLedgerOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.ledgerDir = resolve(dataDir, "channels", "ledger");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
    this.loadFromDisk();
  }

  /** @inheritdoc */
  remember(
    channel: string,
    messageId: string,
    seenAt: string = new Date().toISOString(),
  ): Promise<boolean> {
    const bucket = this.bucketOf(channel);
    if (bucket.has(messageId)) {
      return Promise.resolve(false);
    }

    bucket.set(messageId, seenAt);
    this.trimBucket(bucket);

    return this.writeQueue.enqueue(async () => {
      await mkdir(this.ledgerDir, { recursive: true });
      const line = JSON.stringify({ channel, messageId, firstSeenAt: seenAt });
      // 用 append 语义保证顺序；文件不存在时由 writeFile 的 flag 兜底。
      const file = this.fileOf(channel);
      try {
        const existing = readFileSync(file, "utf8");
        await writeFile(file, `${existing}${line}\n`, "utf8");
      } catch {
        await writeFile(file, `${line}\n`, "utf8");
      }
      return true;
    });
  }

  /** @inheritdoc */
  has(channel: string, messageId: string): Promise<boolean> {
    return Promise.resolve(this.entries.get(channel)?.has(messageId) ?? false);
  }

  /** @inheritdoc */
  async prune(retentionMs: number, now: Date = new Date()): Promise<number> {
    const cutoff = now.getTime() - retentionMs;
    let removed = 0;

    for (const [channel, bucket] of this.entries) {
      for (const [messageId, seenAt] of [...bucket]) {
        const time = Date.parse(seenAt);
        if (Number.isNaN(time) || time < cutoff) {
          bucket.delete(messageId);
          removed += 1;
        }
      }
      await this.rewrite(channel, bucket);
    }

    return removed;
  }

  /** 台账文件的绝对路径。 */
  private fileOf(channel: string): string {
    return resolve(this.ledgerDir, `${sanitize(channel)}.jsonl`);
  }

  /** 取（必要时创建）某个渠道的内存记录。 */
  private bucketOf(channel: string): Map<string, string> {
    const existing = this.entries.get(channel);
    if (existing) return existing;
    const created = new Map<string, string>();
    this.entries.set(channel, created);
    return created;
  }

  /** 内存里的记录超过上限时，丢掉最早的一批。 */
  private trimBucket(bucket: Map<string, string>): void {
    if (bucket.size <= MAX_ENTRIES_PER_CHANNEL) return;
    const overflow = bucket.size - MAX_ENTRIES_PER_CHANNEL;
    const oldest = [...bucket.entries()]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .slice(0, overflow);
    for (const [messageId] of oldest) bucket.delete(messageId);
  }

  /** 把整本台账写回磁盘（先写临时文件再改名，避免半截文件）。 */
  private rewrite(channel: string, bucket: Map<string, string>): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.ledgerDir, { recursive: true });
      const file = this.fileOf(channel);
      const temp = `${file}.tmp`;
      const lines = [...bucket.entries()]
        .map(([messageId, firstSeenAt]) =>
          JSON.stringify({ channel, messageId, firstSeenAt }),
        )
        .join("\n");
      await writeFile(temp, lines ? `${lines}\n` : "", "utf8");
      await rename(temp, file);
    });
  }

  /** 启动时把所有渠道的台账读进内存；坏行直接跳过并提示。 */
  private loadFromDisk(): void {
    let files: string[];

    try {
      files = readdirSync(this.ledgerDir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      return;
    }

    for (const file of files) {
      const fileChannel = file.slice(0, -".jsonl".length);
      let content: string;

      try {
        content = readFileSync(resolve(this.ledgerDir, file), "utf8");
      } catch {
        continue;
      }

      for (const line of content.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const value = JSON.parse(line) as {
            channel?: unknown;
            messageId?: unknown;
            firstSeenAt?: unknown;
          };
          if (
            typeof value.messageId === "string" &&
            typeof value.firstSeenAt === "string"
          ) {
            // 渠道名以行内记录为准：文件名是转义过的，可能还原不出原名。
            const channel =
              typeof value.channel === "string" ? value.channel : fileChannel;
            this.bucketOf(channel).set(value.messageId, value.firstSeenAt);
          }
        } catch {
          // 坏行跳过：台账丢了最多重复回答一次，不值得让 Runtime 起不来。
        }
      }
    }
  }
}

/** 渠道名转成安全的文件名。 */
function sanitize(channel: string): string {
  return channel.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60) || "default";
}
