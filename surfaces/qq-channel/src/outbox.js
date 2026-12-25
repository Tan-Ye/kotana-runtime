import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * outbox 里的一条待推送消息。
 *
 * @typedef {object} QqOutboxEntry
 * @property {string} id
 * @property {string} at
 * @property {string} text
 *
 * @typedef {object} QqOutboxOptions
 * @property {string} filePath JSONL 文件路径；不存在时视为空队列。
 * @property {(text: string) => Promise<void>} send 真正把消息发出去；抛错表示这条这轮没发成。
 * @property {number} [intervalMs] 轮询间隔，默认 5 秒。
 * @property {(level: "warn" | "error", message: string) => void} [log] 日志出口。
 */

const SENT_SUFFIX = ".sent";

/**
 * 轮询 QQ outbox，把别处写进来的消息推给绑定人。
 *
 * 设计成一个文件队列而不是端口：日报是凌晨生成的，那时 Kotana 可能没在跑；
 * 消息先落盘，Kotana 起来后按 id 补发，进程重启也不会重复推送。
 *
 * @param {QqOutboxOptions} options
 * @returns {{ stop: () => void }}
 */
export function startQqOutbox(options) {
  const intervalMs = options.intervalMs ?? 5_000;
  const sentPath = `${options.filePath}${SENT_SUFFIX}`;
  const sent = new Set();
  let loaded = false;
  let stopped = false;
  let running = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;

  const loadSent = async () => {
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

  const tick = async () => {
    if (stopped) {
      return;
    }

    await loadSent();

    /** @type {QqOutboxEntry[]} */
    let entries;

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

  const schedule = () => {
    if (stopped) {
      return;
    }

    running = tick()
      .catch((error) => {
        options.log?.("error", `QQ outbox 轮询异常：${formatError(error)}`);
      })
      .finally(() => {
        running = null;

        if (!stopped) {
          timer = setTimeout(schedule, intervalMs);
          timer.unref();
        }
      });
  };

  schedule();

  return {
    stop() {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      void running;
    },
  };
}

/**
 * 读取并解析 outbox；坏行直接跳过，不让一条脏数据卡住整个队列。
 *
 * @param {string} filePath
 * @returns {Promise<QqOutboxEntry[]>}
 */
export async function readOutbox(filePath) {
  let content;

  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      /** @type {{ code?: unknown }} */ (error).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }

  /** @type {QqOutboxEntry[]} */
  const entries = [];

  for (const line of content.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    try {
      const parsed = JSON.parse(trimmed);

      if (
        typeof parsed === "object" &&
        parsed !== null &&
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

function formatError(error) {
  return error instanceof Error ? error.message : String(error);
}
