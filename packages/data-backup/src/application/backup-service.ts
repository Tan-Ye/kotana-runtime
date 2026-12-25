import path from "node:path";
import {
  ARCHIVE_SCHEMA_VERSION,
  BACKUP_FORMAT,
  BackupError,
  KOTANA_DATA_SCHEMA_VERSION,
  assertArchiveValid,
  comparePathCodeUnits,
  computeArchiveChecksum,
  isBackupArchive,
  sha256Hex,
  type BackupArchive,
  type BackupArchiveEntry,
  type BackupArchiveFile,
  type BackupErrorCode,
  type BackupExclusion,
} from "../domain/archive.js";
import {
  BACKUP_ENTRIES,
  BACKUP_SKIPPED_ENTRIES,
  CLEAR_ENTRIES,
  DATA_ENTRIES,
  isCredentialPath,
  type DataEntryDefinition,
} from "../domain/entries.js";
import {
  decryptArchive,
  encryptArchive,
  isEncryptedBackupArchive,
} from "../domain/encryption.js";
import type { ArchiveStore } from "../ports/archive-store.js";
import type { DataDirectory } from "../ports/data-directory.js";

/** 清除本地数据时必须由用户输入的确认词。 */
export const DELETE_CONFIRMATION = "DELETE";

/** 恢复冲突时的处理策略。 */
export type RestoreStrategy = "merge" | "overwrite";

/** 备份服务依赖。 */
export interface BackupServiceOptions {
  /** 数据目录绝对路径；只用于拼接默认导出位置与自动备份位置。 */
  readonly dataDir: string;
  readonly archiveStore: ArchiveStore;
  readonly dataDirectory: DataDirectory;
  /** 写入归档的 Kotana 版本号。 */
  readonly appVersion?: string;
  /** 注入当前时间，便于测试。 */
  readonly now?: () => string;
}

/** 一次备份的结果。 */
export interface BackupResult {
  readonly archivePath: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly excluded: readonly BackupExclusion[];
  readonly skipped: readonly BackupExclusion[];
  readonly createdAt: string;
  /** 是否用口令加密写入。 */
  readonly encrypted: boolean;
}

/** 归档摘要；不包含文件内容。 */
export interface BackupManifest {
  readonly format: string;
  readonly schemaVersion: number;
  readonly dataSchemaVersion: number;
  readonly appVersion: string;
  readonly createdAt: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly checksum: string;
  readonly excluded: readonly BackupExclusion[];
  readonly skipped: readonly BackupExclusion[];
  /** 归档是否加密。 */
  readonly encrypted: boolean;
}

/** 恢复冲突：归档里的条目在本地已经存在。 */
export interface BackupConflict {
  readonly path: string;
}

/** 归档检查结果；不兼容时给出可读原因而不是抛错。 */
export type BackupInspection =
  | {
      readonly compatible: true;
      readonly archivePath: string;
      /** 该归档是否加密。 */
      readonly encrypted: boolean;
      readonly manifest: BackupManifest;
      readonly conflicts: readonly BackupConflict[];
    }
  | {
      readonly compatible: false;
      readonly archivePath: string;
      readonly reason: string;
      /** 稳定的结构化错误码，便于调用方分类处理。 */
      readonly errorCode?: BackupErrorCode;
      /** 是否识别为加密归档。 */
      readonly encrypted?: boolean;
      /** 加密归档缺少口令；调用方据此提示输入。 */
      readonly passwordRequired?: boolean;
    };

/** 一次恢复的结果。 */
export interface RestoreResult {
  readonly archivePath: string;
  readonly strategy: RestoreStrategy;
  readonly restored: readonly string[];
  readonly merged: readonly string[];
  readonly skipped: readonly BackupExclusion[];
  /** 恢复前自动生成的备份；没有可保护数据时为 null。 */
  readonly autoBackupPath: string | null;
  /** 归档是否加密。 */
  readonly encrypted: boolean;
}

/** 清除预览里的一个条目。 */
export interface ClearEntryPreview {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly exists: boolean;
  readonly fileCount: number;
  readonly totalBytes: number;
}

