import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { startQrConnect } from "@tencent-connect/qqbot-connector";
import { QqBotChannel } from "./qqbot-channel.js";
import {
  deleteQqCredentials,
  readQqCredentials,
  writeQqCredentials,
} from "./credentials.js";
import { startQqOutbox } from "./outbox.js";

/** stdio 协议版本；Kotana 端启动时会校验。 */
export const PROTOCOL_VERSION = 1;

/**
 * stdio JSONL 服务。
 *
 * 协议：
 * - Kotana → 工具：`{ id, method, params? }`
 * - 工具 → Kotana：`{ id, ok: true, result }` / `{ id, ok: false, error }`
 * - 工具主动事件：`{ event: "ready" | "connection" | "inbound" | "qr" | "qr-expired" | "log", ... }`
 *
 * stdout 只允许协议行；日志与二维码一律走事件，避免污染 JSONL。
 *
 * @param {object} options
 * @param {string} options.dataDir 本地数据目录（绝对路径）；工具只写这里。
 * @param {string} [options.outboxPath] 主动推送队列文件；必须在 dataDir 内。
 * @param {NodeJS.ReadableStream} [options.input]
 * @param {NodeJS.WritableStream} [options.output]
 * @param {(level: "warn" | "error", message: string) => void} [options.log]
 * @param {(options: object) => QqChannelLike} [options.createChannel]
 */
