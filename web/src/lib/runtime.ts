import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { KotanaClient } from "../../../src/sdk/client.js";
import {
  TauriKotanaTransport,
  type TauriInvoke,
  type TauriListen,
  type TauriRuntimeMetadata,
} from "../../../src/sdk/tauri-transport.js";

/** 前端与 Rust 桌面边界之间的最小连接面。 */
export interface RuntimeBridge {
  /** 通过 IPC 访问 Runtime 的 SDK 客户端。 */
  readonly client: KotanaClient;
  /** 读取 Provider 的脱敏视图。 */
  hydrate(): Promise<TauriRuntimeMetadata>;
  /** 订阅「Runtime 后端已自动重启」，返回取消订阅函数。 */
  onRuntimeRestarted(handler: () => void): Promise<() => void>;
  /** 订阅「Runtime 后端连续重启失败」，返回取消订阅函数。 */
  onRuntimeFailed(handler: (message: string) => void): Promise<() => void>;
}

/**
 * 创建基于 Tauri IPC 的 Runtime 连接。
 *
 * 页面里不启动 Node Runtime，也不直接读文件：所有请求都编码成 JSON
 * 交给 Rust，再由 Rust 转给独立的 Node 进程。
 */
export function createRuntimeBridge(): RuntimeBridge {
  const invoke: TauriInvoke = (command, args) =>
    tauriInvoke(command, args as Record<string, unknown> | undefined);

  const listen: TauriListen = (event, handler) =>
    tauriListen(event, handler) as Promise<() => void>;

  const transport = new TauriKotanaTransport({ invoke, listen });

  return {
    client: new KotanaClient(transport),
    hydrate: () => transport.hydrate(),
    onRuntimeRestarted: async (handler) =>
      tauriListen("kotana://runtime-restarted", () => {
        handler();
      }),
    onRuntimeFailed: async (handler) =>
      tauriListen<string>("kotana://runtime-failed", ({ payload }) => {
        handler(payload);
      }),
  };
}
