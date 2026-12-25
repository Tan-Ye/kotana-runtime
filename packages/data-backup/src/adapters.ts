/**
 * data-backup 适配器入口。
 *
 * 仅供宿主装配层使用，不属于稳定领域 API；业务代码应从 `data-backup` 引入。
 */
export { FileArchiveStore } from "./adapters/file-archive-store.js";
export { FileDataDirectory } from "./adapters/file-data-directory.js";
