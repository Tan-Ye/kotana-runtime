/**
 * data-backup 稳定入口。
 *
 * 只导出领域模型、端口与用例；文件系统适配器在 `data-backup/adapters`，
 * 由宿主装配层显式引入。导入本入口没有副作用。
 */
export {
  BACKUP_FORMAT,
  ARCHIVE_SCHEMA_VERSION,
  KOTANA_DATA_SCHEMA_VERSION,
  MIN_SUPPORTED_ARCHIVE_SCHEMA_VERSION,
  MIN_SUPPORTED_DATA_SCHEMA_VERSION,
  MAX_SUPPORTED_DATA_SCHEMA_VERSION,
  BackupError,
  sha256Hex,
  computeArchiveChecksum,
  isBackupArchive,
  assertArchiveCompatible,
  assertArchiveIntegrity,
  assertArchiveValid,
  assertRelativeArchivePath,
} from "./domain/archive.js";
export type {
  BackupArchive,
  BackupArchiveEntry,
  BackupArchiveFile,
  BackupEntryEncoding,
  BackupErrorCode,
  BackupExclusion,
} from "./domain/archive.js";
export {
  DATA_ENTRIES,
  BACKUP_ENTRIES,
  BACKUP_SKIPPED_ENTRIES,
  CLEAR_ENTRIES,
  isAllowedBackupPath,
  isCredentialPath,
} from "./domain/entries.js";
export {
  ENCRYPTED_ARCHIVE_SCHEMA_VERSION,
  ENCRYPTION_ALGORITHM,
  ENCRYPTION_KDF,
  DEFAULT_SCRYPT_PARAMS,
  SALT_BYTES,
  IV_BYTES,
  AUTH_TAG_BYTES,
  isEncryptedBackupArchive,
  encryptArchive,
  decryptArchive,
} from "./domain/encryption.js";
export type {
  BackupEncryptionHeader,
  BackupScryptParams,
  EncryptedBackupArchive,
} from "./domain/encryption.js";
export type {
  DataEntryDefinition,
  DataEntryKind,
} from "./domain/entries.js";
export type {
  ArchiveStore,
  StoredBackupArchive,
} from "./ports/archive-store.js";
export type {
  DataDirectory,
  DataFileEntry,
} from "./ports/data-directory.js";
export { BackupService, DELETE_CONFIRMATION } from "./application/backup-service.js";
export type {
  BackupConflict,
  BackupInspection,
  BackupManifest,
  BackupResult,
  BackupServiceOptions,
  ClearEntryPreview,
  ClearPreview,
  ClearResult,
  RestoreResult,
  RestoreStrategy,
} from "./application/backup-service.js";