export async function runServer(options) {
  const {
    dataDir,
    outboxPath,
    input = process.stdin,
    output = process.stdout,
    log = writeStderr,
    createChannel = createDefaultChannel,
  } = options;

  if (!path.isAbsolute(dataDir)) {
    throw new Error(`data-dir 必须是绝对路径：${dataDir}`);
  }

  const outboxFile = outboxPath === undefined ? undefined : path.resolve(outboxPath);

  if (outboxFile !== undefined && !isInside(dataDir, outboxFile)) {
    throw new Error(`outbox 必须位于 data-dir 内：${outboxFile}`);
  }

  await mkdir(dataDir, { recursive: true });

  /** @type {import("./credentials.js").QqCredentials | null} */
  let credentials = await readQqCredentials(dataDir);
  /** @type {QqChannelLike | null} */
  let channel = null;
  /** @type {{ stop: () => void } | null} */
  let outbox = null;
  /** @type {(() => void) | null} */
  let bindAbort = null;
  /** @type {Promise<object> | null} */
  let bindPending = null;
  let shuttingDown = false;

  const send = (value) => {
    output.write(`${JSON.stringify(value)}\n`);
  };
  const sendEvent = (event, payload = {}) => send({ event, ...payload });

  const respond = (id, result = {}) => {
    send({ id, ok: true, result });
  };

  const fail = (id, error) => {
    send({ id, ok: false, error: messageOf(error) });
  };

  /** 建立渠道实例；只在已绑定时调用。 */
  const ensureChannel = () => {
    if (channel !== null) {
      return channel;
    }

    if (credentials === null) {
      throw new Error("QQ 未绑定，先执行 /qq bind 扫码");
    }

    channel = createChannel({
      appId: credentials.appId,
      appSecret: credentials.appSecret,
      ...(credentials.allowOpenid === undefined
        ? {}
        : { allowOpenid: credentials.allowOpenid }),
      log: (level, message, meta) =>
        sendEvent("log", {
          level,
          message,
          ...(meta === undefined ? {} : { meta }),
        }),
      onStateChange: (status) => {
        sendEvent("connection", {
          state: status.state,
          ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
        });
        syncOutbox();
      },
    });
    channel.onMessage((message) => sendEvent("inbound", { message }));
    return channel;
  };

  /** 连接建立后才消费 outbox；断线立即停，避免队列被死连接占住。 */
  function syncOutbox() {
    const connected = channel?.status().state === "connected";

    if (!connected) {
      outbox?.stop();
      outbox = null;
      return;
    }

    if (outbox !== null || outboxFile === undefined) {
      return;
    }

    outbox = startQqOutbox({
      filePath: outboxFile,
      send: (text) => {
        if (channel === null) {
          throw new Error("QQ 通道未启动");
        }
        return channel.sendToOwner(text);
      },
      log: (level, message) => sendEvent("log", { level, message }),
    });
  }

  const stopChannel = async () => {
    const current = channel;
    channel = null;

    if (current !== null) {
      await current.stop();
    }

    outbox?.stop();
    outbox = null;
  };

  const statusResult = () => ({
    protocolVersion: PROTOCOL_VERSION,
    bound: credentials !== null,
    ...(credentials === null ? {} : { appId: credentials.appId }),
    ...(credentials?.allowOpenid === undefined
      ? {}
      : { allowOpenid: credentials.allowOpenid }),
    state: channel?.status().state ?? "idle",
    ...(channel?.status().lastError === undefined
      ? {}
      : { lastError: channel.status().lastError }),
  });

  const doBind = async () => {
    const results = await new Promise((resolve, reject) => {
      bindAbort = startQrConnect(
        {
          onQrDisplayed: (url) => sendEvent("qr", { url }),
          onQrExpired: () => sendEvent("qr-expired"),
          onSuccess: resolve,
          onFailure: reject,
        },
        { source: "kotana", displayQrCodeToConsole: false },
      );
    });

    const first = results[0];

    if (!first) {
      throw new Error("扫码结果为空，请重试");
    }

    await writeQqCredentials(dataDir, {
      appId: first.appId,
      appSecret: first.appSecret,
      ...(first.userOpenid === undefined ? {} : { allowOpenid: first.userOpenid }),
    });
    credentials = await readQqCredentials(dataDir);

    await stopChannel();
    const target = ensureChannel();
    let state = "idle";
    let lastError;

    try {
      await target.start();
      state = target.status().state;
    } catch (error) {
      state = "failed";
      lastError = messageOf(error);
    }

    return {
      appId: credentials?.appId,
      ...(credentials?.allowOpenid === undefined
        ? {}
        : { allowOpenid: credentials.allowOpenid }),
      state,
      ...(lastError === undefined ? {} : { lastError }),
    };
  };

  const handlers = {
    status() {
      return statusResult();
    },

    async start() {
      const target = ensureChannel();
      await target.start();
      return { state: target.status().state };
    },

    async stop() {
      await stopChannel();
      return { state: "idle" };
    },

    async send(params) {
      if (channel === null) {
        throw new Error("QQ 通道未启动");
      }

      await channel.send(params);
      return {};
    },

    async sendOwner(params) {
      const target = ensureChannel();

      if (target.status().state !== "connected") {
        await target.start();
      }

      await target.sendToOwner(params.text);
      return {};
    },

    async bind() {
      if (bindPending !== null) {
        throw new Error("已有扫码绑定正在进行");
      }

      bindPending = doBind().finally(() => {
        bindPending = null;
        bindAbort = null;
      });

      return bindPending;
    },

    async off() {
      bindAbort?.();
      await stopChannel();
      const deleted = await deleteQqCredentials(dataDir);
      credentials = null;
      return { deleted };
    },

    async shutdown() {
      shuttingDown = true;
      bindAbort?.();
      await stopChannel();
      return {};
    },
  };

  sendEvent("ready", {
    protocolVersion: PROTOCOL_VERSION,
    bound: credentials !== null,
    ...(credentials === null ? {} : { appId: credentials.appId }),
    ...(credentials?.allowOpenid === undefined
      ? {}
      : { allowOpenid: credentials.allowOpenid }),
    state: "idle",
  });

  const reader = createInterface({ input, crlfDelay: Infinity });

  for await (const line of reader) {
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    let message;

    try {
      message = JSON.parse(trimmed);
    } catch {
      log("warn", "忽略无法解析的协议行");
      continue;
    }

    if (
      typeof message !== "object" ||
      message === null ||
      typeof message.id !== "string" ||
      typeof message.method !== "string"
    ) {
      log("warn", "忽略缺少 id/method 的协议行");
      continue;
    }

    const handler = handlers[message.method];

    if (handler === undefined) {
      fail(message.id, new Error(`未知方法：${message.method}`));
      continue;
    }

    try {
      const result = await handler(message.params ?? {});
      respond(message.id, result);

      if (shuttingDown) {
        reader.close();
      }
    } catch (error) {
      fail(message.id, error);
    }
  }

  bindAbort?.();
  await stopChannel();
}

/**
 * 默认渠道工厂。
 *
 * @param {object} options
 * @returns {QqChannelLike}
 */
function createDefaultChannel(options) {
  return new QqBotChannel(options);
}

function isInside(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  const rootWithSep = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`;

  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(rootWithSep);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function writeStderr(level, message) {
  process.stderr.write(`[qq-channel] ${level}: ${message}\n`);
}

/**
 * 渠道最小接口（便于测试注入）。
 *
 * @typedef {object} QqChannelLike
 * @property {(handler: (message: object) => void | Promise<void>) => void} onMessage
 * @property {() => { state: string, lastError?: string }} status
 * @property {() => Promise<void>} start
 * @property {() => Promise<void>} stop
 * @property {(message: object) => Promise<void>} send
 * @property {(text: string) => Promise<void>} sendToOwner
 */
