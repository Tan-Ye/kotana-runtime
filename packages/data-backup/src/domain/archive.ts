import { createHash } from "node:crypto";
import { isAllowedBackupPath } from "./entries.js";

/** 归档格式标识；读取时用它识别是不是 Kotana 备份。 */
export const BACKUP_FORMAT = "kotana-backup";

/** 普通归档自身结构版本；加密归档使用独立的容器版本。 */
export const ARCHIVE_SCHEMA_VERSION = 1;

/** 当前 Kotana 数据版本；写入归档时记录，恢复时校验兼容性。 */
export const KOTANA_DATA_SCHEMA_VERSION = 1;

/** 可读取的最旧归档版本；更旧的归档需要先升级再恢复。 */
export const MIN_SUPPORTED_ARCHIVE_SCHEMA_VERSION = 1;

/** 可读取的最旧数据版本。 */
export const MIN_SUPPORTED_DATA_SCHEMA_VERSION = 1;

/** 可读取的最新数据版本；比它新说明归档来自更高版本的 Kotana。 */
export const MAX_SUPPORTED_DATA_SCHEMA_VERSION = 1;

/** 归档内文件内容的编码方式；固定 base64，避免文本编码差异。 */
export type BackupEntryEncoding = "base64";

/** 一条文件清单记录。 */
export interface BackupArchiveFile {
  /** 相对数据目录的 POSIX 路径。 */
  readonly path: string;
  /** 原始字节数。 */
  readonly size: number;
  /** 原始字节的 SHA-256。 */
  readonly sha256: string;
}

/** 一条文件内容记录。 */
export interface BackupArchiveEntry {
  /** 相对数据目录的 POSIX 路径。 */
  readonly path: string;
  readonly encoding: BackupEntryEncoding;
  /** base64 编码的原始字节。 */
  readonly content: string;
}

/** 被排除或被跳过的数据项。 */
export interface BackupExclusion {
  /** 相对数据目录的路径。 */
  readonly path: string;
  /** 可读原因；恢复后在摘要里原样展示。 */
  readonly reason: string;
}

/** 单个归档文件的完整结构（明文）。 */
export interface BackupArchive {
  readonly format: typeof BACKUP_FORMAT;
  readonly schemaVersion: number;
  /**
   * 是否加密。
   *
   * 新版明文归档显式写 `false`；旧归档可能没有该字段，按未加密处理。
   * 加密归档不会走到这里，内容由 `EncryptedBackupArchive` 承载。
   */
  readonly encrypted?: boolean;
  readonly dataSchemaVersion: number;
  readonly appVersion: string;
  readonly createdAt: string;
  readonly files: readonly BackupArchiveFile[];
  readonly entries: readonly BackupArchiveEntry[];
  readonly excluded: readonly BackupExclusion[];
  readonly skipped: readonly BackupExclusion[];
  /** 文件清单的整体校验和；不包含内容本身。 */
  readonly checksum: string;
}

/** 备份与恢复的可读错误码。 */
export type BackupErrorCode =
  | "invalid-format"
  | "unsupported-version"
  | "checksum-mismatch"
  | "missing-content"
  | "conflict"
  | "confirmation-required"
  | "invalid-path"
  | "password-required"
  | "decryption-failed";

/** 带错误码的备份错误；调用方可以据此决定展示方式。 */
export class BackupError extends Error {
  /** 稳定错误码。 */
  readonly code: BackupErrorCode;

