import { scan as scanSoftware } from "./scan.ts";
import type { ScanOptions, SoftwareScanResult } from "./scan.ts";

export type {
  ScanOptions,
  SoftwareConnectionInfo,
  SoftwareScanItem,
  SoftwareScanResult,
  VersionRunner,
  WindowsAppReader,
  WindowsAppRecord,
} from "./scan.ts";
export type { SoftwareDefinition, SoftwareKind } from "./catalog.ts";

/**
 * 可调用软件检测的库 API。
 *
 * 调用方通过 `new SoftwareScanner()` 创建实例后调用 `scan()`；进程入口在
 * `./entry`（src/main.ts），两者共享同一套实现。导入本模块不会执行扫描。
 */
export class SoftwareScanner {
  /**
   * 扫描本机可调用软件。
   *
   * @param options 目录、超时、环境与平台均可显式传入；省略时使用当前进程环境。
   * @returns 结构化扫描结果。
   */
  async scan(options: ScanOptions = {}): Promise<SoftwareScanResult> {
    return scanSoftware(options);
  }
}
