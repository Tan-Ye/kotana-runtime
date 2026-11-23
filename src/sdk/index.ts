/** SDK 公共入口。 */
export { KotanaClient } from "./client.js";
export {
  LocalKotanaClient,
  createLocalKotanaClient,
  mergeProviderSettings,
} from "./local-client.js";
export {
  LocalKotanaTransport,
  createRuntimeFacade,
} from "./local-transport.js";
export {
  KotanaSdkError,
  KotanaCancellationError,
  isKotanaCancellationError,
  normalizeSdkError,
} from "./errors.js";
export {
  getChatEventText,
  type ChatCompletedEvent,
  type ChatInput,
  type ChatResult,
  type ChatRunHandle,
  type ChatStreamEvent,
  type ChatTextDeltaEvent,
  type ChatToolCompletedEvent,
  type ChatToolStartedEvent,
  type KotanaTransport,
  type ProviderSettingsInput,
  type SdkMessage,
  type SdkMessageInput,
} from "./types.js";

export type { ProviderConfigView, SkillView, ToolView } from "../application/runtime-facade.js";

/** 导出 Tauri IPC Transport 类型；SDK 不直接依赖 Tauri 包。 */
export {
  TauriKotanaTransport,
  type TauriChatEventPayload,
  type TauriInvoke,
  type TauriListen,
  type TauriRuntimeMetadata,
  type TauriTransportOptions,
  type TauriUnlisten,
} from "./tauri-transport.js";
