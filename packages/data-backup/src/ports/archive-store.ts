import type { BackupArchive } from "../domain/archive.js";
import type { EncryptedBackupArchive } from "../domain/encryption.js";

/** 归档落盘时的两种容器：明文归档或加密归档。 */
export type StoredBackupArchive = BackupArchive | EncryptedBackupArchive;

/** 归档读写端口；具体实现决定文件格式与落盘位置。 */
export interface ArchiveStore {
  /**
   * 读取并解析一个归档；不存在或无法解析时抛可读错误。
   *
   * 返回未知结构，由用例层区分明文与加密容器并完成解密校验。
   */
  read(archivePath: string): Promise<unknown>;
  /** 原子写入一个归档；调用方保证父目录可用。 */
  write(archivePath: string, archive: StoredBackupArchive): Promise<void>;
}
