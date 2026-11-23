import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_PERSONA,
  isPersona,
  type Persona,
} from "../../domain/persona.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { PersonaStore } from "../../ports/persona-store.js";
import { FileWriteQueue } from "./file-write-queue.js";

/** 人格文件使用的当前数据格式版本。 */
const PERSONA_SCHEMA_VERSION = 1;

/** 人格文件的外层结构，用于支持未来的数据迁移。 */
interface PersonaDocument {
  /** 文件格式版本，而不是人格版本。 */
  readonly schemaVersion: number;
  /** 文件中保存的领域对象类型。 */
  readonly type: "persona";
  /** 人格本体。 */
  readonly persona: Persona;
}

/** 文件人格存储的配置。 */
export interface FilePersonaStoreOptions {
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  readonly dataDir?: string;
}

/**
 * 把人格设置保存成一个人可读的 JSON 文件。
 *
 * 路径是 `<dataDir>/persona/profile.json`：模型无关、可以直接手改，
 * 换模型或换机器时把这一个文件带走就能保持人格。
 */
export class FilePersonaStore implements PersonaStore {
  /** 人格文件的绝对路径。 */
  private readonly file: string;

  /** 当前存储实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 创建文件人格存储。 */
  constructor(options: FilePersonaStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.file = resolve(dataDir, "persona", "profile.json");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 读取人格设置；文件缺失或损坏时回退默认人格。 */
  load(): Persona {
    let content: string;
    try {
      content = readFileSync(this.file, "utf8");
    } catch {
      return DEFAULT_PERSONA;
    }

    try {
      const document = JSON.parse(content) as Partial<PersonaDocument>;
      return isPersona(document.persona) ? document.persona : DEFAULT_PERSONA;
    } catch {
      // 人格文件坏了就用默认人格，不阻塞启动；
      // 用户重新保存一次即可覆盖坏文件。
      return DEFAULT_PERSONA;
    }
  }

  /** 覆盖保存人格设置。 */
  async save(persona: Persona): Promise<void> {
    const document: PersonaDocument = {
      schemaVersion: PERSONA_SCHEMA_VERSION,
      type: "persona",
      persona,
    };
    const content = `${JSON.stringify(document, null, 2)}\n`;

    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, content, "utf8");
      await rename(temporary, this.file);
    });
  }
}
