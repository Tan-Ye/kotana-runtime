/**
 * 最近一次自检结果的 JSON 持久化。
 *
 * 路径固定为 `<dataDir>/doctor/last-self-check.json`；先写唯一临时文件再重命名，
 * 避免写入中断或并发写入留下半个 JSON。
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { RuntimeDoctorError } from "../domain/errors.js";
import {
  isSelfCheckResult,
  type SelfCheckResult,
} from "../domain/self-check.js";
import type { SelfCheckStore } from "../ports/self-check.js";

/** 文件自检结果存储。 */
export class FileSelfCheckStore implements SelfCheckStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    const raw = typeof dataDir === "string" ? dataDir.trim() : "";
    if (!raw || raw.includes("\0") || !isAbsolute(raw)) {
      throw new RuntimeDoctorError(
        "INVALID_CONFIG",
        `FileSelfCheckStore 的 dataDir 必须是非空绝对路径：${String(dataDir)}`,
      );
    }
    this.filePath = resolve(raw, "doctor", "last-self-check.json");
  }

  /** 读取最近一次结果；文件不存在或损坏时返回 null。 */
  async read(): Promise<SelfCheckResult | null> {
    let text: string;

    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }

    try {
      const parsed: unknown = JSON.parse(text);
      return isSelfCheckResult(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** 原子写入自检结果。 */
  async write(result: SelfCheckResult): Promise<void> {
    const temporary = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(dirname(this.filePath), { recursive: true });
    try {
      await writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, "utf8");
      await rename(temporary, this.filePath);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }
}

/** 是否文件不存在。 */
function isNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
