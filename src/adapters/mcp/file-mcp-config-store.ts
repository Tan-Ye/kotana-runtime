import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  normalizeMcpServerConfigs,
  type McpServerConfig,
} from "../../domain/mcp.js";
import { loadRuntimeConfig } from "../../runtime/config.js";
import type { McpConfigStore } from "../../ports/mcp-config-store.js";
import { FileWriteQueue } from "../persistence/file-write-queue.js";

/** MCP 配置文件格式版本。 */
const MCP_CONFIG_SCHEMA_VERSION = 1;

/** 文件 MCP 配置存储的选项。 */
export interface FileMcpConfigStoreOptions {
  /** Kotana 数据根目录；未提供时从运行时配置解析。 */
  readonly dataDir?: string;
  /** 共享文件写入队列；未提供时为当前实例创建独立队列。 */
  readonly writeQueue?: FileWriteQueue;
  /** 显式配置文件路径，优先级高于数据目录与环境变量。 */
  readonly configPath?: string;
}

/** 配置文件的外层结构。 */
interface McpConfigDocument {
  /** 文件格式版本。 */
  readonly schemaVersion: number;
  /** 文档类型标记。 */
  readonly type: "mcp-config";
  /** 服务器列表。 */
  readonly servers: readonly McpServerConfig[];
}

/**
 * 用单个 JSON 文件保存 MCP 服务器配置。
 *
 * 默认路径是 `<dataDir>/mcp/servers.json`，
 * 也可以用 `KOTANA_MCP_CONFIG` 指向别处（方便测试与多套配置切换）。
 * 文件是事实来源：删掉它等于清空配置，不会影响会话与记忆。
 */
export class FileMcpConfigStore implements McpConfigStore {
  /** 配置文件绝对路径。 */
  private readonly filePath: string;
  /** 当前存储实例的写入队列。 */
  private readonly writeQueue: FileWriteQueue;

  constructor(options: FileMcpConfigStoreOptions = {}) {
    const dataDir = options.dataDir ?? loadRuntimeConfig().dataDir;
    const override = process.env.KOTANA_MCP_CONFIG?.trim();
    this.filePath =
      options.configPath ??
      (override ? resolve(override) : join(dataDir, "mcp", "servers.json"));
    this.writeQueue = options.writeQueue ?? new FileWriteQueue();
  }

  /** 当前配置文件路径，便于设置面板提示用户。 */
  get path(): string {
    return this.filePath;
  }

  /** 读取配置；文件不存在时返回空数组。 */
  load(): readonly McpServerConfig[] {
    if (!existsSync(this.filePath)) {
      return [];
    }

    let value: unknown;

    try {
      value = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch (error) {
      throw new Error(`MCP 配置文件不是有效 JSON：${this.filePath}`, {
        cause: error,
      });
    }

    if (!isMcpConfigDocument(value)) {
      throw new Error(`MCP 配置文件格式无效：${this.filePath}`);
    }

    try {
      return normalizeMcpServerConfigs(value.servers);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`MCP 配置内容无效：${this.filePath}（${reason}）`, {
        cause: error,
      });
    }
  }

  /** 覆盖保存配置；返回规范化后的服务器列表。 */
  async save(
    servers: readonly McpServerConfig[],
  ): Promise<readonly McpServerConfig[]> {
    // 先规范化再落盘，保证坏配置不会写进文件。
    const normalized = normalizeMcpServerConfigs(servers);
    const document: McpConfigDocument = {
      schemaVersion: MCP_CONFIG_SCHEMA_VERSION,
      type: "mcp-config",
      servers: normalized,
    };

    await this.writeQueue.enqueue(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });

      const temporaryPath = `${this.filePath}.tmp`;

      try {
        await writeFile(
          temporaryPath,
          `${JSON.stringify(document, null, 2)}\n`,
          "utf8",
        );
        await rename(temporaryPath, this.filePath);
      } finally {
        await unlink(temporaryPath).catch(() => undefined);
      }
    });

    return normalized;
  }
}

/** 校验配置文件外层结构。 */
function isMcpConfigDocument(value: unknown): value is McpConfigDocument {
  if (!isRecord(value)) return false;
  if (value.schemaVersion !== MCP_CONFIG_SCHEMA_VERSION) return false;
  if (value.type !== "mcp-config") return false;

  return Array.isArray(value.servers);
}

/** 判断未知值是否为普通对象。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