  /** 创建一条备份错误。 */
  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

/** 计算原始字节或文本的 SHA-256 十六进制摘要。 */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * 计算归档整体校验和。
 *
 * 只对「路径 + 单文件 SHA-256」排序后拼接再做一次 SHA-256，
 * 因此重排清单不会改变结果，而任何内容或路径变化都会导致校验失败。
 */
export function computeArchiveChecksum(
  files: readonly BackupArchiveFile[],
): string {
  const lines = [...files]
    .sort((left, right) => comparePathCodeUnits(left.path, right.path))
    .map((file) => `${file.path}:${file.sha256}\n`)
    .join("");
  return sha256Hex(lines);
}

/** 确定性码点排序，避免跨平台/跨 Locale 产生不同校验和。 */
export function comparePathCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 判断一个未知值是否具备归档的基本结构。 */
export function isBackupArchive(value: unknown): value is BackupArchive {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    record["format"] === BACKUP_FORMAT &&
    (record["encrypted"] === undefined || record["encrypted"] === false) &&
    typeof record["schemaVersion"] === "number" &&
    Number.isInteger(record["schemaVersion"]) &&
    typeof record["dataSchemaVersion"] === "number" &&
    Number.isInteger(record["dataSchemaVersion"]) &&
    typeof record["appVersion"] === "string" &&
    typeof record["createdAt"] === "string" &&
    typeof record["checksum"] === "string" &&
    Array.isArray(record["files"]) &&
    Array.isArray(record["entries"]) &&
    Array.isArray(record["excluded"]) &&
    Array.isArray(record["skipped"]) &&
    record["files"].every(isArchiveFile) &&
    record["entries"].every(isArchiveEntry) &&
    record["excluded"].every(isExclusion) &&
    record["skipped"].every(isExclusion)
  );
}

/** 判断一条排除 / 跳过记录是否完整。 */
function isExclusion(value: unknown): value is BackupExclusion {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["path"] === "string" &&
    typeof record["reason"] === "string"
  );
}

/** 判断一条文件清单记录是否完整。 */
function isArchiveFile(value: unknown): value is BackupArchiveFile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["path"] === "string" &&
    typeof record["size"] === "number" &&
    Number.isInteger(record["size"]) &&
    record["size"] >= 0 &&
    typeof record["sha256"] === "string"
  );
}

/** 判断一条内容记录是否完整。 */
function isArchiveEntry(value: unknown): value is BackupArchiveEntry {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["path"] === "string" &&
    record["encoding"] === "base64" &&
    typeof record["content"] === "string"
  );
}

/** 校验归档格式、结构版本与数据版本；不检查内容校验和。 */
export function assertArchiveCompatible(archive: BackupArchive): void {
  if (archive.format !== BACKUP_FORMAT) {
    throw new BackupError(
      "invalid-format",
      `这不是 Kotana 备份归档：format 为 ${String(archive.format)}，预期 ${BACKUP_FORMAT}。`,
    );
  }

  if (archive.encrypted === true) {
    throw new BackupError(
      "invalid-format",
      "这是加密归档，必须先解密再校验。",
    );
  }

  if (
    !Number.isInteger(archive.schemaVersion) ||
    archive.schemaVersion < MIN_SUPPORTED_ARCHIVE_SCHEMA_VERSION
  ) {
    throw new BackupError(
      "unsupported-version",
      `归档结构版本 ${archive.schemaVersion} 过旧，当前至少支持 ${MIN_SUPPORTED_ARCHIVE_SCHEMA_VERSION}。`,
    );
  }

  if (archive.schemaVersion > ARCHIVE_SCHEMA_VERSION) {
    throw new BackupError(
      "unsupported-version",
      `归档结构版本 ${archive.schemaVersion} 高于当前支持的 ${ARCHIVE_SCHEMA_VERSION}，请先升级 Kotana。`,
    );
  }

  if (
    !Number.isInteger(archive.dataSchemaVersion) ||
    archive.dataSchemaVersion < MIN_SUPPORTED_DATA_SCHEMA_VERSION ||
    archive.dataSchemaVersion > MAX_SUPPORTED_DATA_SCHEMA_VERSION
  ) {
    throw new BackupError(
      "unsupported-version",
      `归档数据版本 ${archive.dataSchemaVersion} 与当前 Kotana（支持 ${MIN_SUPPORTED_DATA_SCHEMA_VERSION}-${MAX_SUPPORTED_DATA_SCHEMA_VERSION}）不兼容。`,
    );
  }
}

