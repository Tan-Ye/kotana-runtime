import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { BACKUP_FORMAT, BackupError } from "../domain/archive.js";
import type {
  ArchiveStore,
  StoredBackupArchive,
} from "../ports/archive-store.js";

/** 以 JSON 文件保存归档的适配器；写入先落临时文件再重命名。 */
export class FileArchiveStore implements ArchiveStore {
  /**
   * 读取并解析归档文件。
   *
   * 只校验 JSON 与 format；明文 / 加密容器与内容完整性交给用例层，
   * 避免把解密规则塞进文件适配器。
   */
  async read(archivePath: string): Promise<unknown> {
    let text: string;

    try {
      text = await readFile(archivePath, "utf8");
    } catch (error) {
      throw new BackupError(
        "invalid-format",
        `无法读取归档 ${archivePath}：${describeError(error)}`,
      );
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new BackupError(
        "invalid-format",
        `归档不是有效 JSON：${describeError(error)}`,
      );
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      (parsed as Record<string, unknown>)["format"] !== BACKUP_FORMAT
    ) {
      throw new BackupError(
        "invalid-format",
        "归档缺少 format 等必要字段，或不是 Kotana 备份。",
      );
    }

    return parsed;
  }

  /** 原子写入归档，避免中断或并发写留下半个文件。 */
  async write(
    archivePath: string,
    archive: StoredBackupArchive,
  ): Promise<void> {
    const temporary = `${archivePath}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(dirname(archivePath), { recursive: true });
    try {
      await writeFile(temporary, `${JSON.stringify(archive, null, 2)}\n`, "utf8");
      await rename(temporary, archivePath);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }
}

/** 把异常转成可读文本。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
