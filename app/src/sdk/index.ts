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
  type KotanaTransport,
  type ProviderSettingsInput,
  type SdkMessage,
  type SdkMessageInput,
} from "./types.js";

export type { ProviderConfigView } from "../application/runtime-facade.js";
