import { BackupService } from "data-backup";
import { FileArchiveStore, FileDataDirectory } from "data-backup/adapters";

/** 装配本地数据备份服务时使用的输入。 */
export interface DataManagementServiceOptions {
  /** Kotana 数据目录绝对路径。 */
  readonly dataDir: string;
  /** 写入归档的 Kotana 版本号。 */
  readonly appVersion?: string;
  /** 注入当前时间，便于测试。 */
  readonly now?: () => string;
}

/**
 * 组装备份、恢复与清除用例。
 *
 * 归档格式与校验逻辑都在 data-backup 包内；这里只把数据目录与文件适配器接上，
 * 不复制任何归档规则。
 */
export function createDataManagementService(
  options: DataManagementServiceOptions,
): BackupService {
  return new BackupService({
    dataDir: options.dataDir,
    archiveStore: new FileArchiveStore(),
    dataDirectory: new FileDataDirectory({ dataDir: options.dataDir }),
    ...(options.appVersion === undefined
      ? {}
      : { appVersion: options.appVersion }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}
