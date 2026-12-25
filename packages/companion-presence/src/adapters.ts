/**
 * companion-presence 的适配器入口。
 *
 * 这些实现需要宿主提供 dataDir、端口或回调，不属于稳定的领域 API；
 * 只建议在应用装配层引用。
 */
export {
  FilePersonaStore,
  type FilePersonaStoreOptions,
} from "./adapters/persistence/file-persona-store.js";
export {
  FileProactiveSettingsStore,
  type FileProactiveSettingsStoreOptions,
} from "./adapters/persistence/file-proactive-settings-store.js";
export {
  FileProactiveActivityStore,
  type FileProactiveActivityStoreOptions,
} from "./adapters/persistence/file-proactive-activity-store.js";
export {
  CallbackProactiveChannel,
  type CallbackProactiveChannelOptions,
} from "./adapters/delivery/callback-channel.js";
export {
  WebInboxChannel,
  type WebInboxChannelOptions,
  type WebInboxMessage,
} from "./adapters/delivery/web-inbox-channel.js";
export {
  PetBubbleChannel,
  type PetBubbleChannelOptions,
} from "./adapters/delivery/pet-bubble-channel.js";
export {
  SystemNotificationChannel,
  type SystemNotificationChannelOptions,
} from "./adapters/delivery/system-notification-channel.js";
