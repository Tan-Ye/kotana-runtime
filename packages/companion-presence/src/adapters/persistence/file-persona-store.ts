import { resolve } from "node:path";
import { CompanionPresenceError } from "../../domain/errors.js";
import {
  DEFAULT_PERSONA,
  isPersona,
  type Persona,
} from "../../domain/persona.js";
import type { PersonaStore } from "../../ports/persona-store.js";
import type { WriteQueue } from "../../ports/write-queue.js";
import { readJsonFile, writeJsonFileAtomic } from "./atomic-json.js";
import { SerialWriteQueue } from "./serial-write-queue.js";

/** 人格文件格式版本。 */
const PERSONA_SCHEMA_VERSION = 1;

/** 人格文件名。 */
const PERSONA_FILE_NAME = "persona.json";

/** 文件人格存储配置。 */
export interface FilePersonaStoreOptions {
  /** 调用方决定的数据根目录。 */
  readonly dataDir: string;
  /** 共享写入队列；未提供时使用独立队列。 */
  readonly writeQueue?: WriteQueue;
}

/** 人格文件的外层结构。 */
interface PersonaDocument {
  readonly schemaVersion: number;
  readonly type: "persona";
  readonly persona: Persona;
}

/** 用单个 JSON 文件保存人格设置。 */
export class FilePersonaStore implements PersonaStore {
  private readonly filePath: string;
  private readonly writeQueue: WriteQueue;

  /** 创建文件人格存储。 */
  constructor(options: FilePersonaStoreOptions) {
    const dataDir = options.dataDir.trim();
    if (!dataDir) {
      throw new CompanionPresenceError(
        "INVALID_CONFIG",
        "FilePersonaStore 的 dataDir 不能为空",
      );
    }

    this.filePath = resolve(dataDir, PERSONA_FILE_NAME);
    this.writeQueue = options.writeQueue ?? new SerialWriteQueue();
  }

  /** 仅读取磁盘上已保存的原始人格；文件不存在时返回 null，损坏时明确报错。 */
  async loadRaw(): Promise<Persona | null> {
    const document = await readJsonFile({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      label: "人格文件",
      validate: isPersonaDocument,
    });

    return document === null ? null : document.persona;
  }

  /** 读取人格；文件不存在时返回默认人格，文件损坏时明确报错。 */
  async load(): Promise<Persona> {
    return (await this.loadRaw()) ?? DEFAULT_PERSONA;
  }

  /** 原子写入人格设置。 */
  async save(persona: Persona): Promise<void> {
    await writeJsonFileAtomic({
      filePath: this.filePath,
      writeQueue: this.writeQueue,
      payload: {
        schemaVersion: PERSONA_SCHEMA_VERSION,
        type: "persona",
        persona,
      } satisfies PersonaDocument,
    });
  }
}

/** 校验人格文件结构。 */
function isPersonaDocument(value: unknown): value is PersonaDocument {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>).schemaVersion === PERSONA_SCHEMA_VERSION &&
    (value as Record<string, unknown>).type === "persona" &&
    isPersona((value as Record<string, unknown>).persona)
  );
}
