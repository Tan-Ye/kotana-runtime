/**
 * runtime-doctor 适配器入口。
 *
 * 仅供宿主装配层使用，不属于稳定领域 API；业务代码应从 `runtime-doctor` 引入。
 */
export {
  DISK_FAIL_BYTES,
  DISK_WARN_BYTES,
  FsSelfCheckProbes,
} from "./adapters/fs-self-check-probes.js";
export { FileSelfCheckStore } from "./adapters/file-self-check-store.js";
export { FileDiagnosticsIo } from "./adapters/file-diagnostics-io.js";