/** 清除预览；确认前展示会删除什么、保留什么。 */
export interface ClearPreview {
  readonly entries: readonly ClearEntryPreview[];
  readonly kept: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly reason: string;
  }[];
}

/** 清除结果。 */
export interface ClearResult {
  readonly deleted: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
  }[];
  readonly kept: readonly {
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly reason: string;
  }[];
}

/** 命中凭据键的 JSON 字段；整段内容只要出现就整体排除。 */
const CREDENTIAL_JSON_PATTERN =
  /"(?:api[_-]?key|apikey|app[_-]?secret|appsecret|secret|token|access[_-]?token|refresh[_-]?token|password|authorization)"\s*:\s*"[^"]+"/iu;

/** 兜底识别 `API_KEY=xxx`、`token: xxx` 这类非 JSON 写法。 */
const CREDENTIAL_ASSIGNMENT_PATTERN =
  /\b(?:api[_-]?key|apikey|app[_-]?secret|appsecret|secret|token|access[_-]?token|refresh[_-]?token|password)\b\s*[:=]\s*["']?[A-Za-z0-9_\-.]{8,}/iu;

/** 备份、检查与恢复用例；只依赖端口，不直接读文件系统。 */
export class BackupService {
  private readonly dataDir: string;
  private readonly archiveStore: ArchiveStore;
  private readonly dataDirectory: DataDirectory;
  private readonly appVersion: string;
  private readonly now: () => string;
  private operationChain: Promise<void> = Promise.resolve();

  constructor(options: BackupServiceOptions) {
    const dataDir =
      typeof options?.dataDir === "string" ? options.dataDir.trim() : "";
    if (!dataDir || dataDir.includes("\0") || !path.isAbsolute(dataDir)) {
      throw new BackupError(
        "invalid-path",
        `BackupService 的 dataDir 必须是非空绝对路径：${String(options?.dataDir)}`,
      );
    }

    this.dataDir = path.resolve(dataDir);
    this.archiveStore = options.archiveStore;
    this.dataDirectory = options.dataDirectory;
    this.appVersion = options.appVersion ?? "unknown";
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 串行化会修改或快照数据目录的操作，避免并发竞态。 */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationChain.then(operation, operation);
    this.operationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * 创建一份迁移归档。
   *
   * 默认写到 `<dataDir>/backups/kotana-backup-<时间>.json`；只收集条目表里
   * 标记为可备份的数据，凭据路径与内容命中凭据模式的单个文件整体排除。
   * 传入 `passphrase` 时用 scrypt 派生密钥并以 AES-256-GCM 加密整体内容；
   * 口令只存在于本次调用的内存中，绝不写入归档或结果。
   */
  async createBackup(
    input: {
      readonly outputPath?: string;
      readonly passphrase?: string;
    } = {},
  ): Promise<BackupResult> {
    return this.enqueue(() => this.createBackupInternal(input));
  }

  /** 创建归档内部实现；`skipWriteIfEmpty` 供恢复前自动备份使用，避免落盘空文件。 */
  private async createBackupInternal(
    input: {
      readonly outputPath?: string;
      readonly passphrase?: string;
      readonly skipWriteIfEmpty?: boolean;
    } = {},
  ): Promise<BackupResult> {
    const createdAt = this.now();
    const outputPath =
      input.outputPath ?? this.defaultArchivePath("kotana-backup", createdAt);
    const files: BackupArchiveFile[] = [];
    const entries: BackupArchiveEntry[] = [];
    const excluded: BackupExclusion[] = [];

    const candidates = await this.dataDirectory.listFiles(
      BACKUP_ENTRIES.map((entry) => entry.path),
    );

    for (const candidate of candidates) {
      if (isCredentialPath(candidate.path)) {
        excluded.push({
          path: candidate.path,
          reason: "包含凭据的路径，整体排除。",
        });
        continue;
      }

      const content = await this.dataDirectory.readFile(candidate.path);

      if (looksLikeCredential(content)) {
        excluded.push({
          path: candidate.path,
          reason: "内容包含 API Key、Secret、Token 或密码字段，整体排除。",
        });
        continue;
      }

      files.push({
        path: candidate.path,
        size: content.byteLength,
        sha256: sha256Hex(content),
      });
      entries.push({
        path: candidate.path,
        encoding: "base64",
        content: content.toString("base64"),
      });
    }

    files.sort((left, right) => comparePathCodeUnits(left.path, right.path));
    entries.sort((left, right) => comparePathCodeUnits(left.path, right.path));

    const archive: BackupArchive = {
      format: BACKUP_FORMAT,
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      encrypted: false,
      dataSchemaVersion: KOTANA_DATA_SCHEMA_VERSION,
      appVersion: this.appVersion,
      createdAt,
      files,
      entries,
      excluded,
      skipped: skippedManifest(),
      checksum: computeArchiveChecksum(files),
    };

    const passphrase = normalizePassphrase(input.passphrase);

    if (!(input.skipWriteIfEmpty && files.length === 0)) {
      await this.archiveStore.write(
        outputPath,
        passphrase === undefined ? archive : encryptArchive(archive, passphrase),
      );
    }

    return {
      archivePath: outputPath,
      fileCount: files.length,
      totalBytes: files.reduce((total, file) => total + file.size, 0),
      excluded,
      skipped: archive.skipped,
      createdAt,
      encrypted: passphrase !== undefined,
    };
  }

  /**
   * 检查归档是否可恢复，并列出会与本地冲突的路径。
   *
   * 加密归档需要同时提供口令；缺口令时返回 `passwordRequired: true`，
   * 口令错误或认证失败同样只返回原因。校验失败不写入任何本地文件。
   */
  async inspectBackup(input: {
    readonly archivePath: string;
    readonly passphrase?: string;
  }): Promise<BackupInspection> {
    let stored: unknown;

    try {
      stored = await this.archiveStore.read(input.archivePath);
    } catch (error) {
      return {
        compatible: false,
        archivePath: input.archivePath,
        reason: describeError(error),
        ...(error instanceof BackupError ? { errorCode: error.code } : {}),
      };
    }

    const encrypted = isEncryptedBackupArchive(stored);

    if (encrypted) {
      const passphrase = normalizePassphrase(input.passphrase);

      if (passphrase === undefined) {
        return {
          compatible: false,
          archivePath: input.archivePath,
          errorCode: "password-required",
          encrypted: true,
          passwordRequired: true,
          reason: "该归档已加密，请输入口令。",
        };
      }
    }

    let archive: BackupArchive;

    try {
      archive = await this.resolveArchive(input.archivePath, input.passphrase, stored);
      assertArchiveValid(archive);
    } catch (error) {
      return {
        compatible: false,
        archivePath: input.archivePath,
        encrypted,
        reason: describeError(error),
        ...(error instanceof BackupError ? { errorCode: error.code } : {}),
      };
    }

    const conflicts = await this.findConflicts(archive);

    return {
      compatible: true,
      archivePath: input.archivePath,
      encrypted,
      manifest: toManifest(archive, encrypted),
      conflicts,
    };
  }

  /**
   * 恢复归档。
   *
   * 先解密并校验全部内容，再检查冲突；校验通过后才自动备份并写入，
   * 因此口令错误、认证失败或归档被篡改时不会产生任何本地文件。
   * 有冲突且没有指定策略时抛 `BackupError("conflict")`。
   */
  async restoreBackup(input: {
    readonly archivePath: string;
    readonly strategy?: RestoreStrategy;
    readonly passphrase?: string;
  }): Promise<RestoreResult> {
    return this.enqueue(async () => {
      const stored = await this.archiveStore.read(input.archivePath);
      const encrypted = isEncryptedBackupArchive(stored);
      const archive = await this.resolveArchive(
        input.archivePath,
        input.passphrase,
        stored,
      );
      assertArchiveValid(archive);

      const conflicts = await this.findConflicts(archive);

      if (conflicts.length > 0 && input.strategy === undefined) {
        throw new BackupError(
          "conflict",
          `恢复目标已有 ${conflicts.length} 个同名文件（例如 ${conflicts
            .slice(0, 3)
            .map((item) => item.path)
            .join("、")}）。请选择合并（merge）或覆盖（overwrite）。`,
        );
      }

      const strategy = input.strategy ?? "overwrite";
      const autoBackupPath = await this.autoBackupBeforeRestore();
      const conflictPaths = new Set(conflicts.map((item) => item.path));
      const restored: string[] = [];
      const merged: string[] = [];
      const skipped: BackupExclusion[] = [];

      try {
        for (const entry of archive.entries) {
          const content = Buffer.from(entry.content, "base64");

          if (conflictPaths.has(entry.path) && strategy === "merge") {
            if (entry.path.endsWith(".jsonl")) {
              const added = await this.appendUniqueLines(entry.path, content);

              if (added > 0) {
                merged.push(entry.path);
              } else {
                skipped.push({
                  path: entry.path,
                  reason: "合并时没有新增记录，本地文件保持不变。",
                });
              }
            } else {
              skipped.push({
                path: entry.path,
                reason: "合并模式只追加 JSONL 记录，普通文件保留本地版本。",
              });
            }

            continue;
          }

          await this.dataDirectory.writeFile(entry.path, content);
          restored.push(entry.path);
        }
      } catch (error) {
        if (autoBackupPath !== null) {
          throw new Error(
            `恢复写入中断（${describeError(error)}）；恢复前自动备份位于：${autoBackupPath}`,
            { cause: error },
          );
        }
        throw error;
      }

      return {
        archivePath: input.archivePath,
        strategy,
        restored,
        merged,
        skipped,
        autoBackupPath,
        encrypted,
      };
    });
  }

  /**
   * 预览清除范围。
   *
   * 只统计，不删除；CLI / 值班台据此在第一次确认前说明会删掉什么。
   */
  async previewClear(): Promise<ClearPreview> {
    const entries: ClearEntryPreview[] = [];

    for (const entry of CLEAR_ENTRIES) {
      const exists = await this.dataDirectory.exists(entry.path);
      const files = exists
        ? await this.dataDirectory.listFiles([entry.path])
        : [];

      entries.push({
        id: entry.id,
        label: entry.label,
        path: entry.path,
        exists,
        fileCount: files.length,
        totalBytes: files.reduce((total, file) => total + file.size, 0),
      });
    }

    return { entries, kept: keptEntries() };
  }

  /**
   * 清除本地数据。
   *
   * `confirmation` 必须精确等于 `DELETE`；这是第二次确认，第一次由入口负责。
   */
  async clearLocalData(input: {
    readonly confirmation: string;
  }): Promise<ClearResult> {
    if (input.confirmation !== DELETE_CONFIRMATION) {
      throw new BackupError(
        "confirmation-required",
        `清除本地数据需要二次确认：请输入 ${DELETE_CONFIRMATION}。`,
      );
    }

    return this.enqueue(async () => {
      const deleted: {
        readonly id: string;
        readonly label: string;
        readonly path: string;
      }[] = [];

      for (const entry of CLEAR_ENTRIES) {
        const exists = await this.dataDirectory.exists(entry.path);
        await this.dataDirectory.clear(entry.path);

        if (exists) {
          deleted.push({
            id: entry.id,
            label: entry.label,
            path: entry.path,
          });
        }
      }

      return { deleted, kept: keptEntries() };
    });
  }

  /**
   * 把落盘容器解析成明文归档。
   *
   * 加密归档必须提供口令；这里抛出的错误码会被检查结果与调用方识别，
   * 错误文案与口令无关。
   */
  private async resolveArchive(
    archivePath: string,
    passphrase: string | undefined,
    stored: unknown,
  ): Promise<BackupArchive> {
    if (isEncryptedBackupArchive(stored)) {
      const secret = normalizePassphrase(passphrase);

      if (secret === undefined) {
        throw new BackupError(
          "password-required",
          "该归档已加密，请输入口令。",
        );
      }

      return decryptArchive(stored, secret);
    }

    if (!isBackupArchive(stored)) {
      throw new BackupError(
        "invalid-format",
        `无法识别归档结构：${archivePath}`,
      );
    }

    return stored;
  }

  /** 找出归档里已经存在于本地的路径。 */
  private async findConflicts(
    archive: BackupArchive,
  ): Promise<readonly BackupConflict[]> {
    const conflicts: BackupConflict[] = [];

    for (const entry of archive.entries) {
      if (await this.dataDirectory.exists(entry.path)) {
        conflicts.push({ path: entry.path });
      }
    }

    return conflicts;
  }

  /**
   * 恢复前自动备份现有数据。
   *
   * 没有可保护的数据时不生成归档，返回 null；生成失败会向上抛错，
   * 此时恢复尚未开始，不会出现「覆盖了却没有退路」的情况。
   */
  private async autoBackupBeforeRestore(): Promise<string | null> {
    const outputPath = this.defaultArchivePath("pre-restore", this.now());
    const result = await this.createBackupInternal({
      outputPath,
      skipWriteIfEmpty: true,
    });
    return result.fileCount === 0 ? null : result.archivePath;
  }

  /** 合并 JSONL：只追加本地没有的行，返回实际追加的行数。 */
  private async appendUniqueLines(
    relativePath: string,
    incoming: Buffer,
  ): Promise<number> {
    let existing = "";

    try {
      existing = (await this.dataDirectory.readFile(relativePath)).toString("utf8");
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        )
      ) {
        throw error;
      }
      existing = "";
    }

    const known = new Set(
      existing
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const additions: string[] = [];

    for (const line of incoming.toString("utf8").split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (trimmed === "" || known.has(trimmed)) continue;
      known.add(trimmed);
      additions.push(trimmed);
    }

    if (additions.length === 0) {
      return 0;
    }

    const prefix = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
    await this.dataDirectory.appendFile(
      relativePath,
      Buffer.from(`${prefix}${additions.join("\n")}\n`, "utf8"),
    );

    return additions.length;
  }

  /** 生成默认归档路径；时间戳只保留文件系统安全字符。 */
  private defaultArchivePath(prefix: string, createdAt: string): string {
    const stamp = createdAt.replace(/[:.]/gu, "-").replace(/[^0-9A-Za-z-]/gu, "");
    return path.join(this.dataDir, "backups", `${prefix}-${stamp}.json`);
  }
}

/** 判断内容是否像文本并命中凭据模式（全量扫描，避免大文件尾部凭据逃逸）。 */
function looksLikeCredential(content: Buffer): boolean {
  if (content.includes(0)) {
    return false;
  }

  const text = content.toString("utf8");
  return (
    CREDENTIAL_JSON_PATTERN.test(text) ||
    CREDENTIAL_ASSIGNMENT_PATTERN.test(text)
  );
}

/** 归档摘要。 */
function toManifest(
  archive: BackupArchive,
  encrypted: boolean,
): BackupManifest {
  return {
    format: archive.format,
    schemaVersion: archive.schemaVersion,
    dataSchemaVersion: archive.dataSchemaVersion,
    appVersion: archive.appVersion,
    createdAt: archive.createdAt,
    fileCount: archive.files.length,
    totalBytes: archive.files.reduce((total, file) => total + file.size, 0),
    checksum: archive.checksum,
    excluded: archive.excluded,
    skipped: archive.skipped,
    encrypted,
  };
}

/**
 * 规范化口令。
 *
 * 空字符串视为没有提供；不裁剪两侧空格，避免改变用户口令。
 */
function normalizePassphrase(value: string | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 不进入归档的条目。 */
function skippedManifest(): BackupExclusion[] {
  return BACKUP_SKIPPED_ENTRIES.map((entry: DataEntryDefinition) => ({
    path: entry.path,
    reason: entry.reason ?? "该条目不属于迁移归档。",
  }));
}

/** 清除时明确保留的条目。 */
function keptEntries(): ClearResult["kept"] {
  return DATA_ENTRIES.filter((entry) => !entry.clear).map((entry) => ({
    id: entry.id,
    label: entry.label,
    path: entry.path,
    reason: entry.reason ?? "由工具自行管理，Kotana 不删除。",
  }));
}

/** 把异常转成可读的一句话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "无法读取归档：发生了未知错误。";
}
