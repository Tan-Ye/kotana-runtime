import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createSkill, type Skill } from "../../domain/skill.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { SkillStore } from "../../ports/skill-store.js";
import { FileWriteQueue } from "./file-write-queue.js";

/** 技能文件使用的当前数据格式版本。 */
const SKILL_SCHEMA_VERSION = 1;

/** 文件名中保留的技能名最大长度。 */
const MAX_SLUG_LENGTH = 24;

/** 文件技能存储的配置。 */
export interface FileSkillStoreOptions {
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  readonly dataDir?: string;
}

/** 技能文件的外层结构，用于支持未来的数据迁移。 */
interface SkillDocument {
  /** 文件格式版本，而不是技能版本。 */
  readonly schemaVersion: number;
  /** 文件中保存的领域对象类型。 */
  readonly type: "skill";
  /** 技能本体。 */
  readonly skill: Skill;
}

/**
 * 用一技能一文件的方式保存本地技能。
 *
 * 文件是事实来源：删掉 `skills/` 目录不会影响会话、记忆和任务；
 * 反过来手工放进来的技能文件也会在下次启动时生效。
 */
export class FileSkillStore implements SkillStore {
  /** 技能目录的绝对路径。 */
  private readonly directory: string;

  /** 当前存储实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 创建文件技能存储。 */
  constructor(options: FileSkillStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.directory = resolve(dataDir, "skills");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /**
   * 读取全部技能。
   *
   * 刻意使用同步 IO：技能目录很小，且装配阶段必须拿到确定结果；
   * 任何损坏文件都会直接抛错，而不是静默跳过。
   */
  loadAll(): readonly Skill[] {
    if (!existsSync(this.directory)) {
      return [];
    }

    const files = readdirSync(this.directory)
      .filter((file) => file.endsWith(".json"))
      .sort();

    const skills: Skill[] = [];
    const seen = new Set<string>();

    for (const file of files) {
      const source = join(this.directory, file);
      const skill = this.readSkillFile(source, file);

      if (seen.has(skill.name)) {
        throw new Error(`技能名称重复：${skill.name}（${file}）`);
      }

      seen.add(skill.name);
      skills.push(skill);
    }

    return skills;
  }

  /** 保存技能；同名技能会覆盖旧文件。 */
  async save(skill: Skill): Promise<void> {
    return this.writeQueue.enqueue(async () => {
      await mkdir(this.directory, { recursive: true });

      const filePath = this.pathFor(skill.name);
      const temporaryPath = `${filePath}.${createHash("sha256")
        .update(skill.name)
        .digest("hex")
        .slice(0, 8)}.tmp`;
      const content = `${JSON.stringify(this.createDocument(skill), null, 2)}\n`;

      try {
        await writeFile(temporaryPath, content, "utf8");
        await rename(temporaryPath, filePath);
      } finally {
        // rename 成功后临时文件已不存在；失败时清理残留临时文件。
        await unlink(temporaryPath).catch(() => undefined);
      }
    });
  }

  /** 删除技能；文件不存在时返回 false。 */
  async remove(name: string): Promise<boolean> {
    return this.writeQueue.enqueue(async () => {
      try {
        await unlink(this.pathFor(name));
        return true;
      } catch (error) {
        if (isFileNotFoundError(error)) {
          return false;
        }

        throw error;
      }
    });
  }

  /** 技能文件名：可读 slug 加名称哈希，避免中文名冲突。 */
  private pathFor(name: string): string {
    return join(this.directory, `${slugOf(name)}.json`);
  }

  /** 将技能包装成带版本的文件文档。 */
  private createDocument(skill: Skill): SkillDocument {
    return {
      schemaVersion: SKILL_SCHEMA_VERSION,
      type: "skill",
      // 文件技能不持有执行函数，写出时只保留可序列化的字段。
      skill: {
        name: skill.name,
        version: skill.version,
        ...(skill.description ? { description: skill.description } : {}),
        ...(skill.modes ? { modes: [...skill.modes] } : {}),
        ...(skill.instructions ? { instructions: skill.instructions } : {}),
        tools: [],
      },
    };
  }

  /** 解析并校验单个技能文件。 */
  private readSkillFile(filePath: string, fileName: string): Skill {
    let value: unknown;

    try {
      value = JSON.parse(readFileSync(filePath, "utf8"));
    } catch (error) {
      throw new Error(`技能文件不是有效 JSON：${fileName}`, { cause: error });
    }

    if (!isSkillDocument(value)) {
      throw new Error(`技能文件格式无效：${fileName}`);
    }

    if (value.skill.tools.length > 0) {
      throw new Error(
        `技能文件不能声明可执行工具（第一阶段只支持内置工具）：${fileName}`,
      );
    }

    try {
      return createSkill({
        name: value.skill.name,
        version: value.skill.version,
        ...(value.skill.description ? { description: value.skill.description } : {}),
        ...(value.skill.modes ? { modes: value.skill.modes } : {}),
        ...(value.skill.instructions ? { instructions: value.skill.instructions } : {}),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`技能文件内容无效：${fileName}（${reason}）`, { cause: error });
    }
  }
}

/** 把技能名转换成可读的文件名片段。 */
function slugOf(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH);
  const hash = createHash("sha256").update(name.trim()).digest("hex").slice(0, 8);

  return `${slug || "skill"}-${hash}`;
}

/** 校验从 JSON 解析出的技能文件结构。 */
function isSkillDocument(value: unknown): value is SkillDocument {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== SKILL_SCHEMA_VERSION) return false;
  if (value.type !== "skill") return false;

  const skill = value.skill;
  if (!isRecord(skill)) return false;

  return (
    typeof skill.name === "string" &&
    typeof skill.version === "string" &&
    isOptionalString(skill.description) &&
    isOptionalString(skill.instructions) &&
    (skill.modes === undefined ||
      (Array.isArray(skill.modes) &&
        skill.modes.every((mode) => mode === "leisure" || mode === "work"))) &&
    Array.isArray(skill.tools)
  );
}

/** 判断可选字段是否未设置或为字符串。 */
function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 判断未知错误是否为文件不存在错误。 */
function isFileNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}
