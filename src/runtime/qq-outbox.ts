import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

/** outbox 里的一条待推送消息。 */
export interface QqOutboxEntry {
  readonly id: string;
  readonly at: string;
  readonly text: string;
}

/** 轮询 outbox 的选项。 */
export interface QqOutboxOptions {
  /** JSONL 文件路径；不存在时视为空队列。 */
  readonly filePath: string;
  /** 真正把消息发出去；抛错表示这条这轮没发成。 */
  readonly send: (text: string) => Promise<void>;
  /** 轮询间隔，默认 5 秒。 */
  readonly intervalMs?: number;
  /** 日志出口。 */
  readonly log?: (level: "warn" | "error", message: string) => void;
}

/** 已启动的 outbox 轮询器。 */
export interface RunningQqOutbox {
  stop(): void;
}

const SENT_SUFFIX = ".sent";

/**
 * 轮询 QQ outbox，把 butler 写进来的消息推给绑定人。
 *
 * 设计成一个文件队列而不是端口：日报是凌晨生成的，那时 Kotana 可能没在跑；
 * 消息先落盘，Kotana 起来后按 id 补发，进程重启也不会重复推送。
 */
export function startQqOutbox(options: QqOutboxOptions): RunningQqOutbox {
  const intervalMs = options.intervalMs ?? 5_000;
  const sentPath = `${options.filePath}${SENT_SUFFIX}`;
  const sent = new Set<string>();
  let loaded = false;
  let stopped = false;
  let running: Promise<void> | null = null;

  const loadSent = async (): Promise<void> => {
    if (loaded) {
      return;
    }

    loaded = true;

    try {
      const content = await readFile(sentPath, "utf8");

      for (const line of content.split("\n")) {
        const id = line.trim();

        if (id) {
          sent.add(id);
        }
      }
    } catch {
      // 没有 .sent 文件就是还没推过任何消息。
    }
  };

  const tick = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    await loadSent();

    let entries: QqOutboxEntry[];

    try {
      entries = await readOutbox(options.filePath);
    } catch (error) {
      options.log?.("warn", `读取 QQ outbox 失败：${formatError(error)}`);
      return;
    }

    for (const entry of entries) {
      if (stopped || sent.has(entry.id)) {
        continue;
      }

      try {
        await options.send(entry.text);
      } catch (error) {
        options.log?.("warn", `QQ 推送失败，等下一轮重试：${formatError(error)}`);
        return;
      }

      sent.add(entry.id);

      try {
        await mkdir(dirname(sentPath), { recursive: true });
        await appendFile(sentPath, `${entry.id}\n`, "utf8");
      } catch (error) {
        options.log?.("warn", `记录已推送 id 失败：${formatError(error)}`);
      }
    }
  };

  const schedule = (): void => {
    if (stopped) {
      return;
    }

    running = tick()
      .catch((error: unknown) => {
        options.log?.("error", `QQ outbox 轮询异常：${formatError(error)}`);
      })
      .finally(() => {
        running = null;

        if (!stopped) {
          setTimeout(schedule, intervalMs).unref();
        }
      });
  };

  schedule();

  return {
    stop(): void {
      stopped = true;
      void running;
    },
  };
}

/** 读取并解析 outbox；坏行直接跳过，不让一条脏数据卡住整个队列。 */
export async function readOutbox(filePath: string): Promise<QqOutboxEntry[]> {
  let content: string;

  try {
    content = await readFile(filePath, "utf8");
  } catch {
    return [];
  }

  const entries: QqOutboxEntry[] = [];

  for (const line of content.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    try {
      const parsed = JSON.parse(trimmed) as Partial<QqOutboxEntry>;

      if (
        typeof parsed.id === "string" &&
        typeof parsed.text === "string" &&
        parsed.text.length > 0
      ) {
        entries.push({
          id: parsed.id,
          at: typeof parsed.at === "string" ? parsed.at : "",
          text: parsed.text,
        });
      }
    } catch {
      // 写到一半的行或手工改坏的行，跳过。
    }
  }

  return entries;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