/**
 * 校验归档完整性。
 *
 * 逐项检查清单与内容是否一一对应，重新计算单文件 SHA-256 与整体校验和。
 * 任何缺失、重复、内容被修改或校验和不匹配都会拒绝，绝不带着疑问恢复。
 */
export function assertArchiveIntegrity(archive: BackupArchive): void {
  const filePaths = new Set<string>();
  const lowerFilePaths = new Set<string>();
  const entryMap = new Map<string, BackupArchiveEntry>();

  for (const file of archive.files) {
    assertRelativeArchivePath(file.path);
    const lower = file.path.toLowerCase();
    if (filePaths.has(file.path) || lowerFilePaths.has(lower)) {
      throw new BackupError(
        "checksum-mismatch",
        `归档清单包含重复或大小写冲突文件：${file.path}`,
      );
    }
    filePaths.add(file.path);
    lowerFilePaths.add(lower);
  }

  for (const entry of archive.entries) {
    assertRelativeArchivePath(entry.path);
    if (!isAllowedBackupPath(entry.path)) {
      throw new BackupError(
        "invalid-path",
        `归档包含不允许恢复的受限路径：${entry.path}`,
      );
    }
    if (entryMap.has(entry.path)) {
      throw new BackupError(
        "checksum-mismatch",
        `归档内容包含重复文件：${entry.path}`,
      );
    }
    entryMap.set(entry.path, entry);
  }

  for (const file of archive.files) {
    const entry = entryMap.get(file.path);

    if (entry === undefined) {
      throw new BackupError(
        "missing-content",
        `归档缺少文件内容：${file.path}`,
      );
    }

    if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(entry.content)) {
      throw new BackupError(
        "checksum-mismatch",
        `文件内容不是合法的 base64 编码：${file.path}`,
      );
    }

    const content = Buffer.from(entry.content, "base64");

    if (content.byteLength !== file.size) {
      throw new BackupError(
        "checksum-mismatch",
        `文件大小与清单不一致：${file.path}（清单 ${file.size} 字节，实际 ${content.byteLength} 字节）。`,
      );
    }

    if (sha256Hex(content) !== file.sha256) {
      throw new BackupError(
        "checksum-mismatch",
        `文件校验和不匹配：${file.path}`,
      );
    }
  }

  for (const entry of archive.entries) {
    if (!filePaths.has(entry.path)) {
      throw new BackupError(
        "checksum-mismatch",
        `归档内容不在清单中：${entry.path}`,
      );
    }
  }

  const expected = computeArchiveChecksum(archive.files);

  if (expected !== archive.checksum) {
    throw new BackupError(
      "checksum-mismatch",
      "归档整体校验和不匹配，文件可能损坏或被修改。",
    );
  }
}

/** 一次性校验兼容性与完整性。 */
export function assertArchiveValid(archive: BackupArchive): void {
  assertArchiveCompatible(archive);
  assertArchiveIntegrity(archive);
}

/**
 * 校验归档内路径不会逃出数据目录。
 *
 * 归档来自外部文件，必须在写入前拦住绝对路径、`..` 与反斜杠，
 * 避免恢复时写到数据目录之外。
 */
export function assertRelativeArchivePath(relativePath: string): void {
  if (
    relativePath.trim() === "" ||
    relativePath.includes("\0") ||
    relativePath.includes("\\") ||
    relativePath.startsWith("/") ||
    relativePath.endsWith("/") ||
    /^[A-Za-z]:/u.test(relativePath)
  ) {
    throw new BackupError(
      "invalid-path",
      `归档包含不安全的相对路径：${relativePath}`,
    );
  }

  const segments = relativePath.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new BackupError(
      "invalid-path",
      `归档包含不安全的相对路径：${relativePath}`,
    );
  }
}
