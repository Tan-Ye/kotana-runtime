import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AgentRoleAssignment } from "../../domain/agent-role.js";
import type { AgentRoleStore } from "../../ports/agent-role-store.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import { FileWriteQueue } from "persistent-memory/adapters";

/** agent 岗位文件使用的数据格式版本。 */
const AGENT_ROLES_SCHEMA_VERSION = 1;

/** 文件岗位存储的配置。 */
export interface FileAgentRoleStoreOptions {
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  readonly dataDir?: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** 当前时间函数，测试可注入。 */
  readonly now?: () => string;
}

/** 岗位文件的外层结构。 */
interface AgentRolesDocument {
  readonly schemaVersion: number;
  readonly type: "agent-roles";
  readonly updatedAt: string;
  readonly roles: Record<string, AgentRoleAssignment>;
}

/**
 * 使用单个 JSON 文件保存 agent 岗位。
 *
 * 岗位是 Kotana 的本地配置，不属于 agent-scanner 的检测结果；
 * 文件带 schema 版本，后续可以迁移。
 */
export class FileAgentRoleStore implements AgentRoleStore {
  /** 岗位文件的绝对路径。 */
  private readonly filePath: string;

  /** 当前实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  /** 当前时间函数。 */
  private readonly now: () => string;

  /** 创建文件岗位存储。 */
  constructor(options: FileAgentRoleStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    this.filePath = resolve(dataDir, "agents", "roles.json");
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /** 读取全部岗位；文件不存在时返回空对象。 */
  async list(): Promise<Readonly<Record<string, AgentRoleAssignment>>> {
    await this.writeQueue.drain();
    return this.readRoles();
  }

  /** 设置岗位并立即落盘。 */
  async set(agentId: string, title: string): Promise<AgentRoleAssignment> {
    const id = requireText(agentId, "agent id");
    const value = requireText(title, "岗位");

    return this.writeQueue.enqueue(async () => {
      const roles = await this.readRoles();
      const assignment: AgentRoleAssignment = {
        title: value,
        updatedAt: this.now(),
      };
      roles[id] = assignment;
      await this.writeRoles(roles);
      return assignment;
    });
  }

  /** 清除岗位；返回是否真的删除。 */
  async clear(agentId: string): Promise<boolean> {
    const id = requireText(agentId, "agent id");

    return this.writeQueue.enqueue(async () => {
      const roles = await this.readRoles();

      if (!(id in roles)) {
        return false;
      }

      delete roles[id];
      await this.writeRoles(roles);
      return true;
    });
  }

  /** 读取并校验岗位文件。 */
  private async readRoles(): Promise<Record<string, AgentRoleAssignment>> {
    try {
      const content = await readFile(this.filePath, "utf8");
      return { ...parseDocument(content, this.filePath) };
    } catch (error) {
      if (isFileNotFoundError(error)) {
        return {};
      }

      throw error;
    }
  }

  /** 原子写入岗位文件。 */
  private async writeRoles(roles: Record<string, AgentRoleAssignment>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });

    const document: AgentRolesDocument = {
      schemaVersion: AGENT_ROLES_SCHEMA_VERSION,
      type: "agent-roles",
      updatedAt: this.now(),
      roles,
    };
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const content = `${JSON.stringify(document, null, 2)}\n`;

    try {
      await writeFile(temporaryPath, content, "utf8");
      await rename(temporaryPath, this.filePath);
    } finally {
      // rename 成功后临时文件已不存在；失败时清理残留临时文件。
      await unlink(temporaryPath).catch(() => undefined);
    }
  }
}

/** 解析并校验岗位文件。 */
function parseDocument(
  content: string,
  filePath: string,
): Record<string, AgentRoleAssignment> {
  let value: unknown;

  try {
    value = JSON.parse(content);
  } catch (error) {
    throw new Error(`agent 岗位文件不是有效 JSON：${filePath}`, { cause: error });
  }

  if (!isAgentRolesDocument(value)) {
    throw new Error(`agent 岗位文件格式无效：${filePath}`);
  }

  return value.roles;
}

/** 校验岗位文件结构。 */
function isAgentRolesDocument(value: unknown): value is AgentRolesDocument {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.schemaVersion === AGENT_ROLES_SCHEMA_VERSION &&
    value.type === "agent-roles" &&
    typeof value.updatedAt === "string" &&
    isRecord(value.roles) &&
    Object.values(value.roles).every(isAgentRoleAssignment)
  );
}

/** 校验单个岗位。 */
function isAgentRoleAssignment(value: unknown): value is AgentRoleAssignment {
  return (
    isRecord(value) &&
    typeof value.title === "string" &&
    value.title.trim() !== "" &&
    typeof value.updatedAt === "string"
  );
}

/** 去掉首尾空白并拒绝空值。 */
function requireText(value: string, label: string): string {
  const trimmed = value.trim();

  if (!trimmed) {
    throw new Error(`${label} 不能为空`);
  }

  return trimmed;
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
