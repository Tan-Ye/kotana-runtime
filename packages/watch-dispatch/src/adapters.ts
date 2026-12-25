/**
 * watch-dispatch 的适配器入口。
 *
 * 这些实现需要宿主提供 dataDir 或文件系统，不属于稳定的领域 API；
 * 只建议在应用装配层引用。
 */
export {
  FileWatchSettingsStore,
  type FileWatchSettingsStoreOptions,
} from "./adapters/persistence/file-watch-settings-store.js";
export {
  FileWatchRecordStore,
  type FileWatchRecordStoreOptions,
} from "./adapters/persistence/file-watch-record-store.js";
export {
  FileWatchStateStore,
  type FileWatchStateStoreOptions,
} from "./adapters/persistence/file-watch-state-store.js";
export {
  NodeWatchFileSystem,
} from "./adapters/file-system/node-watch-file-system.js";
