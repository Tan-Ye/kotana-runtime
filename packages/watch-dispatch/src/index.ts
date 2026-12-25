/**
 * watch-dispatch 的公开库入口。
 *
 * 只导出领域模型、端口与应用服务；文件系统与本地存储适配器放在
 * `watch-dispatch/adapters`，由宿主装配时使用。
 */
export {
  WatchDispatchError,
  type WatchDispatchErrorCode,
} from "./domain/errors.js";
export {
  DEFAULT_WATCH_PATTERN,
  DEFAULT_WATCH_SETTINGS,
  MAX_WATCH_RULES,
  WATCH_TEMPLATE_TOKENS,
  matchesWatchPattern,
  renderWatchPrompt,
  updateWatchSettings,
  validateWatchRule,
  validateWatchSettings,
  type UpdateWatchSettingsInput,
  type WatchRule,
  type WatchRuleInput,
  type WatchSettings,
  type WatchTemplateContext,
} from "./domain/watch.js";
export {
  formatWatchNotification,
  isNotifiableWatchStatus,
  isWatchTriggerRecord,
  isWatchTriggerStatus,
  type WatchTriggerRecord,
  type WatchTriggerStatus,
} from "./domain/watch-record.js";
export type { WatchSettingsStore } from "./ports/watch-settings-store.js";
export type { WatchRecordStore } from "./ports/watch-record-store.js";
export type {
  WatchState,
  WatchStateStore,
} from "./ports/watch-state-store.js";
export {
  EMPTY_WATCH_STATE,
} from "./ports/watch-state-store.js";
export type {
  WatchDirectoryEntry,
  WatchFileSystem,
} from "./ports/watch-file-system.js";
export type {
  WatchDispatchInput,
  WatchDispatcher,
  WatchDispatchResult,
  WatchDispatchStatus,
  WatchNotifier,
} from "./ports/watch-dispatcher.js";
export type { WriteQueue } from "./ports/write-queue.js";
export {
  WatchService,
  type WatchServiceOptions,
  type WatchStatus,
} from "./application/watch-service.js";
